import { convexTest } from "convex-test";
import { beforeEach, describe, expect, it } from "vitest";

import { api, internal } from "../../convex/_generated/api";
import { resetConvexEnv } from "../../convex/lib/env";
import schema from "../../convex/schema";
import {
  GLOBAL_CLOUD_CAP_BYTES,
  MAX_FILES_PER_SPACE,
  MAX_FILE_BYTES,
  MAX_SPACE_CLOUD_BYTES,
  PEER_OFFLINE_MS,
  PENDING_UPLOAD_TTL_MS,
  RATE_LIMITS,
  TEXT_TTL_MS,
} from "../../src/lib/shared/limits";
import { createSessionToken } from "../../src/lib/shared/token";

const modules = import.meta.glob("../../convex/**/*.ts");

const SECRET = "s".repeat(32);
const DEVICE_ID = "3f2f0f3e-9c1a-4c3e-8f77-2a1b3c4d5e6f";
const OTHER_DEVICE_ID = "8b1c2d3e-4f50-4a6b-9c8d-7e6f5a4b3c2d";
const TAB_ID = "tab-laptop";
const OTHER_TAB_ID = "tab-phone";
const PEER_ID = "peer-laptop";
const LABEL = "Laptop";
const SPACE_NAME = "Quiet Maple";

const MB = 1024 * 1024;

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
    peerId?: string;
    label?: string;
  } = {},
) {
  const token = tokenFor(options.network ?? "laptop");
  const deviceId = options.deviceId ?? DEVICE_ID;
  const tabId = options.tabId ?? TAB_ID;

  const result = await t.mutation(api.session.join, {
    token,
    deviceId,
    tabId,
    label: options.label ?? LABEL,
  });

  // A real client registers its PeerJS id on the next heartbeat, so the peer
  // row exists before any file references it.
  if (options.peerId !== undefined) {
    await t.mutation(api.presence.heartbeat, {
      token,
      deviceId,
      tabId,
      peerId: options.peerId,
    });
  }

  return { token, spaceId: result.spaceId };
}

type StartOptions = {
  token: string;
  deviceId?: string;
  peerId?: string | null;
  fileName?: string;
  mimeType?: string;
  size?: number;
  keepInCloud?: boolean;
};

function start(t: TestConvex, options: StartOptions) {
  const { peerId = PEER_ID, ...rest } = options;

  return t.action(api.uploads.start, {
    deviceId: DEVICE_ID,
    fileName: "report.pdf",
    mimeType: "application/pdf",
    size: 12 * MB,
    keepInCloud: false,
    ...rest,
    ...(peerId === null ? {} : { peerId }),
  });
}

function reserveCloud(t: TestConvex, options: StartOptions) {
  const { peerId = null, ...rest } = options;

  return t.mutation(internal.uploadsDb.reserve, {
    deviceId: DEVICE_ID,
    fileName: "report.pdf",
    mimeType: "application/pdf",
    size: 12 * MB,
    keepInCloud: true,
    ...rest,
    ...(peerId === null ? {} : { peerId }),
  });
}

async function board(t: TestConvex, token: string) {
  return t.query(api.board.items, { token });
}

async function files(t: TestConvex) {
  return t.run(async (ctx) => ctx.db.query("items").collect());
}

async function ledger(t: TestConvex) {
  return t.run(async (ctx) =>
    ctx.db
      .query("usage")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique(),
  );
}

beforeEach(() => {
  process.env.SESSION_SECRET = SECRET;
  // Direct shares need a transfer secret to mint a per-item token.
  process.env.P2P_TOKEN_SECRET = "p".repeat(32);
  resetConvexEnv();
});

describe("uploads.start (direct)", () => {
  it("reserves the first slot and shows a pending row to other devices", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });
    const phone = await join(t, {
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
      label: "Phone",
    });

    const result = await start(t, {
      token: laptop.token,
      fileName: "holiday.jpg",
      mimeType: "image/jpeg",
      size: 5 * MB,
    });

    expect(result.mode).toBe("p2p");
    expect(result.slot).toBe(1);

    const seen = await board(t, phone.token);

    expect(seen.items).toHaveLength(1);
    expect(seen.items[0]).toMatchObject({
      id: result.itemId,
      kind: "file",
      storage: "p2p",
      fileName: "holiday.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 5 * MB,
      slot: 1,
      peerId: PEER_ID,
      deviceId: DEVICE_ID,
      ready: false,
      b2State: "none",
    });
    // The object key is server-only and never reaches a browser.
    expect(seen.items[0]).not.toHaveProperty("b2Key");
  });

  it("keeps only the last path segment of a name and normalizes an empty mime type", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const result = await start(t, {
      token: laptop.token,
      fileName: "../../etc/passwd",
      mimeType: "",
    });

    const doc = await t.run(async (ctx) => ctx.db.get(result.itemId));

    expect(doc).toMatchObject({
      fileName: "passwd",
      mimeType: "application/octet-stream",
    });
  });

  it("rejects an empty or oversized file", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    await expect(
      start(t, { token: laptop.token, size: 0 }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });

    await expect(
      start(t, { token: laptop.token, size: MAX_FILE_BYTES + 1 }),
    ).rejects.toMatchObject({ data: { code: "TOO_LARGE" } });

    expect(await files(t)).toHaveLength(0);
  });

  it("needs an open connection for a direct-only file", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    await expect(
      start(t, { token: laptop.token, peerId: null }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });
  });

  it("becomes downloadable only after the sender registers a listener", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId } = await start(t, { token: laptop.token });

    await expect(
      t.mutation(api.uploads.ready, {
        token: laptop.token,
        deviceId: DEVICE_ID,
        itemId,
      }),
    ).resolves.toBeNull();

    const seen = await board(t, laptop.token);

    expect(seen.items[0]).toMatchObject({ id: itemId, ready: true });

    // Announcing twice is not an error: a reconnect re-registers the listener.
    await expect(
      t.mutation(api.uploads.ready, {
        token: laptop.token,
        deviceId: DEVICE_ID,
        itemId,
      }),
    ).resolves.toBeNull();
  });

  it("refuses to prepare a file reserved by another device", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });
    const phone = await join(t, {
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
      label: "Phone",
    });

    const { itemId } = await start(t, { token: laptop.token });

    // The phone can see and delete the row, but it does not hold the bytes, so
    // announcing them ready would only advertise a file nothing could serve.
    await expect(
      t.mutation(api.uploads.ready, {
        token: phone.token,
        deviceId: OTHER_DEVICE_ID,
        itemId,
      }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });

    const seen = await board(t, laptop.token);

    expect(seen.items[0]).toMatchObject({ id: itemId, ready: false });
  });

  it("reports ready as gone after the item was deleted", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });
    const { itemId } = await start(t, { token: laptop.token });

    await t.mutation(api.items.remove, {
      token: laptop.token,
      deviceId: DEVICE_ID,
      itemId,
    });

    await expect(
      t.mutation(api.uploads.ready, {
        token: laptop.token,
        deviceId: DEVICE_ID,
        itemId,
      }),
    ).rejects.toMatchObject({ data: { code: "GONE" } });
  });

  it("refuses a sixth file", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    for (let index = 1; index <= MAX_FILES_PER_SPACE; index += 1) {
      await start(t, { token: laptop.token, fileName: `file-${index}.bin` });
    }

    await expect(
      start(t, { token: laptop.token, fileName: "one-too-many.bin" }),
    ).rejects.toMatchObject({ data: { code: "SPACE_FULL" } });

    expect(await files(t)).toHaveLength(MAX_FILES_PER_SPACE);
  });

  it("never hands the same slot to two reservations", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const results = await Promise.all([
      start(t, { token: laptop.token, fileName: "a.bin" }),
      start(t, { token: laptop.token, fileName: "b.bin" }),
      start(t, { token: laptop.token, fileName: "c.bin" }),
    ]);

    expect(results.map((result) => result.slot)).toEqual([1, 2, 3]);
    expect(new Set(results.map((result) => result.itemId)).size).toBe(3);
  });

  it("reuses the lowest free slot after a delete", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const first = await start(t, { token: laptop.token, fileName: "a.bin" });
    await start(t, { token: laptop.token, fileName: "b.bin" });
    const third = await start(t, { token: laptop.token, fileName: "c.bin" });

    await t.mutation(api.items.remove, {
      token: laptop.token,
      deviceId: DEVICE_ID,
      itemId: third.itemId,
    });

    const replacement = await start(t, {
      token: laptop.token,
      fileName: "d.bin",
    });

    expect(replacement.slot).toBe(third.slot);
    expect((await board(t, laptop.token)).items).toHaveLength(3);
    expect(first.slot).toBe(1);
  });

  it("frees the slot when the sender leaves", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });
    const phone = await join(t, {
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
      label: "Phone",
    });

    await start(t, { token: laptop.token });
    expect((await board(t, phone.token)).items).toHaveLength(1);

    await t.mutation(api.presence.leave, {
      token: laptop.token,
      deviceId: DEVICE_ID,
      tabId: TAB_ID,
      peerId: PEER_ID,
    });

    expect((await board(t, phone.token)).items).toEqual([]);
  });

  it("frees a slot held by an abandoned reservation", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });
    const now = Date.now();

    const abandoned = await t.run(async (ctx) =>
      ctx.db.insert("items", {
        spaceId: laptop.spaceId,
        kind: "file",
        storage: "p2p",
        fileName: "stuck.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 1 * MB,
        b2State: "none",
        peerId: PEER_ID,
        slot: 1,
        deviceId: DEVICE_ID,
        ready: false,
        createdAt: now - PENDING_UPLOAD_TTL_MS - 1,
      }),
    );

    const result = await start(t, { token: laptop.token });

    expect(result.slot).toBe(1);
    expect(await t.run(async (ctx) => ctx.db.get(abandoned))).toBeNull();
  });

  it("frees a slot whose sender stopped serving it", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });
    const now = Date.now();

    const orphan = await t.run(async (ctx) =>
      ctx.db.insert("items", {
        spaceId: laptop.spaceId,
        kind: "file",
        storage: "p2p",
        fileName: "gone.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 1 * MB,
        b2State: "none",
        peerId: "peer-that-never-beat",
        slot: 1,
        deviceId: DEVICE_ID,
        ready: true,
        createdAt: now - PEER_OFFLINE_MS - 1,
      }),
    );

    const result = await start(t, { token: laptop.token });

    expect(result.slot).toBe(1);
    expect(await t.run(async (ctx) => ctx.db.get(orphan))).toBeNull();
  });

  it("rate limits repeated starts", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    for (let index = 0; index < RATE_LIMITS.uploadsStart.limit; index += 1) {
      const { itemId } = await start(t, {
        token: laptop.token,
        fileName: `burst-${index}.bin`,
      });

      // Free the slot so the limit, not the file cap, is what trips.
      await t.mutation(api.items.remove, {
        token: laptop.token,
        deviceId: DEVICE_ID,
        itemId,
      });
    }

    await expect(start(t, { token: laptop.token })).rejects.toMatchObject({
      data: { code: "RATE_LIMITED" },
    });
  });

  it("rejects an expired token without reserving", async () => {
    const t = newSpace();
    await join(t, { peerId: PEER_ID });

    await expect(
      start(t, { token: tokenFor("laptop", -1) }),
    ).rejects.toMatchObject({ data: { code: "TOKEN_EXPIRED" } });
    expect(await files(t)).toHaveLength(0);
  });
});

describe("cloud reservations", () => {
  it("reports no cloud copies when the deployment has no bucket", async () => {
    const t = newSpace();

    await expect(t.query(api.uploads.cloudStatus, {})).resolves.toEqual({
      available: false,
    });
  });

  it("claims the global ledger and releases it on delete", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId, mode, slot } = await reserveCloud(t, {
      token: laptop.token,
      size: 40 * MB,
      peerId: PEER_ID,
    });

    expect(mode).toBe("cloud");
    expect(slot).toBe(1);
    expect(await ledger(t)).toMatchObject({
      cloudBytes: 40 * MB,
      cloudCount: 1,
    });

    await t.mutation(api.items.remove, {
      token: laptop.token,
      deviceId: DEVICE_ID,
      itemId,
    });

    expect(await ledger(t)).toMatchObject({ cloudBytes: 0, cloudCount: 0 });
    expect(await files(t)).toHaveLength(0);
  });

  it("leaves the ledger untouched for a direct file", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    await start(t, { token: laptop.token, size: 40 * MB });

    expect(await ledger(t)).toBeNull();
  });

  it("refuses a reservation that would exceed the global cap", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    await t.run(async (ctx) =>
      ctx.db.insert("usage", {
        key: "global",
        cloudBytes: GLOBAL_CLOUD_CAP_BYTES - 1 * MB,
        cloudCount: 1,
      }),
    );

    await expect(
      reserveCloud(t, { token: laptop.token, size: 4 * MB }),
    ).rejects.toMatchObject({ data: { code: "STORAGE_CAP" } });

    expect(await ledger(t)).toMatchObject({
      cloudBytes: GLOBAL_CLOUD_CAP_BYTES - 1 * MB,
      cloudCount: 1,
    });
    expect(await files(t)).toHaveLength(0);
  });

  it("refuses a space above its own cloud cap", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    await t.run(async (ctx) =>
      ctx.db.insert("items", {
        spaceId: laptop.spaceId,
        kind: "file",
        storage: "cloud",
        fileName: "huge.bin",
        mimeType: "application/octet-stream",
        sizeBytes: MAX_SPACE_CLOUD_BYTES - 10 * MB,
        b2State: "ready",
        slot: 1,
        deviceId: DEVICE_ID,
        ready: true,
        createdAt: Date.now(),
      }),
    );

    await expect(
      reserveCloud(t, { token: laptop.token, size: 20 * MB }),
    ).rejects.toMatchObject({ data: { code: "STORAGE_CAP" } });
  });

  it("refuses a cloud copy when the deployment has no bucket", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    await expect(
      start(t, { token: laptop.token, keepInCloud: true }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });
    expect(await files(t)).toHaveLength(0);
  });
});

describe("cleanup", () => {
  it("releases the ledger when a cloud copy expires", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });
    const now = Date.now();

    await t.run(async (ctx) => {
      await ctx.db.insert("items", {
        spaceId: laptop.spaceId,
        kind: "file",
        storage: "cloud",
        fileName: "old.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 30 * MB,
        b2State: "ready",
        slot: 1,
        deviceId: DEVICE_ID,
        ready: true,
        createdAt: now - TEXT_TTL_MS - 1,
        expiresAt: now - 1,
      });

      await ctx.db.insert("usage", {
        key: "global",
        cloudBytes: 30 * MB,
        cloudCount: 1,
      });
    });

    const result = await t.mutation(internal.cleanup.sweep, {});

    expect(result.removed).toBe(1);
    expect(await ledger(t)).toMatchObject({ cloudBytes: 0, cloudCount: 0 });
  });

  it("releases the ledger on the reservation timeout", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });
    const now = Date.now();

    await t.run(async (ctx) => {
      await ctx.db.insert("items", {
        spaceId: laptop.spaceId,
        kind: "file",
        storage: "cloud",
        fileName: "half-sent.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 25 * MB,
        b2State: "pending",
        slot: 1,
        deviceId: DEVICE_ID,
        ready: false,
        createdAt: now - PENDING_UPLOAD_TTL_MS - 1,
      });

      await ctx.db.insert("usage", {
        key: "global",
        cloudBytes: 25 * MB,
        cloudCount: 1,
      });
    });

    // The reservation sweep runs inside `reserve`, so a new upload is the
    // trigger a real client hits first.
    const { slot } = await reserveCloud(t, {
      token: laptop.token,
      peerId: PEER_ID,
      size: 10 * MB,
    });

    expect(slot).toBe(1);
    expect(await ledger(t)).toMatchObject({
      cloudBytes: 10 * MB,
      cloudCount: 1,
    });
  });
});
