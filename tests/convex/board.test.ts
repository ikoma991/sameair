import { convexTest } from "convex-test";
import { beforeEach, describe, expect, it } from "vitest";

import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { resetConvexEnv } from "../../convex/lib/env";
import schema from "../../convex/schema";
import { createSessionToken } from "../../src/lib/shared/token";
import { forgeSignature } from "../fixtures/forged-token";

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

/** Join one tab and return the token and space id used by the board queries. */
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

async function addFile(
  t: TestConvex,
  spaceId: Id<"spaces">,
  overrides: {
    createdAt?: number;
    ready?: boolean;
    storage?: "p2p" | "cloud";
    b2State?: "none" | "pending" | "ready" | "failed";
    b2Key?: string;
    peerId?: string;
    slot?: number;
    deviceId?: string;
  } = {},
) {
  return t.run(async (ctx) =>
    ctx.db.insert("items", {
      spaceId,
      kind: "file",
      storage: overrides.storage ?? "p2p",
      fileName: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 12 * 1024 * 1024,
      b2State: overrides.b2State ?? "none",
      ...(overrides.b2Key === undefined ? {} : { b2Key: overrides.b2Key }),
      peerId: overrides.peerId ?? "peer-laptop",
      slot: overrides.slot ?? 1,
      deviceId: overrides.deviceId ?? DEVICE_ID,
      ready: overrides.ready ?? true,
      createdAt: overrides.createdAt ?? 1_000,
    }),
  );
}

async function addText(
  t: TestConvex,
  spaceId: Id<"spaces">,
  overrides: {
    createdAt?: number;
    text?: string;
    expiresAt?: number;
  } = {},
) {
  const text = overrides.text ?? "hello from the laptop";

  return t.run(async (ctx) =>
    ctx.db.insert("items", {
      spaceId,
      kind: "text",
      storage: "text",
      textBody: text,
      sizeBytes: new TextEncoder().encode(text).byteLength,
      b2State: "none",
      deviceId: DEVICE_ID,
      ready: true,
      createdAt: overrides.createdAt ?? 1_000,
      ...(overrides.expiresAt === undefined
        ? {}
        : { expiresAt: overrides.expiresAt }),
    }),
  );
}

beforeEach(() => {
  process.env.SESSION_SECRET = SECRET;
  resetConvexEnv();
});

describe("board.items", () => {
  it("returns the space name and this space's items oldest-first", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);
    const newer = await addText(t, spaceId, {
      createdAt: 3_000,
      text: "newer",
    });
    const older = await addFile(t, spaceId, { createdAt: 1_000 });

    const board = await t.query(api.board.items, { token });

    expect(board.space).toEqual({ name: SPACE_NAME });
    expect(board.items.map((item) => item.id)).toEqual([older, newer]);
  });

  it("includes pending file rows so slots and uploads are visible", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);
    await addFile(t, spaceId, {
      ready: false,
      storage: "cloud",
      b2State: "pending",
    });

    const [item] = (await t.query(api.board.items, { token })).items;

    expect(item).toMatchObject({
      kind: "file",
      storage: "cloud",
      ready: false,
      b2State: "pending",
      slot: 1,
      deviceId: DEVICE_ID,
    });
  });

  it("exposes text and file metadata without leaking storage keys", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);
    const B2_KEY = "items/abc123/secret-report.pdf";
    await addText(t, spaceId, { text: "a note" });
    await addFile(t, spaceId, {
      storage: "cloud",
      b2State: "ready",
      b2Key: B2_KEY,
    });

    const result = await t.query(api.board.items, { token });

    expect(result.items[0]).toMatchObject({
      kind: "text",
      storage: "text",
      text: "a note",
      sizeBytes: 6,
    });
    expect(result.items[1]).toMatchObject({
      kind: "file",
      storage: "cloud",
      fileName: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 12 * 1024 * 1024,
      b2State: "ready",
    });

    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain(B2_KEY);
    expect(serialized).not.toContain(spaceId);
    expect(serialized).not.toContain(spaceKey("laptop"));
    expect(result.items.some((item) => "b2Key" in item)).toBe(false);
  });

  it("keeps expired rows for the client to hide", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);
    const expired = await addText(t, spaceId, {
      expiresAt: Date.now() - 60_000,
    });

    const ids = (await t.query(api.board.items, { token })).items.map(
      (item) => item.id,
    );

    expect(ids).toEqual([expired]);
  });

  it("never returns another space's items", async () => {
    const t = newSpace();
    const laptop = await join(t);
    const phone = await join(t, {
      network: "phone",
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
      label: "Phone",
    });
    await addText(t, laptop.spaceId, { text: "laptop note" });
    await addText(t, phone.spaceId, { text: "phone note" });

    const laptopBoard = await t.query(api.board.items, {
      token: laptop.token,
    });
    const phoneBoard = await t.query(api.board.items, { token: phone.token });

    expect(laptopBoard.items.map((item) => item.text)).toEqual(["laptop note"]);
    expect(phoneBoard.items.map((item) => item.text)).toEqual(["phone note"]);
  });

  it("rejects a token for a space that was never created", async () => {
    const t = newSpace();

    await expect(
      t.query(api.board.items, { token: tokenFor("phone") }),
    ).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
  });

  it("reports an expired token as TOKEN_EXPIRED", async () => {
    const t = newSpace();
    await join(t);

    await expect(
      t.query(api.board.items, { token: tokenFor("laptop", -1) }),
    ).rejects.toMatchObject({ data: { code: "TOKEN_EXPIRED" } });
  });
});

describe("board.devices", () => {
  it("lists online devices first, including offline ones", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);
    await join(t, {
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
      label: "Phone",
    });

    await t.run(async (ctx) => {
      const phone = await ctx.db
        .query("devices")
        .withIndex("by_space_device", (q) =>
          q.eq("spaceId", spaceId).eq("deviceId", OTHER_DEVICE_ID),
        )
        .unique();

      await ctx.db.patch(phone!._id, { online: false });
    });

    const board = await t.query(api.board.devices, { token });

    expect(board.devices).toEqual([
      { deviceId: DEVICE_ID, label: "Laptop", online: true },
      { deviceId: OTHER_DEVICE_ID, label: "Phone", online: false },
    ]);
  });

  it("lists only peers that are listening right now", async () => {
    const t = newSpace();
    const { token, spaceId } = await join(t);

    await t.run(async (ctx) => {
      await ctx.db.insert("peers", {
        peerId: "peer-a",
        spaceId,
        deviceId: DEVICE_ID,
        tabId: TAB_ID,
        online: true,
        createdAt: 1_000,
      });
      await ctx.db.insert("peers", {
        peerId: "peer-b",
        spaceId,
        deviceId: OTHER_DEVICE_ID,
        tabId: OTHER_TAB_ID,
        online: false,
        createdAt: 2_000,
      });
    });

    const board = await t.query(api.board.devices, { token });

    // A peer id is minted per page load, so retired ids are dropped rather
    // than accumulated: absent and offline mean the same thing to the client.
    expect(board.peers).toEqual([
      { peerId: "peer-a", deviceId: DEVICE_ID, online: true },
    ]);
  });

  it("never returns devices or peers from another space", async () => {
    const t = newSpace();
    const laptop = await join(t);
    const phone = await join(t, {
      network: "phone",
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
      label: "Phone",
    });

    await t.run(async (ctx) => {
      await ctx.db.insert("peers", {
        peerId: "peer-phone",
        spaceId: phone.spaceId,
        deviceId: OTHER_DEVICE_ID,
        tabId: OTHER_TAB_ID,
        online: true,
        createdAt: 1_000,
      });
    });

    const board = await t.query(api.board.devices, { token: laptop.token });
    const serialized = JSON.stringify(board);

    expect(board.devices.map((device) => device.deviceId)).toEqual([DEVICE_ID]);
    expect(board.peers).toEqual([]);
    expect(serialized).not.toContain("peer-phone");
    expect(serialized).not.toContain(OTHER_DEVICE_ID);
  });

  it("rejects a forged token", async () => {
    const t = newSpace();
    await join(t);

    await expect(
      t.query(api.board.devices, {
        token: forgeSignature(tokenFor("laptop")),
      }),
    ).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
  });
});
