import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { resetConvexEnv } from "../../convex/lib/env";
import schema from "../../convex/schema";
import {
  CLOUD_TTL_MS,
  MAX_FILE_BYTES,
  PENDING_UPLOAD_TTL_MS,
  PRESIGN_GET_TTL_SECONDS,
  PRESIGN_PUT_TTL_SECONDS,
} from "../../src/lib/shared/limits";
import { createSessionToken } from "../../src/lib/shared/token";
import {
  createFakeStorage,
  FAKE_STORAGE_ORIGIN,
  installFakeStorage,
  type FakeStorage,
} from "../fixtures/fake-storage";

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

let active: TestConvex | null = null;

const newSpace = () => {
  const t = convexTest(schema, modules);
  active = t;

  return t;
};

function spaceKey(network: string): string {
  return `key-for-${network}`.padEnd(43, "0");
}

function tokenFor(network: string): string {
  return createSessionToken(
    { spaceKey: spaceKey(network), spaceName: SPACE_NAME },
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
    keepInCloud: true,
    ...rest,
    ...(peerId === null ? {} : { peerId }),
  });
}

async function ledger(t: TestConvex) {
  return t.run(async (ctx) =>
    ctx.db
      .query("usage")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique(),
  );
}

async function item(t: TestConvex, itemId: Id<"items">) {
  return t.run(async (ctx) => ctx.db.get(itemId));
}

/** Give the fake bucket an object that matches a reservation exactly. */
function storeObject(
  fake: FakeStorage,
  key: string,
  sizeBytes: number,
  contentType = "application/pdf",
) {
  fake.objects.set(key, { contentLength: sizeBytes, contentType });
}

/** The key is server-only, so tests read it from the row, never from the client. */
async function keyOf(t: TestConvex, itemId: Id<"items">): Promise<string> {
  const doc = await item(t, itemId);

  if (doc?.b2Key === undefined) {
    throw new Error("Expected the item to own an object.");
  }

  return doc.b2Key;
}

/**
 * Run the object deletions that mutations can only schedule.
 *
 * Fake timers are installed for the whole file (see `beforeEach`), so a removal
 * that waits out a presigned PUT is advanced here just like a `runAfter(0)` one.
 * Installing them only at drain time would leave a timer registered against the
 * real clock that `runAllTimers` could never fire.
 */
async function drainScheduled(t: TestConvex) {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
}

let fake: FakeStorage;

beforeEach(() => {
  process.env.SESSION_SECRET = SECRET;
  fake = installFakeStorage(createFakeStorage());
  // Removals of pending uploads are delayed by design, so the clock has to be
  // controllable before the first scheduling call, not just at drain time.
  vi.useFakeTimers();
});

/**
 * Drain whatever a test scheduled, so a removal queued by one test cannot land
 * in the next test's fake bucket and make a later assertion lie.
 */
afterEach(async () => {
  const t = active;
  active = null;

  try {
    if (t !== null) {
      await drainScheduled(t);
    }
  } finally {
    vi.useRealTimers();
  }
});

describe("uploads.start (cloud)", () => {
  it("reports that cloud copies are available on a configured deployment", async () => {
    const t = newSpace();

    await expect(t.query(api.uploads.cloudStatus, {})).resolves.toEqual({
      available: true,
    });
  });

  it("signs a PUT for the sanitized name with the stored content type", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const result = await start(t, {
      token: laptop.token,
      fileName: "../../etc/report.pdf",
      size: 5 * MB,
    });

    expect(result.mode).toBe("cloud");
    expect(result.upload).toBeDefined();
    expect(result.upload?.url).toContain(FAKE_STORAGE_ORIGIN);
    expect(result.upload?.method).toBe("PUT");
    expect(result.upload?.expiresIn).toBe(PRESIGN_PUT_TTL_SECONDS);
    expect(result.upload?.headers["Content-Type"]).toBe("application/pdf");
    expect(result.upload?.headers["Content-Disposition"]).toContain(
      'attachment; filename="report.pdf"',
    );

    // One signed key, named after the sanitized file inside the item prefix.
    expect(fake.puts).toHaveLength(1);
    expect(fake.puts[0]?.key).toMatch(
      /^items\/[A-Za-z0-9]{8,64}\/[a-f0-9]{32}-report\.pdf$/,
    );
    expect(fake.puts[0]?.key).toBe(await keyOf(t, result.itemId));
  });

  it("mints a transfer token for the direct fast path", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const result = await start(t, { token: laptop.token });

    expect(result.p2pToken).toEqual(expect.any(String));
    expect(result.p2pToken).not.toBe("");
  });

  it("advertises no fast path when the deployment has no transfer secret", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    delete process.env.P2P_TOKEN_SECRET;
    resetConvexEnv();

    const result = await start(t, { token: laptop.token });

    expect(result.p2pToken).toBeUndefined();
    expect(result.mode).toBe("cloud");
  });

  it("refuses a direct share when the deployment has no transfer secret", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    delete process.env.P2P_TOKEN_SECRET;
    resetConvexEnv();

    // A row nobody could ever fetch would hold a slot until its reservation
    // timed out; the honest answer is to refuse the upload.
    await expect(
      start(t, { token: laptop.token, keepInCloud: false }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });

    expect(await ledger(t)).toBeNull();
  });

  it("never stores an object for a direct share", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const result = await start(t, { token: laptop.token, keepInCloud: false });

    expect(result.mode).toBe("p2p");
    expect(result.upload).toBeUndefined();
    expect(fake.puts).toEqual([]);
    expect(fake.gets).toEqual([]);
    expect(fake.stats).toEqual([]);
    expect(fake.removes).toEqual([]);
    expect(await ledger(t)).toBeNull();
  });

  it("releases the reservation when the bucket refuses to sign", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    vi.spyOn(fake.adapter, "presignPut").mockRejectedValueOnce(
      new Error("bucket unavailable"),
    );

    await expect(start(t, { token: laptop.token })).rejects.toMatchObject({
      data: { code: "VALIDATION" },
    });

    expect(await t.run(async (ctx) => ctx.db.query("items").collect())).toEqual(
      [],
    );
    expect(await ledger(t)).toMatchObject({ cloudBytes: 0, cloudCount: 0 });
  });
});

describe("uploads.complete", () => {
  it("verifies the object and starts the one-hour clock", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId } = await start(t, { token: laptop.token });
    const key = await keyOf(t, itemId);

    storeObject(fake, key, 12 * MB);

    const before = Date.now();
    const result = await t.action(api.uploads.complete, {
      token: laptop.token,
      itemId,
    });
    const after = Date.now();

    expect(result).toEqual({ ok: true });

    const doc = await item(t, itemId);

    expect(doc).toMatchObject({
      storage: "cloud",
      b2State: "ready",
      ready: true,
    });

    // The clock starts exactly one hour after readiness, and readiness is
    // stamped inside this call. `convex-test` advances its transaction clock by
    // a millisecond per write, so `readyAt` may sit a few milliseconds past the
    // `after` sample; the allowance covers that harness detail, not the product.
    expect(doc?.expiresAt).toBe((doc?.readyAt ?? 0) + CLOUD_TTL_MS);
    expect(doc?.readyAt).toBeGreaterThanOrEqual(before);
    expect(doc?.readyAt).toBeLessThanOrEqual(after + 1_000);
    expect(fake.stats).toEqual([key]);
  });

  it("deletes a copy whose size does not match the reservation", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId } = await start(t, { token: laptop.token });
    const key = await keyOf(t, itemId);

    // One byte short: the upload was truncated.
    storeObject(fake, key, 12 * MB - 1);

    const result = await t.action(api.uploads.complete, {
      token: laptop.token,
      itemId,
    });

    expect(result.ok).toBe(false);
    expect(result.warning).toContain("didn't match");

    // Nothing had registered a listener, so the failed copy has nothing to
    // serve it: the row, its slot, and its ledger bytes are released now.
    expect(await item(t, itemId)).toBeNull();
    expect(await ledger(t)).toMatchObject({ cloudBytes: 0, cloudCount: 0 });

    await drainScheduled(t);

    expect(fake.removes).toEqual([key]);
  });

  it("deletes a copy that never arrived", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId } = await start(t, { token: laptop.token });

    const result = await t.action(api.uploads.complete, {
      token: laptop.token,
      itemId,
    });

    expect(result).toEqual({
      ok: false,
      warning: "The cloud copy never arrived.",
    });
    expect(await item(t, itemId)).toBeNull();
  });

  it("keeps an already-ready copy as a direct item when verification fails", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId } = await start(t, { token: laptop.token });
    const key = await keyOf(t, itemId);

    // The sender registered its transfer listener before the PUT finished, so
    // the file is usable even though the cloud copy is not.
    await t.mutation(api.uploads.ready, {
      token: laptop.token,
      deviceId: DEVICE_ID,
      itemId,
    });
    storeObject(fake, key, 12 * MB - 1);

    const result = await t.action(api.uploads.complete, {
      token: laptop.token,
      itemId,
    });

    expect(result.ok).toBe(false);

    const doc = await item(t, itemId);

    expect(doc).toMatchObject({
      storage: "p2p",
      b2State: "failed",
      ready: true,
    });
    expect(doc?.expiresAt).toBeUndefined();
    expect(await ledger(t)).toMatchObject({ cloudBytes: 0, cloudCount: 0 });

    await drainScheduled(t);

    expect(fake.removes).toEqual([key]);
  });

  it("reports GONE when the item disappeared mid-upload", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId } = await start(t, { token: laptop.token });

    await t.mutation(api.items.remove, {
      token: laptop.token,
      deviceId: DEVICE_ID,
      itemId,
    });

    await expect(
      t.action(api.uploads.complete, { token: laptop.token, itemId }),
    ).resolves.toEqual({ ok: false, code: "GONE" });
  });
});

describe("uploads.fail", () => {
  it("degrades to direct when the sender is live and ready", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId } = await start(t, { token: laptop.token });
    await t.mutation(api.uploads.ready, {
      token: laptop.token,
      deviceId: DEVICE_ID,
      itemId,
    });

    const result = await t.mutation(api.uploads.fail, {
      token: laptop.token,
      itemId,
    });

    expect(result).toEqual({ kept: true });

    const doc = await item(t, itemId);

    expect(doc).toMatchObject({
      storage: "p2p",
      b2State: "failed",
      ready: true,
    });
    expect(doc?.expiresAt).toBeUndefined();
    expect(await ledger(t)).toMatchObject({ cloudBytes: 0, cloudCount: 0 });

    // Repeating it is harmless: the item is already settled.
    await expect(
      t.mutation(api.uploads.fail, { token: laptop.token, itemId }),
    ).resolves.toEqual({ kept: true });
  });

  it("removes the item when no tab is serving it", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId } = await start(t, { token: laptop.token });

    await expect(
      t.mutation(api.uploads.fail, { token: laptop.token, itemId }),
    ).resolves.toEqual({ kept: false });
    expect(await item(t, itemId)).toBeNull();
  });

  it("cannot settle another network's upload", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });
    const other = await join(t, {
      network: "other",
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
    });

    const { itemId } = await start(t, { token: laptop.token });

    await expect(
      t.mutation(api.uploads.fail, { token: other.token, itemId }),
    ).rejects.toMatchObject({ data: { code: "GONE" } });
    expect(await item(t, itemId)).not.toBeNull();
  });
});

describe("files.downloadInfo", () => {
  async function readyCloudCopy(t: TestConvex, token: string) {
    const { itemId } = await start(t, { token });
    const key = await keyOf(t, itemId);

    storeObject(fake, key, 12 * MB);
    await t.action(api.uploads.complete, { token, itemId });

    return { itemId, key };
  }

  it("offers both routes while the sender is live", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId, key } = await readyCloudCopy(t, laptop.token);

    const info = await t.action(api.files.downloadInfo, {
      token: laptop.token,
      itemId,
    });

    expect(info.p2p?.peerId).toBe(PEER_ID);
    expect(info.p2p?.token).toEqual(expect.any(String));
    expect(info.cloud?.url).toBe(`${FAKE_STORAGE_ORIGIN}/get/${key}`);
    expect(fake.gets).toEqual([key]);
    expect(info.cloud?.expiresAt).toBeGreaterThan(Date.now());
  });

  it("falls back to the cloud copy after the sender leaves", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId, key } = await readyCloudCopy(t, laptop.token);

    await t.mutation(api.presence.leave, {
      token: laptop.token,
      deviceId: DEVICE_ID,
      tabId: TAB_ID,
      peerId: PEER_ID,
    });

    const info = await t.action(api.files.downloadInfo, {
      token: laptop.token,
      itemId,
    });

    expect(info.p2p).toBeUndefined();
    expect(info.cloud?.url).toBe(`${FAKE_STORAGE_ORIGIN}/get/${key}`);
  });

  it("asks for a short-lived GET", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });
    const { itemId } = await readyCloudCopy(t, laptop.token);

    const presign = vi.spyOn(fake.adapter, "presignGet");

    await t.action(api.files.downloadInfo, { token: laptop.token, itemId });

    expect(presign).toHaveBeenCalledWith(
      expect.objectContaining({ expiresIn: PRESIGN_GET_TTL_SECONDS }),
    );
  });

  it("refuses when the copy expired and the sender is gone", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });
    const { itemId } = await readyCloudCopy(t, laptop.token);

    await t.run(async (ctx) =>
      ctx.db.patch(itemId, { expiresAt: Date.now() - 1 }),
    );

    await t.mutation(api.presence.leave, {
      token: laptop.token,
      deviceId: DEVICE_ID,
      tabId: TAB_ID,
      peerId: PEER_ID,
    });

    await expect(
      t.action(api.files.downloadInfo, { token: laptop.token, itemId }),
    ).rejects.toMatchObject({ data: { code: "GONE" } });
  });

  it("ends the fast path when a kept copy expires", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });
    const { itemId } = await readyCloudCopy(t, laptop.token);

    // The sender is still live, but the countdown the user saw has ended.
    await t.run(async (ctx) =>
      ctx.db.patch(itemId, { expiresAt: Date.now() - 1 }),
    );

    await expect(
      t.action(api.files.downloadInfo, { token: laptop.token, itemId }),
    ).rejects.toMatchObject({ data: { code: "GONE" } });
  });

  it("does not reveal another network's file", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });
    const other = await join(t, {
      network: "other",
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
    });

    const { itemId } = await readyCloudCopy(t, laptop.token);

    await expect(
      t.action(api.files.downloadInfo, { token: other.token, itemId }),
    ).rejects.toMatchObject({ data: { code: "GONE" } });
  });
});

describe("object lifecycle", () => {
  it("deletes the object when an item is removed", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId } = await start(t, { token: laptop.token });
    const key = await keyOf(t, itemId);

    storeObject(fake, key, 12 * MB);
    await t.action(api.uploads.complete, { token: laptop.token, itemId });

    await t.mutation(api.items.remove, {
      token: laptop.token,
      deviceId: DEVICE_ID,
      itemId,
    });
    await drainScheduled(t);

    expect(fake.removes).toEqual([key]);
  });

  it("waits out the presigned PUT before deleting a cancelled upload's object", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId } = await start(t, { token: laptop.token });
    const key = await keyOf(t, itemId);

    // Cancelling deletes the row at once, but the browser's PUT keeps running.
    // Removing the object now would race those bytes and let them re-create it.
    await t.mutation(api.items.remove, {
      token: laptop.token,
      deviceId: DEVICE_ID,
      itemId,
    });

    expect(await item(t, itemId)).toBeNull();
    expect(await ledger(t)).toMatchObject({ cloudBytes: 0, cloudCount: 0 });

    // A second is far past `runAfter(0)`, yet the object is still there: the
    // removal is waiting for the upload window to close.
    vi.advanceTimersByTime(1_000);
    await t.finishInProgressScheduledFunctions();

    expect(fake.removes).toEqual([]);

    // Once the signed URL has expired, nothing can write the object again.
    vi.advanceTimersByTime(PRESIGN_PUT_TTL_SECONDS * 1000);
    await t.finishInProgressScheduledFunctions();

    expect(fake.removes).toEqual([key]);
  });

  it("deletes the object when a cloud copy expires", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId } = await start(t, { token: laptop.token });
    const key = await keyOf(t, itemId);

    storeObject(fake, key, 12 * MB);
    await t.action(api.uploads.complete, { token: laptop.token, itemId });

    await t.run(async (ctx) =>
      ctx.db.patch(itemId, { expiresAt: Date.now() - 1 }),
    );

    const result = await t.mutation(internal.cleanup.sweep, {});

    expect(result.removed).toBe(1);
    expect(await ledger(t)).toMatchObject({ cloudBytes: 0, cloudCount: 0 });

    await drainScheduled(t);

    expect(fake.removes).toEqual([key]);
  });

  it("cleans up an abandoned reservation and its object", async () => {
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
        b2Key: "items/abandoned/half-sent.bin",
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

    const result = await t.mutation(internal.cleanup.sweep, {});

    expect(result.abandoned).toBe(1);
    expect(await ledger(t)).toMatchObject({ cloudBytes: 0, cloudCount: 0 });
    expect(await t.run(async (ctx) => ctx.db.query("items").collect())).toEqual(
      [],
    );

    await drainScheduled(t);

    expect(fake.removes).toEqual(["items/abandoned/half-sent.bin"]);
  });

  it("never removes an object for a direct share", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId } = await start(t, {
      token: laptop.token,
      keepInCloud: false,
    });

    await t.mutation(api.items.remove, {
      token: laptop.token,
      deviceId: DEVICE_ID,
      itemId,
    });
    await drainScheduled(t);

    expect(fake.removes).toEqual([]);
  });

  it("repairs a drifted ledger from the rows that hold bytes", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    await t.run(async (ctx) => {
      for (const [index, size] of [10 * MB, 20 * MB].entries()) {
        await ctx.db.insert("items", {
          spaceId: laptop.spaceId,
          kind: "file",
          storage: "cloud",
          fileName: `kept-${index}.bin`,
          mimeType: "application/octet-stream",
          sizeBytes: size,
          b2Key: `items/kept/kept-${index}.bin`,
          b2State: "ready",
          slot: index + 1,
          deviceId: DEVICE_ID,
          ready: true,
          createdAt: Date.now(),
          expiresAt: Date.now() + CLOUD_TTL_MS,
        });
      }

      // Drifted: the ledger thinks nothing is stored.
      await ctx.db.insert("usage", {
        key: "global",
        cloudBytes: 0,
        cloudCount: 0,
      });
    });

    const result = await t.mutation(internal.cleanup.reconcile, {});

    expect(result.reconciled).toBe(true);
    expect(await ledger(t)).toMatchObject({
      cloudBytes: 30 * MB,
      cloudCount: 2,
    });
  });
});

describe("file ceiling", () => {
  it("refuses an oversized object even when the reservation lied about size", async () => {
    const t = newSpace();
    const laptop = await join(t, { peerId: PEER_ID });

    const { itemId } = await start(t, { token: laptop.token });
    const key = await keyOf(t, itemId);

    // A bucket cannot hold more than the reservation allows, but a mismatch in
    // either direction is a failure and everything is cleaned up.
    storeObject(fake, key, MAX_FILE_BYTES + 1);

    const result = await t.action(api.uploads.complete, {
      token: laptop.token,
      itemId,
    });

    expect(result.ok).toBe(false);
    expect(await item(t, itemId)).toBeNull();
  });
});
