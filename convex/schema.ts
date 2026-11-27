import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  spaces: defineTable({
    hash: v.string(), // HMAC space key, never leaves the server
    name: v.string(), // generated cosmetic name
    createdAt: v.number(),
  }).index("by_hash", ["hash"]),

  // Activity lives here rather than on `spaces`, so joining or reloading
  // does not invalidate board.items for every subscriber.
  spaceActivity: defineTable({
    spaceId: v.id("spaces"),
    lastActiveAt: v.number(), // empty spaces swept after 24 h
  })
    .index("by_space", ["spaceId"])
    .index("by_last_active", ["lastActiveAt"]),

  devices: defineTable({
    deviceId: v.string(), // client-generated UUID in localStorage
    spaceId: v.id("spaces"),
    label: v.string(),
    online: v.boolean(), // written only on transitions, never per beat
    createdAt: v.number(),
  })
    .index("by_space_device", ["spaceId", "deviceId"])
    .index("by_space_online", ["spaceId", "online"]),

  peers: defineTable({
    peerId: v.string(),
    spaceId: v.id("spaces"),
    deviceId: v.string(),
    tabId: v.string(), // per-tab, memory-only on the client
    online: v.boolean(),
    // When the socket dropped. The files this peer was serving survive until
    // `retiredAt + PEER_OFFLINE_MS`, so a two-second reconnect does not destroy
    // them; a heartbeat with the same id clears the field and revives the peer.
    retiredAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_peer", ["peerId"])
    .index("by_space_online", ["spaceId", "online"]),

  // High-frequency liveness, one row per tab. Deliberately never read by a
  // reactive query, so a heartbeat cannot invalidate board.devices for every
  // subscriber. `deviceId` is the browser identity; `tabId` is one open tab.
  presence: defineTable({
    spaceId: v.id("spaces"),
    tabId: v.string(),
    deviceId: v.string(),
    peerId: v.optional(v.string()),
    lastSeenAt: v.number(),
  })
    .index("by_space_tab", ["spaceId", "tabId"])
    .index("by_space_device", ["spaceId", "deviceId"])
    .index("by_last_seen", ["lastSeenAt"]),

  items: defineTable({
    spaceId: v.id("spaces"),
    kind: v.union(v.literal("text"), v.literal("file")),
    storage: v.union(v.literal("text"), v.literal("p2p"), v.literal("cloud")),
    textBody: v.optional(v.string()),
    fileName: v.optional(v.string()),
    mimeType: v.optional(v.string()),
    sizeBytes: v.number(),
    b2Key: v.optional(v.string()),
    b2State: v.union(
      v.literal("none"),
      v.literal("pending"),
      v.literal("ready"),
      v.literal("failed"),
    ),
    peerId: v.optional(v.string()),
    slot: v.optional(v.number()), // 1..5 for files
    deviceId: v.string(), // display only, not authorization
    ready: v.boolean(),
    createdAt: v.number(),
    readyAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
  })
    .index("by_space", ["spaceId", "createdAt"])
    .index("by_space_kind", ["spaceId", "kind"])
    .index("by_peer", ["peerId"])
    .index("by_expires", ["expiresAt"])
    .index("by_ready_created", ["ready", "createdAt"])
    .index("by_b2_state", ["b2State", "createdAt"]),

  rateLimits: defineTable({
    key: v.string(),
    windowStart: v.number(),
    count: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_window_start", ["windowStart"]),

  // Single-document ledger for the global cloud cap. Key "global".
  // `cloudBytes` counts reserved and ready cloud items, not P2P items.
  usage: defineTable({
    key: v.string(),
    cloudBytes: v.number(),
    cloudCount: v.number(),
  }).index("by_key", ["key"]),
});
