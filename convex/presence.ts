import { v } from "convex/values";

import {
  isValidDeviceId,
  isValidTabId,
  normalizeLabel,
} from "../src/lib/shared/ids";

import { mutation } from "./_generated/server";
import { fail } from "./lib/errors";
import {
  markDeviceOfflineIfIdle,
  markPeerOffline,
  rehomePeerItems,
  retirePeer,
} from "./lib/liveness";
import { RATE_LIMITS } from "./lib/limits";
import { allowRateLimit } from "./lib/rateLimit";
import { requireSpace } from "./lib/space";
import { sweepSpaceItems } from "./lib/spaceSweep";

/**
 * Tab liveness.
 *
 * `heartbeat` runs every 15 seconds while a tab is visible. It deliberately
 * writes only to `presence` (and to `peers`/`devices` on a transition), so an
 * idle board receives no updates. `spaceActivity` is not bumped here either:
 * a space with a live tab has a presence row, and the cleanup cron only sweeps
 * spaces that have neither items nor live tabs.
 *
 * `leave` is fired on `pagehide` and on a network change. It is best effort —
 * a tab that dies without it is handled by the cron — and idempotent, because
 * the cron may already have run.
 */

const peerIdValidator = v.optional(v.string());

/**
 * Upsert the presence row for this tab and record who is live.
 *
 * `peerId` is omitted until PeerJS connects (Phase 5) and after it disconnects;
 * clearing it also ends that peer's P2P-only files. Passing a `peerId` from
 * another space is rejected rather than allowed to flip a stranger offline.
 */
export const heartbeat = mutation({
  args: {
    token: v.string(),
    deviceId: v.string(),
    tabId: v.string(),
    peerId: peerIdValidator,
    label: v.optional(v.string()),
  },
  returns: v.object({ serverTime: v.number() }),
  handler: async (ctx, args) => {
    const { space } = await requireSpace(ctx, args.token);

    if (!isValidDeviceId(args.deviceId)) {
      fail("VALIDATION", "deviceId must be a UUID.");
    }

    if (!isValidTabId(args.tabId)) {
      fail("VALIDATION", "tabId must be 1-64 characters of [A-Za-z0-9_-].");
    }

    const label =
      args.label === undefined ? undefined : normalizeLabel(args.label);

    if (label === null) {
      fail("VALIDATION", "label must be 1-64 printable characters.");
    }

    const now = Date.now();
    const spaceId = space._id;

    // A ceiling for the whole network, not per tab: `tabId`, `peerId`, and
    // `deviceId` are all client-supplied, so a per-identity limit can be
    // bypassed by rotating them. 1,200/min is roughly sixty always-visible tabs,
    // which no real space reaches; a flood beyond it is dropped instead of
    // thrown, because a rejected heartbeat would make honest tabs look offline.
    const allowed = await allowRateLimit(
      ctx,
      `presence.heartbeat:${spaceId}`,
      RATE_LIMITS.presenceHeartbeat,
    );

    if (!allowed) {
      return { serverTime: now };
    }

    const presence = await ctx.db
      .query("presence")
      .withIndex("by_space_tab", (q) =>
        q.eq("spaceId", spaceId).eq("tabId", args.tabId),
      )
      .unique();

    const previousPeerId = presence?.peerId;

    // A reconnected PeerJS instance gets a new id; the old one must stop
    // advertising itself before the new one starts.
    if (previousPeerId !== undefined && previousPeerId !== args.peerId) {
      if (args.peerId !== undefined) {
        // Same tab, new signaling identity: the connection handler and the
        // in-memory file map are per tab, so the files move with it instead of
        // being deleted because the socket was recreated.
        await rehomePeerItems(ctx, spaceId, previousPeerId, args.peerId);
      }

      // The old peer is retired rather than dropped: a signaling socket that
      // disappeared is usually back within a second or two, and its files must
      // survive that. If it was just re-homed it serves nothing, and
      // `retirePeer` deletes the row instead of leaving a tombstone.
      await retirePeer(ctx, spaceId, previousPeerId, now);
    }

    if (presence) {
      await ctx.db.patch(presence._id, {
        deviceId: args.deviceId,
        lastSeenAt: now,
        // `undefined` removes the field: this tab currently has no peer.
        peerId: args.peerId,
      });
    } else {
      await ctx.db.insert("presence", {
        spaceId,
        tabId: args.tabId,
        deviceId: args.deviceId,
        lastSeenAt: now,
        ...(args.peerId === undefined ? {} : { peerId: args.peerId }),
      });
    }

    if (args.peerId !== undefined) {
      const peer = await ctx.db
        .query("peers")
        .withIndex("by_peer", (q) => q.eq("peerId", args.peerId!))
        .unique();

      if (peer) {
        if (peer.spaceId !== spaceId) {
          fail("VALIDATION", "peerId belongs to another space.");
        }

        const patch: {
          online?: boolean;
          tabId?: string;
          deviceId?: string;
          retiredAt?: number;
        } = {};

        if (!peer.online) {
          patch.online = true;
        }

        // Coming back after a drop: cancel the grace window so the peer is
        // treated as serving again immediately.
        if (peer.retiredAt !== undefined) {
          patch.retiredAt = undefined;
        }

        if (peer.tabId !== args.tabId) {
          patch.tabId = args.tabId;
        }

        if (peer.deviceId !== args.deviceId) {
          patch.deviceId = args.deviceId;
        }

        if (Object.keys(patch).length > 0) {
          await ctx.db.patch(peer._id, patch);
        }
      } else {
        await ctx.db.insert("peers", {
          peerId: args.peerId,
          spaceId,
          deviceId: args.deviceId,
          tabId: args.tabId,
          online: true,
          createdAt: now,
        });
      }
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

      if (label !== undefined && device.label !== label) {
        patch.label = label;
      }

      if (Object.keys(patch).length > 0) {
        await ctx.db.patch(device._id, patch);
      }
    } else {
      await ctx.db.insert("devices", {
        deviceId: args.deviceId,
        spaceId,
        label: label ?? "Unknown device",
        online: true,
        createdAt: now,
      });
    }

    // The minute cron is the backstop, but a heartbeat is the moment the
    // space's own liveness is freshest — and a sender that just came back
    // should not have its slot held by its own stale row. Cheap: a space holds
    // at most five files and twenty notes, and nothing is written unless
    // something is actually dead.
    await sweepSpaceItems(ctx, spaceId, now);

    return { serverTime: now };
  },
});

/**
 * Retire one tab.
 *
 * Only this tab's presence row is removed; other tabs of the same device keep
 * the device online. The peer is marked offline and its P2P-only items are
 * deleted, freeing their slots, until the sender comes back.
 */
export const leave = mutation({
  args: {
    token: v.string(),
    deviceId: v.string(),
    tabId: v.string(),
    peerId: peerIdValidator,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { space } = await requireSpace(ctx, args.token);

    if (!isValidDeviceId(args.deviceId)) {
      fail("VALIDATION", "deviceId must be a UUID.");
    }

    if (!isValidTabId(args.tabId)) {
      fail("VALIDATION", "tabId must be 1-64 characters of [A-Za-z0-9_-].");
    }

    const now = Date.now();
    const spaceId = space._id;

    const presence = await ctx.db
      .query("presence")
      .withIndex("by_space_tab", (q) =>
        q.eq("spaceId", spaceId).eq("tabId", args.tabId),
      )
      .unique();

    if (presence) {
      await ctx.db.delete(presence._id);
    }

    // The row is authoritative for the peer that was serving this tab; an
    // argument peer id covers a leave that arrives after the cron swept it.
    const peerIds = new Set<string>();

    if (presence?.peerId !== undefined) {
      peerIds.add(presence.peerId);
    }

    if (args.peerId !== undefined) {
      peerIds.add(args.peerId);
    }

    for (const peerId of peerIds) {
      await markPeerOffline(ctx, spaceId, peerId);
    }

    await markDeviceOfflineIfIdle(ctx, spaceId, args.deviceId, now);

    return null;
  },
});
