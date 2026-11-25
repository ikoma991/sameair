import { v } from "convex/values";

import type { MutationCtx } from "./_generated/server";
import { internalMutation } from "./_generated/server";
import { markDeviceOfflineIfIdle, markPeerOffline } from "./lib/liveness";
import { DEVICE_OFFLINE_MS } from "./lib/limits";
import { holdsCloudReservation, releaseCloudBytes } from "./lib/usage";

/**
 * Minute-granularity cleanup.
 *
 * Two independent problems, one pass:
 *
 * 1. Expired rows. The UI hides an item the moment its countdown ends, but the
 *    row (and its text) must not outlive the hour by much.
 * 2. Silent deaths. `pagehide` is a courtesy, not a guarantee — a locked phone
 *    or a force-quit browser never sends `leave`, so without this pass its
 *    device would claim to be online forever. Presence rows older than
 *    `DEVICE_OFFLINE_MS` are removed, the peer behind them is retired, and the
 *    device is flipped offline only when no live tab of it remains.
 *
 * Items that carry a B2 key are skipped by the item pass on purpose. Deleting
 * one before its object is removed would leak storage until the lifecycle rule
 * fired, so those wait for the storage-aware sweep in Phase 4.
 */
export const sweep = internalMutation({
  args: {},
  returns: v.object({
    removed: v.number(),
    stalePresence: v.number(),
  }),
  handler: async (ctx) => {
    const now = Date.now();

    const removed = await sweepExpiredItems(ctx, now);
    const stalePresence = await sweepStalePresence(ctx, now);

    return { removed, stalePresence };
  },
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
): Promise<number> {
  const expired = await ctx.db
    .query("items")
    .withIndex("by_expires", (q) => q.lte("expiresAt", now))
    .collect();

  let removed = 0;

  for (const item of expired) {
    // Re-checked because the batch is read before any delete.
    if (item.expiresAt === undefined || item.expiresAt > now) {
      continue;
    }

    if (item.b2Key !== undefined) {
      continue;
    }

    if (holdsCloudReservation(item)) {
      await releaseCloudBytes(ctx, item.sizeBytes);
    }

    await ctx.db.delete(item._id);
    removed += 1;
  }

  return removed;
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
): Promise<number> {
  const cutoff = now - DEVICE_OFFLINE_MS;

  const rows = await ctx.db
    .query("presence")
    .withIndex("by_last_seen", (q) => q.lt("lastSeenAt", cutoff))
    .collect();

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

  return removed;
}
