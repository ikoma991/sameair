import { convexTest } from "convex-test";
import { describe, expect, it, beforeEach } from "vitest";

import { api } from "../../convex/_generated/api";
import { getConvexEnv, resetConvexEnv } from "../../convex/lib/env";
import { requireSpace } from "../../convex/lib/space";
import schema from "../../convex/schema";
import { RATE_LIMITS } from "../../src/lib/shared/limits";
import { createSessionToken } from "../../src/lib/shared/token";

/**
 * Backend tests run against `convex-test`'s in-memory Convex mock, with the
 * real schema, validators, and function modules. They exercise the same code
 * that `npx convex deploy` pushes, so a schema/index mistake fails here first.
 *
 * The task modules are passed explicitly because our tests live outside the
 * `convex/` directory; `convex-test` needs the glob to find `_generated`.
 */
const modules = import.meta.glob("../../convex/**/*.ts");

const SECRET = "s".repeat(32);
const DEVICE_ID = "3f2f0f3e-9c1a-4c3e-8f77-2a1b3c4d5e6f";
const OTHER_DEVICE_ID = "8b1c2d3e-4f50-4a6b-9c8d-7e6f5a4b3c2d";
const TAB_ID = "9f8e7d6c-5b4a-4321-8765-0fedcba98765";
const OTHER_TAB_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const LABEL = "Chrome on macOS";
const SPACE_NAME = "Quiet Maple";

/** A stable, spec-shaped space key per simulated network. */
function spaceKey(network: string): string {
  return `key-for-${network}`.padEnd(43, "0");
}

function tokenFor(
  network: string,
  options: { name?: string; ttlMs?: number } = {},
): string {
  return createSessionToken(
    {
      spaceKey: spaceKey(network),
      spaceName: options.name ?? SPACE_NAME,
      ttlMs: options.ttlMs,
    },
    SECRET,
  ).token;
}

type TestConvex = ReturnType<typeof newSpace>;

const newSpace = () => convexTest(schema, modules);

function join(
  t: TestConvex,
  overrides: Partial<{
    token: string;
    deviceId: string;
    tabId: string;
    label: string;
  }> = {},
) {
  return t.mutation(api.session.join, {
    token: tokenFor("laptop"),
    deviceId: DEVICE_ID,
    tabId: TAB_ID,
    label: LABEL,
    ...overrides,
  });
}

async function tables(t: TestConvex) {
  return t.run(async (ctx) => ({
    spaces: await ctx.db.query("spaces").collect(),
    activity: await ctx.db.query("spaceActivity").collect(),
    devices: await ctx.db.query("devices").collect(),
    presence: await ctx.db.query("presence").collect(),
  }));
}

async function expectCode(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toMatchObject({ data: { code } });
}

beforeEach(() => {
  process.env.SESSION_SECRET = SECRET;
  // The Convex env module memoizes on first read; tests share a worker.
  resetConvexEnv();
});

describe("convex env", () => {
  it("reads SESSION_SECRET from the deployment environment", () => {
    expect(getConvexEnv().SESSION_SECRET).toBe(SECRET);
  });

  it("fails loudly when SESSION_SECRET is missing", () => {
    delete process.env.SESSION_SECRET;
    resetConvexEnv();

    expect(() => getConvexEnv()).toThrow(/SESSION_SECRET is not set/);
  });
});

describe("session.join", () => {
  it("creates the space on first contact", async () => {
    const t = newSpace();
    const result = await join(t);

    expect(result.name).toBe(SPACE_NAME);

    const { spaces, activity, devices, presence } = await tables(t);

    expect(spaces).toHaveLength(1);
    expect(spaces[0]).toMatchObject({
      hash: spaceKey("laptop"),
      name: SPACE_NAME,
    });
    expect(activity).toHaveLength(1);
    expect(activity[0]!.spaceId).toBe(result.spaceId);
    expect(activity[0]!.lastActiveAt).toBeGreaterThan(0);
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({
      deviceId: DEVICE_ID,
      label: LABEL,
      online: true,
      spaceId: result.spaceId,
    });
    expect(presence).toHaveLength(1);
    expect(presence[0]).toMatchObject({
      spaceId: result.spaceId,
      tabId: TAB_ID,
      deviceId: DEVICE_ID,
    });
  });

  it("is idempotent for a reloaded tab", async () => {
    const t = newSpace();
    const first = await join(t);
    const second = await join(t);

    expect(second.spaceId).toBe(first.spaceId);

    const { spaces, activity, devices, presence } = await tables(t);

    expect(spaces).toHaveLength(1);
    expect(activity).toHaveLength(1);
    expect(devices).toHaveLength(1);
    expect(presence).toHaveLength(1);
  });

  it("keeps a second tab of the same device as its own presence row", async () => {
    const t = newSpace();
    await join(t);
    await join(t, { tabId: OTHER_TAB_ID });

    const { devices, presence } = await tables(t);

    expect(devices).toHaveLength(1);
    expect(devices[0]!.online).toBe(true);
    expect(presence.map((row) => row.tabId).sort()).toEqual(
      [TAB_ID, OTHER_TAB_ID].sort(),
    );
  });

  it("returns the stored name and never renames a space", async () => {
    const t = newSpace();
    await join(t);

    const result = await join(t, {
      token: tokenFor("laptop", { name: "Different Name" }),
    });

    expect(result.name).toBe(SPACE_NAME);
    expect((await tables(t)).spaces).toHaveLength(1);
  });

  it("separates different networks and joins the same network together", async () => {
    const t = newSpace();

    const laptop = await join(t);
    const phone = await join(t, {
      token: tokenFor("phone"),
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
      label: "Safari on iPhone",
    });
    const laptopSecondDevice = await join(t, {
      deviceId: OTHER_DEVICE_ID,
      tabId: OTHER_TAB_ID,
      label: "Second laptop",
    });

    expect(phone.spaceId).not.toBe(laptop.spaceId);
    expect(laptopSecondDevice.spaceId).toBe(laptop.spaceId);
    expect((await tables(t)).spaces).toHaveLength(2);
  });

  it("bumps activity on every join without touching the space document", async () => {
    const t = newSpace();
    const { spaceId } = await join(t);

    const before = await t.run(async (ctx) => ({
      space: await ctx.db.get(spaceId),
      activity: await ctx.db
        .query("spaceActivity")
        .withIndex("by_space", (q) => q.eq("spaceId", spaceId))
        .unique(),
    }));

    await join(t, { tabId: OTHER_TAB_ID });

    const after = await t.run(async (ctx) => ({
      space: await ctx.db.get(spaceId),
      activity: await ctx.db
        .query("spaceActivity")
        .withIndex("by_space", (q) => q.eq("spaceId", spaceId))
        .unique(),
    }));

    expect(after.space).toEqual(before.space);
    expect(after.activity!.lastActiveAt).toBeGreaterThanOrEqual(
      before.activity!.lastActiveAt,
    );
  });

  it("flips a device back online after it was marked offline", async () => {
    const t = newSpace();
    await join(t);

    await t.run(async (ctx) => {
      const device = await ctx.db.query("devices").unique();

      await ctx.db.patch(device!._id, { online: false });
    });

    await join(t, { tabId: OTHER_TAB_ID });

    const device = await t.run(async (ctx) => ctx.db.query("devices").unique());

    expect(device!.online).toBe(true);
  });

  it("re-homes a presence row when its tab reports a new device", async () => {
    const t = newSpace();
    await join(t);

    await join(t, { deviceId: OTHER_DEVICE_ID, label: "Other device" });

    const { presence, devices } = await tables(t);

    expect(presence).toHaveLength(1);
    expect(presence[0]!.deviceId).toBe(OTHER_DEVICE_ID);
    expect(devices).toHaveLength(2);
  });

  it("rejects an expired token without creating anything", async () => {
    const t = newSpace();

    await expectCode(
      join(t, { token: tokenFor("laptop", { ttlMs: -1 }) }),
      "TOKEN_EXPIRED",
    );

    expect((await tables(t)).spaces).toHaveLength(0);
  });

  it("rejects a forged token without creating anything", async () => {
    const t = newSpace();

    // Flip the first signature character: every bit of it maps to the first
    // byte, unlike the last one, whose low bits are base64 padding.
    const parts = tokenFor("laptop").split(".");
    const signature = parts[2]!;
    parts[2] = `${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;

    await expectCode(join(t, { token: parts.join(".") }), "UNAUTHORIZED");

    expect((await tables(t)).spaces).toHaveLength(0);
  });

  it.each([
    ["a non-UUID deviceId", { deviceId: "laptop" }],
    ["an empty tabId", { tabId: "" }],
    ["a tabId with spaces", { tabId: "tab one" }],
    ["a tabId over 64 characters", { tabId: "t".repeat(65) }],
    ["an empty label", { label: "   " }],
    ["a label over 64 characters", { label: "x".repeat(65) }],
    ["a label with a control character", { label: "Chrome\u0000\n" }],
  ])("rejects %s", async (_name, overrides) => {
    const t = newSpace();

    await expectCode(join(t, overrides), "VALIDATION");

    expect((await tables(t)).spaces).toHaveLength(0);
  });
});

describe("session.join rate limit", () => {
  it("refuses more joins than one device may make in a minute", async () => {
    const t = newSpace();

    for (
      let attempt = 0;
      attempt < RATE_LIMITS.sessionJoin.limit;
      attempt += 1
    ) {
      await join(t);
    }

    // The space exists already; the eleventh call is refused before any write.
    await expectCode(join(t), "RATE_LIMITED");
    expect((await tables(t)).spaces).toHaveLength(1);
  });
});

describe("requireSpace", () => {
  it("resolves the space named by a valid token", async () => {
    const t = newSpace();
    const joined = await join(t);

    const context = await t.run((ctx) => requireSpace(ctx, tokenFor("laptop")));

    expect(context.space._id).toBe(joined.spaceId);
    expect(context.payload.h).toBe(spaceKey("laptop"));
  });

  it("rejects a token for a space that was never created", async () => {
    const t = newSpace();

    await expectCode(
      t.run((ctx) => requireSpace(ctx, tokenFor("phone"))),
      "UNAUTHORIZED",
    );
  });

  it("rejects an expired token with TOKEN_EXPIRED", async () => {
    const t = newSpace();
    await join(t);

    await expectCode(
      t.run((ctx) => requireSpace(ctx, tokenFor("laptop", { ttlMs: -1 }))),
      "TOKEN_EXPIRED",
    );
  });
});
