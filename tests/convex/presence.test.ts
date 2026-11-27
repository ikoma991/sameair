import { convexTest } from "convex-test";
import { beforeEach, describe, expect, it } from "vitest";

import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { resetConvexEnv } from "../../convex/lib/env";
import schema from "../../convex/schema";
import {
  DEVICE_OFFLINE_MS,
  PEER_OFFLINE_MS,
  RATE_LIMITS,
  STALE_SPACE_MS,
  TEXT_TTL_MS,
} from "../../src/lib/shared/limits";
import { createSessionToken } from "../../src/lib/shared/token";

const modules = import.meta.glob("../../convex/**/*.ts");

const SECRET = "s".repeat(32);
const DEVICE_ID = "3f2f0f3e-9c1a-4c3e-8f77-2a1b3c4d5e6f";
const OTHER_DEVICE_ID = "8b1c2d3e-4f50-4a6b-9c8d-7e6f5a4b3c2d";
const TAB_ID = "tab-laptop";
const OTHER_TAB_ID = "tab-laptop-second";
const LABEL = "Laptop";
const SPACE_NAME = "Quiet Maple";

type TestConvex = ReturnType<typeof newSpace>;

const newSpace = () => convexTest(schema, modules);

function spaceKey(network: string): string {
  return `key-for-${network}`.padEnd(43, "0");
}

function tokenFor(network: string, ttlMs?: number): string {
  return createSessionToken(
    { spaceKey: spaceKey(network), spaceName: SPACE_NAME, ttlMs },
    SECRET,
  ).token;
}

async function join(
  t: TestConvex,
  options: {
    network?: string;
    deviceId?: string;
    tabId?: string;
    label?: string;
  } = {},
) {
  const network = options.network ?? "laptop";
  const token = tokenFor(network);

  const result = await t.mutation(api.session.join, {
    token,
    deviceId: options.deviceId ?? DEVICE_ID,
    tabId: options.tabId ?? TAB_ID,
    label: options.label ?? LABEL,
  });

  return { token, spaceId: result.spaceId };
}

type HeartbeatOverrides = Partial<{
  deviceId: string;
  tabId: string;
  peerId: string;
  label: string;
}>;

function beat(
  t: TestConvex,
  token: string,
  overrides: HeartbeatOverrides = {},
) {
  return t.mutation(api.presence.heartbeat, {
    token,
    deviceId: overrides.deviceId ?? DEVICE_ID,
    tabId: overrides.tabId ?? TAB_ID,
    ...(overrides.peerId === undefined ? {} : { peerId: overrides.peerId }),
    ...(overrides.label === undefined ? {} : { label: overrides.label }),
  });
}

async function presenceRows(t: TestConvex) {
  return t.run(async (ctx) => ctx.db.query("presence").collect());
}

async function devices(t: TestConvex) {
  return t.run(async (ctx) => ctx.db.query("devices").collect());
}

async function peers(t: TestConvex) {
  return t.run(async (ctx) => ctx.db.query("peers").collect());
}

async function items(t: TestConvex) {
  return t.run(async (ctx) => ctx.db.query("items").collect());
}

async function addP2pItem(
  t: TestConvex,
  spaceId: Id<"spaces">,
  peerId: string,
) {
  return t.run(async (ctx) =>
    ctx.db.insert("items", {
      spaceId,
      kind: "file",
      storage: "p2p",
      fileName: "lan-only.bin",
      mimeType: "application/octet-stream",
      sizeBytes: 1_024,
      b2State: "none",
      peerId,
      slot: 1,
      deviceId: DEVICE_ID,
      ready: true,
      createdAt: 1_000,
    }),
  );
}

async function addCloudItem(
  t: TestConvex,
  spaceId: Id<"spaces">,
  peerId: string,
) {
  return t.run(async (ctx) =>
    ctx.db.insert("items", {
      spaceId,
      kind: "file",
      storage: "cloud",
      fileName: "kept.bin",
      mimeType: "application/octet-stream",
      sizeBytes: 2_048,
      b2Key: "items/abc/kept.bin",
      b2State: "ready",
      peerId,
      slot: 2,
      deviceId: DEVICE_ID,
      ready: true,
      createdAt: 1_000,
    }),
  );
}

/** Push every retired peer's grace window into the past. */
async function ageRetirement(t: TestConvex) {
  const past = Date.now() - PEER_OFFLINE_MS - 1;

  await t.run(async (ctx) => {
    for (const peer of await ctx.db.query("peers").collect()) {
      if (!peer.online) {
        await ctx.db.patch(peer._id, { retiredAt: past });
      }
    }
  });
}

beforeEach(() => {
  process.env.SESSION_SECRET = SECRET;
  resetConvexEnv();
});

describe("presence.heartbeat", () => {
  it("creates one presence row and echoes server time", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);
    const before = Date.now();

    const result = await beat(t, token);
    const rows = await presenceRows(t);

    expect(result.serverTime).toBeGreaterThanOrEqual(before);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      spaceId,
      tabId: TAB_ID,
      deviceId: DEVICE_ID,
    });
    expect(rows[0]!.lastSeenAt).toBe(result.serverTime);
  });

  it("keeps a single row across repeated beats and leaves the device alone", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await beat(t, token);

    const deviceBefore = await devices(t);

    await beat(t, token);
    await beat(t, token);

    expect(await presenceRows(t)).toHaveLength(1);
    expect(await devices(t)).toEqual(deviceBefore);
  });

  it("brings a device that was marked offline back online", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await t.run(async (ctx) => {
      const device = await ctx.db.query("devices").unique();

      await ctx.db.patch(device!._id, { online: false });
    });

    await beat(t, token);

    expect((await devices(t))[0]!.online).toBe(true);
  });

  it("records a peer and keeps it online", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    await beat(t, token, { peerId: "peer-a" });

    const [peer] = await peers(t);

    expect(peer).toMatchObject({
      peerId: "peer-a",
      spaceId,
      deviceId: DEVICE_ID,
      tabId: TAB_ID,
      online: true,
    });
    expect((await presenceRows(t))[0]!.peerId).toBe("peer-a");
  });

  it("moves a tab's files to its new peer id when the socket reconnects", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    await beat(t, token, { peerId: "peer-old" });
    const p2p = await addP2pItem(t, spaceId, "peer-old");
    const cloud = await addCloudItem(t, spaceId, "peer-old");

    await beat(t, token, { peerId: "peer-new" });

    const rows = await peers(t);

    // The same tab is serving, so both the direct file and the cloud copy's
    // fast path follow it to the new id. A socket hiccup must not delete a
    // shared file.
    expect(rows.map((peer) => peer.peerId)).toEqual(["peer-new"]);
    expect(rows[0]!.online).toBe(true);

    const remaining = await items(t);

    expect(remaining.map((item) => item._id)).toEqual([p2p, cloud]);
    expect(remaining.every((item) => item.peerId === "peer-new")).toBe(true);
    expect((await presenceRows(t))[0]!.peerId).toBe("peer-new");
  });

  it("retires a dropped peer instead of deleting its files at once", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    await beat(t, token, { peerId: "peer-a" });
    const direct = await addP2pItem(t, spaceId, "peer-a");

    // A dropped signaling socket, not a closed tab: the peer stops being
    // advertised, but its file has a grace window to be re-advertised.
    await beat(t, token);

    const [peer] = await peers(t);

    expect(peer).toMatchObject({ peerId: "peer-a", online: false });
    expect(peer!.retiredAt).toBeTypeOf("number");
    expect((await items(t)).map((item) => item._id)).toEqual([direct]);
    expect((await presenceRows(t))[0]!.peerId).toBeUndefined();
  });

  it("revives a peer that comes back inside its grace window", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    await beat(t, token, { peerId: "peer-a" });
    const direct = await addP2pItem(t, spaceId, "peer-a");
    await beat(t, token);

    // The socket reconnected under the same id before the window closed.
    await beat(t, token, { peerId: "peer-a" });

    const [peer] = await peers(t);

    expect(peer).toMatchObject({ peerId: "peer-a", online: true });
    expect(peer!.retiredAt).toBeUndefined();
    expect((await items(t)).map((item) => item._id)).toEqual([direct]);
  });

  it("drops a retired peer's files once its grace window has passed", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    await beat(t, token, { peerId: "peer-a" });
    await addP2pItem(t, spaceId, "peer-a");
    await beat(t, token);

    await ageRetirement(t);
    await beat(t, token);

    expect(await peers(t)).toHaveLength(0);
    expect(await items(t)).toHaveLength(0);
  });

  it("rejects a peer id that belongs to another space", async () => {
    const t = newSpace();
    const laptop = await join(t);
    const phone = await join(t, {
      network: "phone",
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
      label: "Phone",
    });

    await beat(t, phone.token, {
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
      peerId: "peer-phone",
    });

    await expect(
      beat(t, laptop.token, { peerId: "peer-phone" }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });

    // The failed mutation rolled back: the laptop tab's join-time row is
    // unchanged (one per joined tab), nothing extra was written, and the
    // phone's peer is untouched.
    expect(await presenceRows(t)).toHaveLength(2);
    expect((await presenceRows(t)).some((row) => row.tabId === TAB_ID)).toBe(
      true,
    );
    expect((await peers(t))[0]!.online).toBe(true);
  });

  it("does not bump space activity", async () => {
    const t = newSpace();
    const { token } = await join(t);

    const before = await t.run(async (ctx) =>
      ctx.db.query("spaceActivity").unique(),
    );

    await beat(t, token);

    expect(
      await t.run(async (ctx) => ctx.db.query("spaceActivity").unique()),
    ).toEqual(before);
  });

  it("rejects invalid input and expired tokens", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await expect(beat(t, token, { deviceId: "laptop" })).rejects.toMatchObject({
      data: { code: "VALIDATION" },
    });
    await expect(beat(t, token, { tabId: "" })).rejects.toMatchObject({
      data: { code: "VALIDATION" },
    });
    await expect(
      beat(t, token, { label: "x".repeat(65) }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });
    await expect(beat(t, tokenFor("laptop", -1))).rejects.toMatchObject({
      data: { code: "TOKEN_EXPIRED" },
    });
  });
});

describe("presence.heartbeat ceiling", () => {
  it("drops beats past the network ceiling without failing the call", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    await t.run(async (ctx) => {
      await ctx.db.insert("rateLimits", {
        key: `presence.heartbeat:${spaceId}`,
        windowStart: Date.now(),
        count: RATE_LIMITS.presenceHeartbeat.limit,
      });
    });

    // A new tab would normally create a presence row, a peer, and possibly a
    // device. Past the ceiling none of that happens, but the caller still gets
    // a usable clock reading instead of an error that would look like an outage.
    const result = await beat(t, token, {
      tabId: OTHER_TAB_ID,
      peerId: "peer-overflow",
    });

    expect(result.serverTime).toBeGreaterThan(0);
    expect(await presenceRows(t)).toHaveLength(1);
    expect(await peers(t)).toHaveLength(0);
    expect(await devices(t)).toHaveLength(1);
  });

  it("keeps counting once the window has rolled over", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    await t.run(async (ctx) => {
      await ctx.db.insert("rateLimits", {
        key: `presence.heartbeat:${spaceId}`,
        windowStart: Date.now() - RATE_LIMITS.presenceHeartbeat.windowMs - 1,
        count: RATE_LIMITS.presenceHeartbeat.limit,
      });
    });

    await beat(t, token, { tabId: OTHER_TAB_ID });

    expect(await presenceRows(t)).toHaveLength(2);
  });
});

describe("presence.leave", () => {
  async function leave(
    t: TestConvex,
    token: string,
    overrides: Partial<{
      deviceId: string;
      tabId: string;
      peerId: string;
    }> = {},
  ) {
    return t.mutation(api.presence.leave, {
      token,
      deviceId: overrides.deviceId ?? DEVICE_ID,
      tabId: overrides.tabId ?? TAB_ID,
      ...(overrides.peerId === undefined ? {} : { peerId: overrides.peerId }),
    });
  }

  it("removes only this tab's row while another tab keeps the device online", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await beat(t, token, { tabId: OTHER_TAB_ID });
    await leave(t, token);

    const rows = await presenceRows(t);

    expect(rows.map((row) => row.tabId)).toEqual([OTHER_TAB_ID]);
    expect((await devices(t))[0]!.online).toBe(true);
  });

  it("marks the device offline when its last tab leaves", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await beat(t, token);
    await leave(t, token);

    expect(await presenceRows(t)).toHaveLength(0);
    expect((await devices(t))[0]!.online).toBe(false);
  });

  it("ignores a stale row from a crashed tab", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    const now = Date.now();

    await t.run(async (ctx) => {
      await ctx.db.insert("presence", {
        spaceId,
        tabId: "tab-crashed",
        deviceId: DEVICE_ID,
        lastSeenAt: now - DEVICE_OFFLINE_MS - 1,
      });
    });

    await leave(t, token);

    expect((await devices(t))[0]!.online).toBe(false);
  });

  it("marks the peer offline and deletes its P2P files", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    await beat(t, token, { peerId: "peer-a" });
    await addP2pItem(t, spaceId, "peer-a");
    const cloud = await addCloudItem(t, spaceId, "peer-a");

    await leave(t, token);

    expect((await peers(t))[0]!.online).toBe(false);
    expect((await items(t)).map((item) => item._id)).toEqual([cloud]);
  });

  it("is idempotent", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await beat(t, token, { peerId: "peer-a" });
    await leave(t, token);

    await expect(leave(t, token)).resolves.toBeNull();
    await expect(leave(t, token, { peerId: "peer-a" })).resolves.toBeNull();
    expect((await devices(t))[0]!.online).toBe(false);
  });

  it("still retires an argument peer after the row was swept", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    await beat(t, token, { peerId: "peer-a" });
    await addP2pItem(t, spaceId, "peer-a");
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("presence").collect()) {
        await ctx.db.delete(row._id);
      }
    });

    await leave(t, token, { peerId: "peer-a" });

    expect(await peers(t)).toHaveLength(0);
    expect(await items(t)).toHaveLength(0);
  });

  it("rejects an expired token", async () => {
    const t = newSpace();
    await join(t);

    await expect(leave(t, tokenFor("laptop", -1))).rejects.toMatchObject({
      data: { code: "TOKEN_EXPIRED" },
    });
  });
});

describe("cleanup.sweep for silent deaths", () => {
  /**
   * Move a tab's presence back past the offline window.
   *
   * A locked phone or a force-quit browser never sends `leave`, so this is the
   * state the cron actually sees: a row that simply stopped being refreshed.
   */
  async function silence(t: TestConvex, tabId?: string) {
    const staleAt = Date.now() - DEVICE_OFFLINE_MS - 1;

    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("presence").collect()) {
        if (tabId === undefined || row.tabId === tabId) {
          await ctx.db.patch(row._id, { lastSeenAt: staleAt });
        }
      }
    });
  }

  it("flips a device offline when its tab stops beating", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await beat(t, token);
    await silence(t);

    const result = await t.mutation(internal.cleanup.sweep, {});

    expect(result.stalePresence).toBe(1);
    expect(await presenceRows(t)).toHaveLength(0);
    expect((await devices(t))[0]!.online).toBe(false);
  });

  it("keeps a device online while another tab is still live", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await beat(t, token);
    await beat(t, token, { tabId: OTHER_TAB_ID });
    await silence(t, TAB_ID);

    await t.mutation(internal.cleanup.sweep, {});

    expect(await presenceRows(t)).toHaveLength(1);
    expect((await devices(t))[0]!.online).toBe(true);
  });

  it("retires the peer and drops its direct-only files", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    await beat(t, token, { peerId: "peer-a" });
    await addP2pItem(t, spaceId, "peer-a");
    await silence(t);

    await t.mutation(internal.cleanup.sweep, {});

    expect(await peers(t)).toHaveLength(0);
    expect(await items(t)).toHaveLength(0);
  });

  it("keeps a peer row that still backs a cloud copy", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    await beat(t, token, { peerId: "peer-a" });
    await addCloudItem(t, spaceId, "peer-a");
    await silence(t);

    await t.mutation(internal.cleanup.sweep, {});

    // The row stays, offline, because it answers "is the LAN fast path for
    // this kept file still there?" — and the answer is no.
    expect((await peers(t))[0]!.online).toBe(false);
    expect(await items(t)).toHaveLength(1);
  });

  it("leaves live tabs alone", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await beat(t, token);

    const result = await t.mutation(internal.cleanup.sweep, {});

    expect(result.stalePresence).toBe(0);
    expect(await presenceRows(t)).toHaveLength(1);
    expect((await devices(t))[0]!.online).toBe(true);
    expect(await items(t)).toHaveLength(0);
  });

  it("flips the device back online when it returns", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await beat(t, token);
    await silence(t);
    await t.mutation(internal.cleanup.sweep, {});
    expect((await devices(t))[0]!.online).toBe(false);

    await beat(t, token);

    expect(await presenceRows(t)).toHaveLength(1);
    expect((await devices(t))[0]!.online).toBe(true);
  });
});

describe("presence.heartbeat sweep", () => {
  it("drops a note that expired before this beat", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);
    const now = Date.now();

    await t.run(async (ctx) =>
      ctx.db.insert("items", {
        spaceId,
        kind: "text",
        storage: "text",
        textBody: "gone soon",
        sizeBytes: 9,
        b2State: "none",
        deviceId: DEVICE_ID,
        ready: true,
        createdAt: now - TEXT_TTL_MS - 1,
        expiresAt: now - 1,
      }),
    );

    await beat(t, token);

    expect(await items(t)).toHaveLength(0);
  });
});

describe("cleanup.sweep for idle spaces", () => {
  async function ageActivity(t: TestConvex) {
    const idleAt = Date.now() - STALE_SPACE_MS - 1;

    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("spaceActivity").collect()) {
        await ctx.db.patch(row._id, { lastActiveAt: idleAt });
      }
    });
  }

  async function spaces(t: TestConvex) {
    return t.run(async (ctx) => ctx.db.query("spaces").collect());
  }

  async function activityRows(t: TestConvex) {
    return t.run(async (ctx) => ctx.db.query("spaceActivity").collect());
  }

  async function silenceAll(t: TestConvex) {
    const staleAt = Date.now() - DEVICE_OFFLINE_MS - 1;

    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("presence").collect()) {
        await ctx.db.patch(row._id, { lastSeenAt: staleAt });
      }
    });
  }

  it("deletes a day-old space whose last tab and items are gone", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await beat(t, token);
    await silenceAll(t);
    await ageActivity(t);

    const result = await t.mutation(internal.cleanup.sweep, {});

    expect(result.idleSpaces).toBe(1);
    expect(await spaces(t)).toHaveLength(0);
    expect(await activityRows(t)).toHaveLength(0);
    expect(await devices(t)).toHaveLength(0);
    expect(await presenceRows(t)).toHaveLength(0);
  });

  it("keeps a day-old space that still holds an item", async () => {
    const t = newSpace();
    const { spaceId } = await join(t);
    const now = Date.now();

    await t.run(async (ctx) =>
      ctx.db.insert("items", {
        spaceId,
        kind: "text",
        storage: "text",
        textBody: "still wanted",
        sizeBytes: 12,
        b2State: "none",
        deviceId: DEVICE_ID,
        ready: true,
        createdAt: now,
        expiresAt: now + TEXT_TTL_MS,
      }),
    );

    await silenceAll(t);
    await ageActivity(t);

    const result = await t.mutation(internal.cleanup.sweep, {});

    expect(result.idleSpaces).toBe(0);
    expect(await spaces(t)).toHaveLength(1);
    expect(await items(t)).toHaveLength(1);
  });

  it("keeps a day-old space while a tab is still beating", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await beat(t, token);
    await ageActivity(t);

    const result = await t.mutation(internal.cleanup.sweep, {});

    expect(result.idleSpaces).toBe(0);
    expect(await spaces(t)).toHaveLength(1);
  });
});

describe("cleanup.sweep for stale rate limits", () => {
  const LONGEST_WINDOW_MS = Math.max(
    ...Object.values(RATE_LIMITS).map((policy) => policy.windowMs),
  );

  it("deletes counters older than every window and keeps fresh ones", async () => {
    const t = newSpace();
    await join(t);
    const now = Date.now();

    const [oldRow, freshRow] = await t.run(async (ctx) => [
      await ctx.db.insert("rateLimits", {
        key: "session.join:rotated-device",
        windowStart: now - LONGEST_WINDOW_MS - 1,
        count: 5,
      }),
      await ctx.db.insert("rateLimits", {
        key: "session.join:current-device",
        windowStart: now,
        count: 1,
      }),
    ]);

    const result = await t.mutation(internal.cleanup.sweep, {});

    expect(result.staleRateLimits).toBe(1);
    expect(await t.run((ctx) => ctx.db.get(oldRow))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(freshRow))).not.toBeNull();
  });
});
