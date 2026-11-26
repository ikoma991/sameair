import { v } from "convex/values";

// Relative path on purpose: the Convex bundler does not resolve the `@/`
// alias, and `src/lib/shared/ids.ts` is runtime-safe (no Node APIs).
import {
  isValidDeviceId,
  isValidTabId,
  normalizeLabel,
} from "../src/lib/shared/ids";

import { mutation } from "./_generated/server";
import { getConvexEnv } from "./lib/env";
import { fail } from "./lib/errors";
import { RATE_LIMITS } from "./lib/limits";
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

    // Anti-abuse only: a caller can rotate `deviceId`, and the token is what
    // bounds it to one network. The counter is checked before any write, so a
    // rejected join leaves no space half-created.
    await consumeRateLimit(
      ctx,
      `session.join:${args.deviceId}`,
      RATE_LIMITS.sessionJoin,
    );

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
