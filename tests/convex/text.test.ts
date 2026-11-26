import { convexTest } from "convex-test";
import { beforeEach, describe, expect, it } from "vitest";

import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { resetConvexEnv } from "../../convex/lib/env";
import schema from "../../convex/schema";
import {
  MAX_TEXT_BYTES,
  MAX_TEXT_NOTES,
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
  const token = tokenFor(options.network ?? "laptop");

  const result = await t.mutation(api.session.join, {
    token,
    deviceId: options.deviceId ?? DEVICE_ID,
    tabId: options.tabId ?? TAB_ID,
    label: options.label ?? LABEL,
  });

  return { token, spaceId: result.spaceId };
}

function createNote(
  t: TestConvex,
  token: string,
  text: string,
  deviceId: string = DEVICE_ID,
) {
  return t.mutation(api.text.create, { token, deviceId, text });
}

async function items(t: TestConvex) {
  return t.run(async (ctx) => ctx.db.query("items").collect());
}

beforeEach(() => {
  process.env.SESSION_SECRET = SECRET;
  resetConvexEnv();
});

async function clearNoteQuota(
  t: TestConvex,
  spaceId: Id<"spaces">,
  deviceId: string = DEVICE_ID,
) {
  await t.run(async (ctx) => {
    const row = await ctx.db
      .query("rateLimits")
      .withIndex("by_key", (q) =>
        q.eq("key", `text.create:${spaceId}:${deviceId}`),
      )
      .unique();

    if (row) {
      await ctx.db.delete(row._id);
    }
  });
}

describe("text.create", () => {
  it("creates a ready note with a one-hour expiry", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    const { itemId } = await createNote(t, token, "hello from the LAN");
    const doc = await t.run(async (ctx) => ctx.db.get(itemId));

    expect(doc).toMatchObject({
      spaceId,
      kind: "text",
      storage: "text",
      textBody: "hello from the LAN",
      sizeBytes: 18,
      b2State: "none",
      deviceId: DEVICE_ID,
      ready: true,
    });
    expect(doc!.expiresAt! - doc!.createdAt).toBe(TEXT_TTL_MS);
  });

  it("accepts exactly 50 KiB of UTF-8 and rejects one byte more", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await expect(
      createNote(t, token, "a".repeat(MAX_TEXT_BYTES)),
    ).resolves.toBeTruthy();

    await expect(
      createNote(t, token, "a".repeat(MAX_TEXT_BYTES + 1)),
    ).rejects.toMatchObject({ data: { code: "TOO_LARGE" } });
  });

  it("counts bytes rather than JavaScript characters", async () => {
    const t = newSpace();
    const { token } = await join(t);

    // 50 KiB characters, but 100 KiB of UTF-8: under the limit by `.length`,
    // over it by the only measure that matters.
    const multibyte = "é".repeat(MAX_TEXT_BYTES);

    expect(multibyte.length).toBe(MAX_TEXT_BYTES);

    await expect(createNote(t, token, multibyte)).rejects.toMatchObject({
      data: { code: "TOO_LARGE" },
    });

    // Exactly half as many is 50 KiB of bytes and is accepted.
    await expect(
      createNote(t, token, "é".repeat(MAX_TEXT_BYTES / 2)),
    ).resolves.toBeTruthy();
  });

  it("rejects empty text", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await expect(createNote(t, token, "")).rejects.toMatchObject({
      data: { code: "VALIDATION" },
    });
    expect(await items(t)).toHaveLength(0);
  });

  it("rejects a malformed device id", async () => {
    const t = newSpace();
    const { token } = await join(t);

    await expect(createNote(t, token, "note", "laptop")).rejects.toMatchObject({
      data: { code: "VALIDATION" },
    });
  });

  it("allows 20 active notes and rejects the 21st", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    for (let index = 0; index < MAX_TEXT_NOTES; index += 1) {
      await createNote(t, token, `note ${index}`);
    }

    // Let the one-minute quota roll over: the note cap is what is under test.
    await clearNoteQuota(t, spaceId);

    await expect(createNote(t, token, "one too many")).rejects.toMatchObject({
      data: { code: "TOO_MANY_NOTES" },
    });
    expect(await items(t)).toHaveLength(MAX_TEXT_NOTES);
  });

  it("sweeps expired notes before applying the limit", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);
    const now = Date.now();

    await t.run(async (ctx) => {
      for (let index = 0; index < MAX_TEXT_NOTES; index += 1) {
        await ctx.db.insert("items", {
          spaceId,
          kind: "text",
          storage: "text",
          textBody: `stale ${index}`,
          sizeBytes: 7,
          b2State: "none",
          deviceId: DEVICE_ID,
          ready: true,
          createdAt: now - TEXT_TTL_MS - 1,
          expiresAt: now - 1,
        });
      }
    });

    await expect(createNote(t, token, "fresh note")).resolves.toBeTruthy();

    const remaining = await items(t);

    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.textBody).toBe("fresh note");
  });

  it("rejects an expired token without writing", async () => {
    const t = newSpace();
    await join(t);

    await expect(
      createNote(t, tokenFor("laptop", -1), "late"),
    ).rejects.toMatchObject({ data: { code: "TOKEN_EXPIRED" } });
    expect(await items(t)).toHaveLength(0);
  });
});

describe("text notes on the board", () => {
  it("reaches another device in the same space in the same query", async () => {
    const t = newSpace();
    const laptop = await join(t);
    const phone = await join(t, {
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
      label: "Phone",
    });

    const { itemId } = await createNote(t, laptop.token, "shared note");

    const board = await t.query(api.board.items, { token: phone.token });

    expect(board.items).toHaveLength(1);
    expect(board.items[0]).toMatchObject({
      id: itemId,
      kind: "text",
      text: "shared note",
      deviceId: DEVICE_ID,
      ready: true,
    });
  });
});

describe("items.remove", () => {
  async function remove(t: TestConvex, token: string, itemId: Id<"items">) {
    return t.mutation(api.items.remove, {
      token,
      deviceId: DEVICE_ID,
      itemId,
    });
  }

  it("lets another device in the space delete a note", async () => {
    const t = newSpace();
    const laptop = await join(t);
    const phone = await join(t, {
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
      label: "Phone",
    });

    const { itemId } = await createNote(t, laptop.token, "delete me");

    await expect(remove(t, phone.token, itemId)).resolves.toBeNull();
    expect(await items(t)).toHaveLength(0);

    const board = await t.query(api.board.items, { token: laptop.token });

    expect(board.items).toEqual([]);
  });

  it("refuses a token from another space", async () => {
    const t = newSpace();
    const laptop = await join(t);
    await join(t, {
      network: "phone",
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
      label: "Phone",
    });

    const { itemId } = await createNote(t, laptop.token, "mine");
    const outsider = tokenFor("phone");

    await expect(remove(t, outsider, itemId)).rejects.toMatchObject({
      data: { code: "GONE" },
    });
    expect(await items(t)).toHaveLength(1);
  });

  it("reports an already deleted item as gone", async () => {
    const t = newSpace();
    const { token } = await join(t);
    const { itemId } = await createNote(t, token, "once");

    await remove(t, token, itemId);

    await expect(remove(t, token, itemId)).rejects.toMatchObject({
      data: { code: "GONE" },
    });
  });

  it("rejects an expired token", async () => {
    const t = newSpace();
    const { token } = await join(t);
    const { itemId } = await createNote(t, token, "keep me");

    await expect(
      remove(t, tokenFor("laptop", -1), itemId),
    ).rejects.toMatchObject({ data: { code: "TOKEN_EXPIRED" } });
    expect(await items(t)).toHaveLength(1);
  });

  it("frees a note slot immediately", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    for (let index = 0; index < MAX_TEXT_NOTES; index += 1) {
      await createNote(t, token, `note ${index}`);
    }

    const board = await t.query(api.board.items, { token });
    const oldest = board.items[0]!.id as Id<"items">;

    await remove(t, token, oldest);

    // Let the one-minute quota roll over: the freed slot is what is under test.
    await clearNoteQuota(t, spaceId);

    await expect(createNote(t, token, "there was room")).resolves.toBeTruthy();
    expect(await items(t)).toHaveLength(MAX_TEXT_NOTES);
  });
});

describe("rate limits", () => {
  /**
   * Seed the counter instead of making twenty notes: the note cap is also
   * twenty, so a loop would fail with TOO_MANY_NOTES before the quota did.
   */
  async function spendWindow(
    t: TestConvex,
    key: string,
    policy: { limit: number },
  ) {
    await t.run(async (ctx) => {
      await ctx.db.insert("rateLimits", {
        key,
        windowStart: Date.now(),
        count: policy.limit,
      });
    });
  }

  it("refuses a note once the device has spent its window", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    await spendWindow(
      t,
      `text.create:${spaceId}:${DEVICE_ID}`,
      RATE_LIMITS.textCreate,
    );

    await expect(createNote(t, token, "one too many")).rejects.toMatchObject({
      data: { code: "RATE_LIMITED" },
    });
    expect(await items(t)).toHaveLength(0);
  });

  it("refuses a delete once the device has spent its window", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);
    const { itemId } = await createNote(t, token, "keep me");

    await spendWindow(
      t,
      `items.remove:${spaceId}:${DEVICE_ID}`,
      RATE_LIMITS.itemsRemove,
    );

    await expect(
      t.mutation(api.items.remove, { token, deviceId: DEVICE_ID, itemId }),
    ).rejects.toMatchObject({ data: { code: "RATE_LIMITED" } });
    expect(await items(t)).toHaveLength(1);
  });
});

describe("cleanup.sweep", () => {
  it("deletes expired notes and keeps active ones", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);
    const now = Date.now();

    // Create the active note first: `text.create` opportunistically sweeps
    // expired notes itself, which would otherwise remove the fixture.
    const active = await createNote(t, token, "still here");

    const expired = await t.run(async (ctx) =>
      ctx.db.insert("items", {
        spaceId,
        kind: "text",
        storage: "text",
        textBody: "expired",
        sizeBytes: 7,
        b2State: "none",
        deviceId: DEVICE_ID,
        ready: true,
        createdAt: now - TEXT_TTL_MS - 1,
        expiresAt: now - 1,
      }),
    );

    const result = await t.mutation(internal.cleanup.sweep, {});

    expect(result.removed).toBe(1);
    expect((await items(t)).map((item) => item._id)).toEqual([active.itemId]);
    expect(await t.run(async (ctx) => ctx.db.get(expired))).toBeNull();
  });

  it("removes an expired item that owns a cloud object", async () => {
    const t = newSpace();
    const { spaceId } = await join(t);
    const now = Date.now();

    const withObject = await t.run(async (ctx) =>
      ctx.db.insert("items", {
        spaceId,
        kind: "file",
        storage: "cloud",
        fileName: "older.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 1_024,
        b2Key: "items/abc/older.bin",
        b2State: "ready",
        slot: 1,
        deviceId: DEVICE_ID,
        ready: true,
        createdAt: now - TEXT_TTL_MS - 1,
        expiresAt: now - 1,
      }),
    );

    // The row goes now; its object is deleted by the scheduled action that the
    // storage suite asserts against a fake bucket.
    expect((await t.mutation(internal.cleanup.sweep, {})).removed).toBe(1);
    expect(await t.run(async (ctx) => ctx.db.get(withObject))).toBeNull();
  });

  it("is idempotent", async () => {
    const t = newSpace();
    await join(t);

    await t.mutation(internal.cleanup.sweep, {});

    await expect(t.mutation(internal.cleanup.sweep, {})).resolves.toEqual({
      removed: 0,
      abandoned: 0,
      stalePresence: 0,
      idleSpaces: 0,
      staleRateLimits: 0,
      ledgerReconciled: false,
    });
  });
});
