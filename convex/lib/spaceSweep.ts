import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import type { MutationCtx, QueryCtx } from "../_generated/server";

// Relative paths on purpose: the Convex bundler does not resolve the `@/` alias.
import {
  PEER_OFFLINE_MS,
  PENDING_UPLOAD_TTL_MS,
} from "../../src/lib/shared/limits";

import { holdsCloudReservation, releaseCloudBytes } from "./usage";

/**
 * Sweep one space's dead items before its slots are counted.
 *
 * The minute cron is the backstop, but a user who deletes a file and immediately
 * adds another would otherwise be told the space is full until the cron ran.
 * Running this inside the reservation mutation makes slot accounting correct at
 * the moment it matters, and costs a handful of reads because a space holds at
 * most five files.
 *
 * Three kinds of dead row are removed:
 * - expired (text and ready cloud copies),
 * - abandoned reservations (`ready: false` for longer than the hold),
 * - P2P items whose sender is no longer serving them.
 *
 * A cloud row deletes its object through a scheduled action, because a mutation
 * cannot do network I/O. Scheduling is fire-and-forget, so the row and the
 * object are removed within one action, and the 1-day lifecycle rule on the
 * bucket stays a backstop rather than the mechanism.
 */
export type SpaceSweepResult = {
  expired: number;
  abandoned: number;
  orphans: number;
};

export async function sweepSpaceItems(
  ctx: MutationCtx,
  spaceId: Id<"spaces">,
  now: number,
): Promise<SpaceSweepResult> {
  const items = await ctx.db
    .query("items")
    .withIndex("by_space", (q) => q.eq("spaceId", spaceId))
    .collect();

  const result: SpaceSweepResult = {
    expired: 0,
    abandoned: 0,
    orphans: 0,
  };

  for (const item of items) {
    if (item.expiresAt !== undefined && item.expiresAt <= now) {
      await discard(ctx, item);
      result.expired += 1;
      continue;
    }

    if (
      item.kind === "file" &&
      !item.ready &&
      now - item.createdAt > PENDING_UPLOAD_TTL_MS
    ) {
      await discard(ctx, item);
      result.abandoned += 1;
      continue;
    }

    // A fresh P2P item may not have a peer row yet: the sender registers its
    // peer on the next heartbeat, up to one heartbeat interval after the
    // reservation. The grace period keeps that race from deleting live files.
    // A peer that just dropped its socket is also still inside its window:
    // `peerStatus` only answers "gone" once the grace has actually elapsed.
    if (
      item.storage === "p2p" &&
      item.peerId !== undefined &&
      now - item.createdAt > PEER_OFFLINE_MS &&
      (await peerStatus(ctx, spaceId, item.peerId, now)) === "gone"
    ) {
      await discard(ctx, item);
      result.orphans += 1;
    }
  }

  // After the dead items are gone, a peer retired past its grace that no
  // longer serves anything is a row nobody will read again.
  await pruneRetiredPeers(ctx, spaceId, now);

  return result;
}

/**
 * Drop peer rows whose grace window has elapsed and which serve nothing.
 *
 * A retired peer is kept only while it protects a file. Once the orphan sweep
 * above has removed that file there is nothing left to wait for, and the row
 * would otherwise linger until the whole space is swept for inactivity.
 */
async function pruneRetiredPeers(
  ctx: MutationCtx,
  spaceId: Id<"spaces">,
  now: number,
): Promise<void> {
  const offline = await ctx.db
    .query("peers")
    .withIndex("by_space_online", (q) =>
      q.eq("spaceId", spaceId).eq("online", false),
    )
    .collect();

  for (const peer of offline) {
    if (
      peer.retiredAt === undefined ||
      now - peer.retiredAt < PEER_OFFLINE_MS
    ) {
      continue;
    }

    const items = await ctx.db
      .query("items")
      .withIndex("by_peer", (q) => q.eq("peerId", peer.peerId))
      .collect();

    if (items.some((item) => item.spaceId === spaceId)) {
      continue;
    }

    await ctx.db.delete(peer._id);
  }
}

/**
 * How alive a peer is, as far as its files are concerned.
 *
 * - `serving`: online and its tab has beaten recently; a download can be routed
 *   to it.
 * - `grace`: the socket dropped but the window has not elapsed, so its files
 *   are kept while PeerJS reconnects.
 * - `gone`: never registered, retired too long ago, or its tab went silent.
 *
 * Both flags must agree for `serving`: `peers.online` is materialized and only
 * flipped by transitions, while the `presence` row carries the timestamp. A tab
 * that was suspended (phone locked, laptop asleep) stops beating but does not
 * send `leave`, so its peer row can still say online until the sweep runs.
 */
export type PeerStatus = "serving" | "grace" | "gone";

export async function peerStatus(
  ctx: QueryCtx | MutationCtx,
  spaceId: Id<"spaces">,
  peerId: string,
  now: number,
): Promise<PeerStatus> {
  const peer = await ctx.db
    .query("peers")
    .withIndex("by_peer", (q) => q.eq("peerId", peerId))
    .unique();

  if (!peer || peer.spaceId !== spaceId) {
    return "gone";
  }

  if (!peer.online) {
    return peer.retiredAt !== undefined &&
      now - peer.retiredAt < PEER_OFFLINE_MS
      ? "grace"
      : "gone";
  }

  const tab = await ctx.db
    .query("presence")
    .withIndex("by_space_tab", (q) =>
      q.eq("spaceId", spaceId).eq("tabId", peer.tabId),
    )
    .unique();

  return tab !== null &&
    tab !== undefined &&
    now - tab.lastSeenAt < PEER_OFFLINE_MS
    ? "serving"
    : "gone";
}

/** Is the peer that owns this item still there? */
export async function peerIsServing(
  ctx: QueryCtx | MutationCtx,
  spaceId: Id<"spaces">,
  peerId: string,
  now: number,
): Promise<boolean> {
  return (await peerStatus(ctx, spaceId, peerId, now)) === "serving";
}

/**
 * Delete a row, its object, and its claim on the global ledger.
 *
 * The object deletion is scheduled before the row is deleted, so a crash
 * between the two leaves an orphan *scheduled* rather than forgotten. If the
 * schedule succeeds and the delete fails, the sweep runs again and schedules
 * again — deleting a missing object is a no-op.
 */
async function discard(ctx: MutationCtx, item: Doc<"items">): Promise<void> {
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
