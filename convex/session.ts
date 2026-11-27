import { v } from "convex/values";

// Relative path on purpose: the Convex bundler does not resolve the `@/`
// alias, and `src/lib/shared/ids.ts` is runtime-safe (no Node APIs).
import {
  isValidDeviceId,
  isValidTabId,
  normalizeLabel,
} from "../src/lib/shared/ids";

import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { mutation } from "./_generated/server";
import { getConvexEnv } from "./lib/env";
import { fail } from "./lib/errors";
import { MAX_DEVICES_PER_SPACE, RATE_LIMITS } from "./lib/limits";
import { markPeerOffline } from "./lib/liveness";
import { consumeRateLimit } from "./lib/rateLimit";
import { verifyTokenOrFail } from "./lib/token";

/**
 * Join the network space named by a session token.
 *
 * Opening the site is joining: there is no code to enter, and the client never
 * sends a space identifier. This mutation is the only function allowed to
 * create a space, because it is the only one that runs before the space exists.
 *
 * It is deliberately idempotent. Every page load calls it once, and a
 * re-derivation after `TOKEN_EXPIRED` calls it again with the same token. The
 * second call must not create a second space, a second device, or a second
 * presence row for the same tab.
 *
 * Writes that a reactive query reads are kept minimal: `spaces` is written only
 * on creation, and `devices.online` flips only on a transition. Activity and
 * liveness go to `spaceActivity` and `presence`, which no board query reads, so
 * a reload pushes nothing to other subscribers.
 */
export const join = mutation({
  args: {
    token: v.string(),
    deviceId: v.string(),
    tabId: v.string(),
    label: v.string(),
  },
  returns: v.object({
    spaceId: v.id("spaces"),
    name: v.string(),
  }),
  handler: async (ctx, args) => {
    const payload = verifyTokenOrFail(
      args.token,
      getConvexEnv().SESSION_SECRET,
    );

    if (!isValidDeviceId(args.deviceId)) {
      fail("VALIDATION", "deviceId must be a UUID.");
    }

    if (!isValidTabId(args.tabId)) {
      fail("VALIDATION", "tabId must be 1-64 characters of [A-Za-z0-9_-].");
    }

    const label = normalizeLabel(args.label);

    if (!label) {
      fail("VALIDATION", "label must be 1-64 printable characters.");
    }

    const now = Date.now();

    // The token's key is the space identity; `name` is cosmetic and derived
    // deterministically from it, so an existing space is never renamed.
    let space = await ctx.db
      .query("spaces")
      .withIndex("by_hash", (q) => q.eq("hash", payload.h))
      .unique();

    if (!space) {
      const spaceId = await ctx.db.insert("spaces", {
        hash: payload.h,
        name: payload.n,
        createdAt: now,
      });

      space = await ctx.db.get(spaceId);
    }

    if (!space) {
      // Deleted between the read and the insert (only the cleanup cron can do
      // that, and only for empty spaces). Nothing is authorized in that case.
      fail("UNAUTHORIZED");
    }

    const spaceId = space._id;
    const name = space.name;

    // Two ceilings, because `deviceId` is client-supplied and can be rotated.
    // The network-wide counter cannot be, and the per-device one stops a single
    // tab from spending the whole allowance. Both run before the activity and
    // device writes, so a refused join leaves no half-created state behind; the
    // space row itself is shared and swept after a day of inactivity.
    await consumeRateLimit(
      ctx,
      `session.join:${spaceId}`,
      RATE_LIMITS.sessionJoinPerSpace,
    );

    await consumeRateLimit(
      ctx,
      `session.join:${spaceId}:${args.deviceId}`,
      RATE_LIMITS.sessionJoin,
    );

    const activity = await ctx.db
      .query("spaceActivity")
      .withIndex("by_space", (q) => q.eq("spaceId", spaceId))
      .unique();

    if (activity) {
      await ctx.db.patch(activity._id, { lastActiveAt: now });
    } else {
      await ctx.db.insert("spaceActivity", { spaceId, lastActiveAt: now });
    }

    const device = await ctx.db
      .query("devices")
      .withIndex("by_space_device", (q) =>
        q.eq("spaceId", spaceId).eq("deviceId", args.deviceId),
      )
      .unique();

    if (device) {
      const patch: { online?: boolean; label?: string } = {};

      if (!device.online) {
        patch.online = true;
      }

      if (device.label !== label) {
        patch.label = label;
      }

      if (Object.keys(patch).length > 0) {
        await ctx.db.patch(device._id, patch);
      }
    } else {
      // A device row is a label that outlives the tab, so it is not deleted on
      // leave — which is why an ever-growing set of `deviceId`s needs a cap.
      // Only a brand-new device can trigger an eviction; an existing one joins
      // normally even when the space is at the cap.
      await makeRoomForDevice(ctx, spaceId);

      await ctx.db.insert("devices", {
        deviceId: args.deviceId,
        spaceId,
        label,
        online: true,
        createdAt: now,
      });
    }

    // One presence row per tab. Reusing the row keeps the table bounded when a
    // tab reloads, and a `tabId` that somehow arrives with a new `deviceId`
    // is re-homed instead of duplicated.
    const presence = await ctx.db
      .query("presence")
      .withIndex("by_space_tab", (q) =>
        q.eq("spaceId", spaceId).eq("tabId", args.tabId),
      )
      .unique();

    if (presence) {
      await ctx.db.patch(presence._id, {
        deviceId: args.deviceId,
        lastSeenAt: now,
      });
    } else {
      await ctx.db.insert("presence", {
        spaceId,
        tabId: args.tabId,
        deviceId: args.deviceId,
        lastSeenAt: now,
      });
    }

    return { spaceId, name };
  },
});

/**
 * Keep this space's device table bounded.
 *
 * A device row is a display label that deliberately outlives its tab, so it is
 * never deleted on leave; `deviceId` is client-generated, which means nothing
 * would bound the table if a caller kept rotating it. When the cap is reached,
 * the oldest device that authors no item is evicted rather than refusing the
 * newcomer: evicting an author would turn its notes' label into "Unknown
 * device", while every other row is only a name.
 *
 * A flood of fresh ids can make every row online, so the fallback takes the
 * oldest online non-author. That device re-creates its row on its next
 * heartbeat, which is self-healing and costs one insert per beat instead of
 * locking the real devices out of their own network.
 */
async function makeRoomForDevice(
  ctx: MutationCtx,
  spaceId: Id<"spaces">,
): Promise<void> {
  const [online, offline] = await Promise.all([
    ctx.db
      .query("devices")
      .withIndex("by_space_online", (q) =>
        q.eq("spaceId", spaceId).eq("online", true),
      )
      .take(MAX_DEVICES_PER_SPACE + 1),
    ctx.db
      .query("devices")
      .withIndex("by_space_online", (q) =>
        q.eq("spaceId", spaceId).eq("online", false),
      )
      .take(MAX_DEVICES_PER_SPACE + 1),
  ]);

  if (online.length + offline.length < MAX_DEVICES_PER_SPACE) {
    return;
  }

  // A space holds at most five files and twenty notes, so this read is small
  // even when the device table is at its cap.
  const items = await ctx.db
    .query("items")
    .withIndex("by_space", (q) => q.eq("spaceId", spaceId))
    .collect();

  const authors = new Set(items.map((item) => item.deviceId));
  const byAge = (a: Doc<"devices">, b: Doc<"devices">) =>
    a.createdAt - b.createdAt;

  const evicted =
    [...offline].sort(byAge).find((device) => !authors.has(device.deviceId)) ??
    [...online].sort(byAge).find((device) => !authors.has(device.deviceId));

  if (!evicted) {
    fail(
      "RATE_LIMITED",
      "This network already has the maximum number of devices. Try again later.",
    );
  }

  // Retire the evicted device's tabs first so their peers stop advertising a
  // socket nobody is serving. The batch is bounded by the device cap; rows past
  // it are swept as stale presence within a minute.
  const tabs = await ctx.db
    .query("presence")
    .withIndex("by_space_device", (q) =>
      q.eq("spaceId", spaceId).eq("deviceId", evicted.deviceId),
    )
    .take(MAX_DEVICES_PER_SPACE);

  for (const tab of tabs) {
    if (tab.peerId !== undefined) {
      await markPeerOffline(ctx, spaceId, tab.peerId);
    }

    await ctx.db.delete(tab._id);
  }

  await ctx.db.delete(evicted._id);
}
