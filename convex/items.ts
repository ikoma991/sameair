import { v } from "convex/values";

import { isValidDeviceId } from "../src/lib/shared/ids";

import { internalQuery, mutation } from "./_generated/server";
import { fail } from "./lib/errors";
import { RATE_LIMITS } from "./lib/limits";
import { consumeRateLimit } from "./lib/rateLimit";
import { requireSpace } from "./lib/space";
import { peerIsServing } from "./lib/spaceSweep";
import { scheduleObjectRemoval } from "./lib/storage/removal";
import { holdsCloudReservation, releaseCloudBytes } from "./lib/usage";

/**
 * Delete any item in the caller's space.
 *
 * There are no owners: the network is the trust boundary, so a device may
 * remove a note or file it did not create. Authorization is only that the item
 * belongs to the space named by the token — matching on `spaceId` rather than
 * trusting the client is what keeps one network out of another.
 *
 * This is also the cancel path for a pending upload: deleting the document is
 * enough to stop it being served, and the slot is recomputed from live rows.
 * A cloud item also gives its bytes back to the global ledger here, so a
 * cancelled upload stops counting against the cap immediately.
 *
 * The object itself outlives the row by exactly one scheduled action, because
 * a mutation cannot make the network call that removes it.
 */
export const remove = mutation({
  args: {
    token: v.string(),
    deviceId: v.string(),
    itemId: v.id("items"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { space } = await requireSpace(ctx, args.token);

    if (!isValidDeviceId(args.deviceId)) {
      fail("VALIDATION", "deviceId must be a UUID.");
    }

    // Per device, like the other mutating endpoints. The space is in the key
    // so two networks cannot spend each other's quota.
    await consumeRateLimit(
      ctx,
      `items.remove:${space._id}:${args.deviceId}`,
      RATE_LIMITS.itemsRemove,
    );

    const item = await ctx.db.get(args.itemId);

    // A missing item and another space's item look the same on purpose: the
    // caller learns nothing about items outside its own network.
    if (!item || item.spaceId !== space._id) {
      fail("GONE");
    }

    // Scheduled before the row goes, so a crash between the two leaves an
    // orphan queued rather than forgotten. A pending item's object waits out
    // its presigned PUT, so cancelling an upload cannot race the bytes in
    // flight and re-create the object after this deletion ran.
    await scheduleObjectRemoval(ctx, item);

    if (holdsCloudReservation(item)) {
      await releaseCloudBytes(ctx, item.sizeBytes);
    }

    await ctx.db.delete(item._id);

    return null;
  },
});

/**
 * What the download action needs, or `null` when this space cannot see the item.
 *
 * Both routes are described rather than chosen: only the action knows the
 * clock and the bucket, and the client decides between them. `now` is a
 * parameter because a query must be deterministic — the same reason expiry is
 * materialized instead of computed here.
 *
 * A text note, another space's file, and a file that never became ready all
 * answer `null`: the caller must not be able to tell them apart.
 */
export const downloadTarget = internalQuery({
  args: {
    token: v.string(),
    itemId: v.id("items"),
    now: v.number(),
  },
  returns: v.union(
    v.null(),
    v.object({
      ready: v.boolean(),
      peerId: v.union(v.null(), v.string()),
      peerServing: v.boolean(),
      cloudReady: v.boolean(),
      b2Key: v.union(v.null(), v.string()),
      expiresAt: v.union(v.null(), v.number()),
    }),
  ),
  handler: async (ctx, args) => {
    const { space } = await requireSpace(ctx, args.token);

    const item = await ctx.db.get(args.itemId);

    if (!item || item.spaceId !== space._id || item.kind !== "file") {
      return null;
    }

    // A direct item is only downloadable while its sender is actually there;
    // a cloud copy is only downloadable while it exists and has not expired.
    // Expiry also ends the direct route: the countdown the user was shown is
    // the contract, even if the sender's tab is still open.
    const expired = item.expiresAt !== undefined && item.expiresAt <= args.now;

    const peerServing =
      !expired &&
      item.peerId !== undefined &&
      (await peerIsServing(ctx, space._id, item.peerId, args.now));

    const cloudReady =
      item.b2State === "ready" &&
      item.b2Key !== undefined &&
      item.expiresAt !== undefined &&
      item.expiresAt > args.now;

    return {
      ready: item.ready,
      peerId: item.peerId ?? null,
      peerServing,
      cloudReady,
      b2Key: item.b2Key ?? null,
      expiresAt: item.expiresAt ?? null,
    };
  },
});
