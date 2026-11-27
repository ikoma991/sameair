import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import type { MutationCtx } from "../_generated/server";

// Relative path on purpose: the Convex bundler does not resolve the `@/`
// alias, and the shared limits module is runtime-safe.
import { DEVICE_OFFLINE_MS } from "../../src/lib/shared/limits";

/**
 * Liveness bookkeeping shared by presence mutations and the cleanup cron.
 *
 * Every helper is idempotent and writes only on an actual state change, so
 * calling it twice costs a read and nothing else.
 */

/**
 * Retire a peer and drop the files it was the only source for.
 *
 * P2P-only items cannot outlive their sender, so they are deleted with the
 * peer. Cloud items that also advertised a P2P fast path keep their B2 copy
 * and simply lose the fast path; `files.downloadInfo` checks the peer flag.
 *
 * The row itself is then deleted when it serves nothing. A peer id is minted
 * per page load, so an id kept around after its items are gone is one more
 * row that every `board.devices` subscriber has to read forever — and it says
 * exactly the same thing as a missing row ("nobody is listening"). Rows that
 * still back a cloud item stay until that item expires, so the fast path can
 * be reported as unavailable rather than unknown.
 */
export async function markPeerOffline(
  ctx: MutationCtx,
  spaceId: Id<"spaces">,
  peerId: string,
): Promise<void> {
  const peer = await ctx.db
    .query("peers")
    .withIndex("by_peer", (q) => q.eq("peerId", peerId))
    .unique();

  if (peer && peer.spaceId !== spaceId) {
    return;
  }

  // The `by_peer` index is global because PeerJS ids are random and unique; the
  // `spaceId` check keeps a (vanishingly unlikely) collision from touching
  // another network's items.
  const items = await ctx.db
    .query("items")
    .withIndex("by_peer", (q) => q.eq("peerId", peerId))
    .collect();

  let servedCloudItem = false;

  for (const item of items) {
    if (item.spaceId !== spaceId) {
      continue;
    }

    if (item.storage === "p2p") {
      // A direct item has no copy to keep. The key is only set on a cloud item
      // that was downgraded after a failed upload; its object was already
      // scheduled for deletion, and scheduling again is idempotent.
      if (item.b2Key !== undefined) {
        await ctx.scheduler.runAfter(0, internal.storage.removeObject, {
          key: item.b2Key,
        });
      }

      await ctx.db.delete(item._id);
    } else if (item.storage === "cloud") {
      servedCloudItem = true;
    }
  }

  if (!peer) {
    return;
  }

  if (!servedCloudItem) {
    await ctx.db.delete(peer._id);
  } else if (peer.online) {
    await ctx.db.patch(peer._id, { online: false });
  }
}

/**
 * Retire a peer for the grace window without dropping what it serves.
 *
 * A dropped signaling socket is not the same event as a closed tab: PeerJS
 * reconnects with the same id within a second or two, and the files in that
 * tab's memory map still exist. Marking the peer offline hides it from
 * `board.devices` (nobody should try to connect to it) while leaving its items
 * in place; `sweepSpaceItems` removes them once the grace window is over. A
 * later heartbeat with the same id flips it back online.
 */
export async function retirePeer(
  ctx: MutationCtx,
  spaceId: Id<"spaces">,
  peerId: string,
  now: number,
): Promise<void> {
  const peer = await ctx.db
    .query("peers")
    .withIndex("by_peer", (q) => q.eq("peerId", peerId))
    .unique();

  if (!peer || peer.spaceId !== spaceId) {
    return;
  }

  // If nothing depends on it any more — its items were re-homed to a new id —
  // there is no file to protect, so drop the row instead of leaving a
  // tombstone that every board read has to carry.
  const items = await ctx.db
    .query("items")
    .withIndex("by_peer", (q) => q.eq("peerId", peerId))
    .collect();

  if (!items.some((item) => item.spaceId === spaceId)) {
    await ctx.db.delete(peer._id);
    return;
  }

  // Only the transition starts the clock. A tab that keeps beating without a
  // peer must not keep extending its own grace window forever.
  if (peer.online) {
    await ctx.db.patch(peer._id, { online: false, retiredAt: now });
  }
}

/**
 * Re-home the items a tab is serving to that tab's new peer id.
 *
 * A PeerJS instance that had to be recreated comes back with a new id, but the
 * connection handler and the in-memory file map are per tab, so the same tab can
 * still serve the same files. Moving `item.peerId` keeps them downloadable
 * instead of deleting a shared file because the signaling socket hiccuped.
 */
export async function rehomePeerItems(
  ctx: MutationCtx,
  spaceId: Id<"spaces">,
  fromPeerId: string,
  toPeerId: string,
): Promise<number> {
  const items = await ctx.db
    .query("items")
    .withIndex("by_peer", (q) => q.eq("peerId", fromPeerId))
    .collect();

  let moved = 0;

  for (const item of items) {
    // The index is global; a collision in another space is not ours to edit.
    if (item.spaceId !== spaceId) {
      continue;
    }

    await ctx.db.patch(item._id, { peerId: toPeerId });
    moved += 1;
  }

  return moved;
}

/**
 * True while any tab of this device has reported within the offline window.
 *
 * Stale rows are ignored rather than trusted: a crashed tab never sends
 * `leave`, and its row may survive until the cron sweeps it.
 */
export async function deviceHasLiveTab(
  ctx: MutationCtx,
  spaceId: Id<"spaces">,
  deviceId: string,
  now: number,
): Promise<boolean> {
  const rows = await ctx.db
    .query("presence")
    .withIndex("by_space_device", (q) =>
      q.eq("spaceId", spaceId).eq("deviceId", deviceId),
    )
    .collect();

  return rows.some((row) => now - row.lastSeenAt < DEVICE_OFFLINE_MS);
}

/**
 * Flip a device offline when its last live tab is gone.
 *
 * Called by `leave` and by the sweep, so the transition is written once and
 * only when something actually changed.
 */
export async function markDeviceOfflineIfIdle(
  ctx: MutationCtx,
  spaceId: Id<"spaces">,
  deviceId: string,
  now: number,
): Promise<void> {
  if (await deviceHasLiveTab(ctx, spaceId, deviceId, now)) {
    return;
  }

  const device = await ctx.db
    .query("devices")
    .withIndex("by_space_device", (q) =>
      q.eq("spaceId", spaceId).eq("deviceId", deviceId),
    )
    .unique();

  if (device?.online) {
    await ctx.db.patch(device._id, { online: false });
  }
}
