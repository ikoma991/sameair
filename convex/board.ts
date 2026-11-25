import { v } from "convex/values";

import type { Doc } from "./_generated/dataModel";
import { query } from "./_generated/server";
import { requireSpace } from "./lib/space";

/**
 * The live board, split into two queries on purpose.
 *
 * Convex re-runs a query for every subscriber whenever anything it read
 * changes. A single "board snapshot" query would therefore re-publish every
 * text note (up to 50 KiB each) to every device whenever a laptop joins or
 * goes offline. Splitting items from presence, and keeping the high-frequency
 * `presence` table out of both read sets, means an idle tab receives nothing
 * at all while heartbeats keep flowing.
 *
 * Neither query filters by time. Queries must be deterministic, so "expired"
 * is decided by the client against `expiresAt`; the cleanup cron removes the
 * row within a minute. Returning a just-expired row is harmless and avoids a
 * clock read on the read path.
 */

const storageValidator = v.union(
  v.literal("text"),
  v.literal("p2p"),
  v.literal("cloud"),
);

const b2StateValidator = v.union(
  v.literal("none"),
  v.literal("pending"),
  v.literal("ready"),
  v.literal("failed"),
);

const boardItemValidator = v.object({
  id: v.string(),
  kind: v.union(v.literal("text"), v.literal("file")),
  storage: storageValidator,
  text: v.optional(v.string()),
  fileName: v.optional(v.string()),
  mimeType: v.optional(v.string()),
  sizeBytes: v.number(),
  peerId: v.optional(v.string()),
  slot: v.optional(v.number()),
  // Display only. Deletion and downloads are authorized by the token's space,
  // never by a client-supplied device.
  deviceId: v.string(),
  ready: v.boolean(),
  b2State: v.optional(b2StateValidator),
  createdAt: v.number(),
  readyAt: v.optional(v.number()),
  expiresAt: v.optional(v.number()),
});

/**
 * Strip server-only fields before an item reaches a browser.
 *
 * `b2Key` is deliberately dropped: it names a private object, and the only
 * path to those bytes is `files.downloadInfo`, which checks readiness and
 * expiry first. `spaceId` and `_creationTime` are internal too.
 */
function toBoardItem(item: Doc<"items">) {
  return {
    id: item._id as string,
    kind: item.kind,
    storage: item.storage,
    ...(item.textBody === undefined ? {} : { text: item.textBody }),
    ...(item.fileName === undefined ? {} : { fileName: item.fileName }),
    ...(item.mimeType === undefined ? {} : { mimeType: item.mimeType }),
    sizeBytes: item.sizeBytes,
    ...(item.peerId === undefined ? {} : { peerId: item.peerId }),
    ...(item.slot === undefined ? {} : { slot: item.slot }),
    deviceId: item.deviceId,
    ready: item.ready,
    b2State: item.b2State,
    createdAt: item.createdAt,
    ...(item.readyAt === undefined ? {} : { readyAt: item.readyAt }),
    ...(item.expiresAt === undefined ? {} : { expiresAt: item.expiresAt }),
  };
}

/**
 * Everything on the board: text notes, P2P files, cloud files.
 *
 * Pending file rows are included with `ready: false` so every device sees a
 * reserved slot and an in-progress cloud upload instead of discovering them
 * later through `SPACE_FULL`. The UI disables Download until `ready` is true.
 *
 * Reads only `spaces` (for the name, written at creation) and `items`. It must
 * not read `devices`, `peers`, or `presence`: the UI joins those in from
 * `board.devices` client-side, which keeps this query quiet while devices sit
 * idle.
 *
 * Ordered oldest-first by `createdAt`; the client can reorder per tab.
 */
export const items = query({
  args: { token: v.string() },
  returns: v.object({
    space: v.object({ name: v.string() }),
    items: v.array(boardItemValidator),
  }),
  handler: async (ctx, args) => {
    const { space } = await requireSpace(ctx, args.token);

    const rows = await ctx.db
      .query("items")
      .withIndex("by_space", (q) => q.eq("spaceId", space._id))
      .order("asc")
      .collect();

    return {
      space: { name: space.name },
      items: rows.map(toBoardItem),
    };
  },
});

const deviceValidator = v.object({
  deviceId: v.string(),
  label: v.string(),
  online: v.boolean(),
});

const peerValidator = v.object({
  peerId: v.string(),
  deviceId: v.string(),
  online: v.boolean(),
});

/**
 * Devices and P2P peers in this space.
 *
 * Small and cheap to re-run, and it only re-runs on real transitions: a
 * heartbeat writes to `presence`, which this query never reads, so an idle
 * device costs nothing here. The flags are materialized booleans maintained by
 * `session.join`, `presence.leave`, and the sweep cron.
 *
 * Only online peers are returned. A missing peer and an offline peer mean the
 * same thing to the client ("nobody to connect to"), and peer ids are minted
 * per page load, so returning retired ones would grow this payload with every
 * reload. Devices are returned in full because their label is the author name
 * printed on items that can outlive the device.
 *
 * Online entries come first so the header can count `filter(d => d.online)`
 * and the UI can render the list without re-sorting. Both lists are filtered
 * by `spaceId` from the token, so another network's peer IDs are unreachable.
 */
export const devices = query({
  args: { token: v.string() },
  returns: v.object({
    devices: v.array(deviceValidator),
    peers: v.array(peerValidator),
  }),
  handler: async (ctx, args) => {
    const { space } = await requireSpace(ctx, args.token);
    const spaceId = space._id;

    const [onlineDevices, offlineDevices, onlinePeers] = await Promise.all([
      ctx.db
        .query("devices")
        .withIndex("by_space_online", (q) =>
          q.eq("spaceId", spaceId).eq("online", true),
        )
        .collect(),
      ctx.db
        .query("devices")
        .withIndex("by_space_online", (q) =>
          q.eq("spaceId", spaceId).eq("online", false),
        )
        .collect(),
      ctx.db
        .query("peers")
        .withIndex("by_space_online", (q) =>
          q.eq("spaceId", spaceId).eq("online", true),
        )
        .collect(),
    ]);

    const byLabel = (a: Doc<"devices">, b: Doc<"devices">) => {
      if (a.label !== b.label) {
        return a.label < b.label ? -1 : 1;
      }

      return a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0;
    };

    const byPeerId = (a: Doc<"peers">, b: Doc<"peers">) =>
      a.peerId < b.peerId ? -1 : a.peerId > b.peerId ? 1 : 0;

    return {
      devices: [
        ...onlineDevices.sort(byLabel),
        ...offlineDevices.sort(byLabel),
      ].map((device) => ({
        deviceId: device.deviceId,
        label: device.label,
        online: device.online,
      })),
      peers: onlinePeers.sort(byPeerId).map((peer) => ({
        peerId: peer.peerId,
        deviceId: peer.deviceId,
        online: true,
      })),
    };
  },
});
