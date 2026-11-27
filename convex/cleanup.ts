import { v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { internalMutation } from "./_generated/server";
import { markDeviceOfflineIfIdle, markPeerOffline } from "./lib/liveness";
import {
  DEVICE_OFFLINE_MS,
  PENDING_UPLOAD_TTL_MS,
  RATE_LIMITS,
  STALE_SPACE_MS,
  SWEEP_BATCH,
} from "./lib/limits";
import {
  currentCloudLedger,
  holdsCloudReservation,
  reconcileCloudLedger,
  releaseCloudBytes,
} from "./lib/usage";
import { settleFailedUpload } from "./uploadsDb";

/**
 * Minute-granularity cleanup.
 *
 * Five independent problems, one pass, each phase bounded to `SWEEP_BATCH`
 * rows:
 *
 * 1. Expired rows. The UI hides an item the moment its countdown ends, but the
 *    row (and its text) must not outlive the hour by much.
 * 2. Silent deaths. `pagehide` is a courtesy, not a guarantee — a locked phone
 *    or a force-quit browser never sends `leave`, so without this pass its
 *    device would claim to be online forever. Presence rows older than
 *    `DEVICE_OFFLINE_MS` are removed, the peer behind them is retired, and the
 *    device is flipped offline only when no live tab of it remains.
 * 3. Abandoned uploads. A reservation that never became ready — the tab closed
 *    mid-upload, the presigned URL expired, the browser crashed — would hold a
 *    slot and a share of the global cloud cap until someone tried to upload
 *    again. It is resolved exactly like a failed upload: kept only if the
 *    sender is still serving it, deleted otherwise.
 * 4. Leftovers. A network that has been gone for a day is deleted along with
 *    its devices, peers, and activity row, but only when it has no items and
 *    no live tab — an empty space is recreated on the next visit. Rate-limit
 *    counters older than every window are deleted so rotated device ids
 *    cannot grow the table forever.
 * 5. The cloud ledger. Reconciliation is the one read that cannot be batched —
 *    a partial sum would write a wrong total — so it is a separate mutation on
 *    its own schedule, where a huge read set can only skip the repair instead
 *    of rolling back every deletion above.
 *
 * Batches are chained from inside the sweep, not by the cron: a full batch
 * schedules the next round immediately, so a burst is drained in seconds while
 * the transaction budget stays small. Every phase leaves the rows it inspected
 * either deleted or outside the index range it scanned, so a full batch always
 * means progress; a small round cap makes a bug unable to spin forever.
 *
 * Every object removal is scheduled, because a mutation cannot make the network
 * call. Scheduling is fire-and-forget, so the row and its object disappear
 * within one action and the bucket's 1-day lifecycle rule stays a backstop.
 */

/** One bounded slice of work. `more` means the batch filled and may continue. */
type PhaseResult = { count: number; more: boolean };

/**
 * How many extra rounds one cron tick may chain.
 *
 * Ten rounds of `SWEEP_BATCH` clears a thousand rows per phase per minute,
 * which is far beyond any honest burst; anything larger keeps draining on the
 * next tick instead of holding one transaction open.
 */
const MAX_ROUNDS_PER_TICK = 10;

/**
 * Upper bound on the ledger reconciliation scan.
 *
 * The global cap plus the per-space five-file limit make thousands of live
 * cloud items implausible, but "implausible" is not a bound. When the scan
 * would exceed this, reconciliation is skipped rather than writing a partial
 * total: the ledger is already transactional, so a missed repair is safer than
 * a wrong one.
 */
const RECONCILE_MAX_ITEMS = 5_000;

export const sweep = internalMutation({
  args: { round: v.optional(v.number()) },
  returns: v.object({
    removed: v.number(),
    abandoned: v.number(),
    stalePresence: v.number(),
    idleSpaces: v.number(),
    staleRateLimits: v.number(),
    more: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const round = args.round ?? 0;

    const expired = await sweepExpiredItems(ctx, now);
    const pending = await sweepPendingItems(ctx, now);
    // Presence is retired before idle spaces are considered: a space with no
    // items looks abandoned only once its stale tab rows are gone.
    const presence = await sweepStalePresence(ctx, now);
    const idle = await sweepIdleSpaces(ctx, now);
    const rateLimits = await sweepStaleRateLimits(ctx, now);

    const more = [expired, pending, presence, idle, rateLimits].some(
      (phase) => phase.more,
    );

    if (more && round + 1 < MAX_ROUNDS_PER_TICK) {
      await ctx.scheduler.runAfter(0, internal.cleanup.sweep, {
        round: round + 1,
      });
    }

    return {
      removed: expired.count,
      abandoned: pending.count,
      stalePresence: presence.count,
      idleSpaces: idle.count,
      staleRateLimits: rateLimits.count,
      more,
    };
  },
});

/**
 * Repair the global ledger on its own schedule.
 *
 * Separate from the sweep on purpose: it is the only phase that must read the
 * entire live cloud set, and a transaction that hits its read budget rolls
 * everything back. Here a failure (or a deliberately skipped scan) costs one
 * repair, not a minute of expiry and offline maintenance.
 */
export const reconcile = internalMutation({
  args: {},
  returns: v.object({ reconciled: v.boolean(), skipped: v.boolean() }),
  handler: async (ctx) => reconcileLedger(ctx),
});

/**
 * Delete expired items, releasing any cloud reservation they still hold.
 *
 * The row is deleted rather than kept as a tombstone: the countdown already
 * told everyone it was leaving, and the space only ever holds a handful.
 */
async function sweepExpiredItems(
  ctx: MutationCtx,
  now: number,
): Promise<PhaseResult> {
  const expired = await ctx.db
    .query("items")
    .withIndex("by_expires", (q) => q.lte("expiresAt", now))
    .take(SWEEP_BATCH);

  let removed = 0;

  for (const item of expired) {
    // Re-checked because the batch is read before any delete.
    if (item.expiresAt === undefined || item.expiresAt > now) {
      continue;
    }

    if (item.b2Key !== undefined) {
      await ctx.scheduler.runAfter(0, internal.storage.removeObject, {
        key: item.b2Key,
      });
    }

    if (holdsCloudReservation(item)) {
      await releaseCloudBytes(ctx, item.sizeBytes);
    }

    await ctx.db.delete(item._id);
    removed += 1;
  }

  return { count: removed, more: expired.length === SWEEP_BATCH };
}

/**
 * Resolve reservations whose upload never finished.
 *
 * `settleFailedUpload` owns the decision — a cloud item that is already ready
 * and still served over the sender's tab survives as a direct item, everything
 * else goes — so the cron and the browser's error path cannot disagree.
 */
async function sweepPendingItems(
  ctx: MutationCtx,
  now: number,
): Promise<PhaseResult> {
  const cutoff = now - PENDING_UPLOAD_TTL_MS;

  const pending = await ctx.db
    .query("items")
    .withIndex("by_ready_created", (q) =>
      q.eq("ready", false).lt("createdAt", cutoff),
    )
    .take(SWEEP_BATCH);

  let settled = 0;

  for (const item of pending) {
    // A concurrent `ready` call may have made this row live since the read.
    if (item.ready || now - item.createdAt <= PENDING_UPLOAD_TTL_MS) {
      continue;
    }

    if (item.storage === "cloud") {
      // Owns a bucket object and maybe a ledger claim; the shared failure path
      // decides whether it can survive as a direct item.
      await settleFailedUpload(ctx, item);
    } else {
      // A direct reservation that never announced itself has nothing to serve
      // it and no object to clean up.
      await discardItem(ctx, item);
    }

    settled += 1;
  }

  return { count: settled, more: pending.length === SWEEP_BATCH };
}

/** Delete a row and whatever it still claims: an object and ledger bytes. */
async function discardItem(
  ctx: MutationCtx,
  item: Doc<"items">,
): Promise<void> {
  if (item.b2Key !== undefined) {
    await ctx.scheduler.runAfter(0, internal.storage.removeObject, {
      key: item.b2Key,
    });
  }

  if (holdsCloudReservation(item)) {
    await releaseCloudBytes(ctx, item.sizeBytes);
  }

  await ctx.db.delete(item._id);
}

/**
 * Retire tabs that stopped beating.
 *
 * Called from the cron rather than from `heartbeat` because it scans, and a
 * heartbeat runs four times a minute per visible tab. The cost of the delay is
 * bounded: a device is shown online for at most one heartbeat interval plus
 * this sweep, which is the staleness window the design already documents.
 *
 * A device with two tabs survives: only the stale row is removed, and the
 * offline flip happens after checking whether any tab of it is still live.
 */
async function sweepStalePresence(
  ctx: MutationCtx,
  now: number,
): Promise<PhaseResult> {
  const cutoff = now - DEVICE_OFFLINE_MS;

  const rows = await ctx.db
    .query("presence")
    .withIndex("by_last_seen", (q) => q.lt("lastSeenAt", cutoff))
    .take(SWEEP_BATCH);

  let removed = 0;

  for (const row of rows) {
    // A concurrent heartbeat may have refreshed the row since the read.
    if (row.lastSeenAt >= cutoff) {
      continue;
    }

    // The peer is retired first: it owns P2P items, and those cannot outlive
    // the tab that was serving them.
    if (row.peerId !== undefined) {
      await markPeerOffline(ctx, row.spaceId, row.peerId);
    }

    await ctx.db.delete(row._id);
    await markDeviceOfflineIfIdle(ctx, row.spaceId, row.deviceId, now);

    removed += 1;
  }

  return { count: removed, more: rows.length === SWEEP_BATCH };
}

/**
 * Delete networks that have been idle for a day.
 *
 * An empty space is not state worth keeping: the next visit recreates it from
 * the same derived key, and the cosmetic name is deterministic. Deleting the
 * children with it keeps device, peer, presence, and activity rows from
 * accumulating for networks that no longer exist.
 *
 * The item check is a read rather than a count, and runs after the presence
 * sweep so a space whose last tab just died is eligible in the same pass.
 */
async function sweepIdleSpaces(
  ctx: MutationCtx,
  now: number,
): Promise<PhaseResult> {
  const cutoff = now - STALE_SPACE_MS;

  const idle = await ctx.db
    .query("spaceActivity")
    .withIndex("by_last_active", (q) => q.lt("lastActiveAt", cutoff))
    .take(SWEEP_BATCH);

  let removed = 0;

  for (const activity of idle) {
    // A concurrent join may have refreshed the row since the read.
    if (activity.lastActiveAt >= cutoff) {
      continue;
    }

    const [item, tab] = await Promise.all([
      ctx.db
        .query("items")
        .withIndex("by_space", (q) => q.eq("spaceId", activity.spaceId))
        .take(1),
      ctx.db
        .query("presence")
        .withIndex("by_space_tab", (q) => q.eq("spaceId", activity.spaceId))
        .take(1),
    ]);

    // An item is state someone may still want; a presence row is a tab that
    // may have beaten between the sweep and this read. Either way the space is
    // not idle, so its activity is refreshed: that keeps it out of the oldest
    // half of the index instead of letting a held space starve the rest of the
    // batch forever. This only happens once per `STALE_SPACE_MS` per space.
    if (item.length > 0 || tab.length > 0) {
      await ctx.db.patch(activity._id, { lastActiveAt: now });
      continue;
    }

    await deleteSpaceRows(ctx, activity.spaceId);

    await ctx.db.delete(activity._id);
    await ctx.db.delete(activity.spaceId);
    removed += 1;
  }

  return { count: removed, more: idle.length === SWEEP_BATCH };
}

/** Remove every child row of a space. Items are deleted by their own sweeps. */
async function deleteSpaceRows(
  ctx: MutationCtx,
  spaceId: Id<"spaces">,
): Promise<void> {
  const [presence, devices, onlinePeers, offlinePeers] = await Promise.all([
    ctx.db
      .query("presence")
      .withIndex("by_space_tab", (q) => q.eq("spaceId", spaceId))
      .collect(),
    ctx.db
      .query("devices")
      .withIndex("by_space_device", (q) => q.eq("spaceId", spaceId))
      .collect(),
    ctx.db
      .query("peers")
      .withIndex("by_space_online", (q) =>
        q.eq("spaceId", spaceId).eq("online", true),
      )
      .collect(),
    ctx.db
      .query("peers")
      .withIndex("by_space_online", (q) =>
        q.eq("spaceId", spaceId).eq("online", false),
      )
      .collect(),
  ]);

  for (const row of [
    ...presence,
    ...devices,
    ...onlinePeers,
    ...offlinePeers,
  ]) {
    await ctx.db.delete(row._id);
  }
}

/**
 * Delete counters that can no longer affect a decision.
 *
 * A fixed window is reset the next time its key is used, so a row older than
 * the longest configured window is already expired. The retention is derived
 * from `RATE_LIMITS` instead of repeated, so adding a longer window cannot
 * make this sweep delete live quotas.
 */
async function sweepStaleRateLimits(
  ctx: MutationCtx,
  now: number,
): Promise<PhaseResult> {
  const retention = Math.max(
    ...Object.values(RATE_LIMITS).map((policy) => policy.windowMs),
  );

  const cutoff = now - retention;

  const stale = await ctx.db
    .query("rateLimits")
    .withIndex("by_window_start", (q) => q.lt("windowStart", cutoff))
    .take(SWEEP_BATCH);

  let removed = 0;

  for (const row of stale) {
    if (row.windowStart >= cutoff) {
      continue;
    }

    await ctx.db.delete(row._id);
    removed += 1;
  }

  return { count: removed, more: stale.length === SWEEP_BATCH };
}

/**
 * Repair the global ledger from the rows that actually hold bytes.
 *
 * The ledger is written in the same transaction as every reservation, release,
 * and expiry, so drift should not happen. It is still repaired here: a bug or a
 * rolled-back action that forgot to release would otherwise under-count
 * available storage forever, and only a scan can notice.
 *
 * The scan is capped. A total computed from a truncated read would be wrong in
 * the dangerous direction (it would report fewer bytes than are stored, letting
 * the cap be exceeded), so an oversized set is skipped instead of repaired.
 */
async function reconcileLedger(
  ctx: MutationCtx,
): Promise<{ reconciled: boolean; skipped: boolean }> {
  const pending = await ctx.db
    .query("items")
    .withIndex("by_b2_state", (q) => q.eq("b2State", "pending"))
    .take(RECONCILE_MAX_ITEMS + 1);

  const readyBudget =
    pending.length > RECONCILE_MAX_ITEMS
      ? 0
      : RECONCILE_MAX_ITEMS + 1 - pending.length;

  const ready =
    readyBudget === 0
      ? []
      : await ctx.db
          .query("items")
          .withIndex("by_b2_state", (q) => q.eq("b2State", "ready"))
          .take(readyBudget);

  const rows = [...pending, ...ready];

  if (rows.length > RECONCILE_MAX_ITEMS) {
    return { reconciled: false, skipped: true };
  }

  let bytes = 0;
  let count = 0;

  for (const item of rows) {
    if (holdsCloudReservation(item)) {
      bytes += item.sizeBytes;
      count += 1;
    }
  }

  const current = await currentCloudLedger(ctx);

  if (current.cloudBytes === bytes && current.cloudCount === count) {
    return { reconciled: false, skipped: false };
  }

  await reconcileCloudLedger(ctx, { cloudBytes: bytes, cloudCount: count });

  return { reconciled: true, skipped: false };
}
