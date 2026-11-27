import { convexTest } from "convex-test";
import { beforeEach, describe, expect, it } from "vitest";

import { api, internal } from "../../convex/_generated/api";
import { resetConvexEnv } from "../../convex/lib/env";
import schema from "../../convex/schema";
import { RATE_LIMITS } from "../../src/lib/shared/limits";
import { createSessionToken } from "../../src/lib/shared/token";

/**
 * Actions cannot touch the database, so their rate limit is consumed by a
 * small internal mutation before any bucket work starts. These tests pin both
 * halves: the counter itself, and the fact that a full window stops the action
 * before it can sign or HEAD anything.
 */
const modules = import.meta.glob("../../convex/**/*.ts");

const SECRET = "s".repeat(32);
const DEVICE_ID = "3f2f0f3e-9c1a-4c3e-8f77-2a1b3c4d5e6f";
const TAB_ID = "tab-laptop";
const LABEL = "Laptop";

type TestConvex = ReturnType<typeof newSpace>;

const newSpace = () => convexTest(schema, modules);

function spaceKey(network: string): string {
  return `key-for-${network}`.padEnd(43, "0");
}

function tokenFor(network = "laptop"): string {
  return createSessionToken(
    { spaceKey: spaceKey(network), spaceName: "Quiet Maple" },
    SECRET,
  ).token;
}

async function counter(t: TestConvex, key: string) {
  return t.run((ctx) =>
    ctx.db
      .query("rateLimits")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique(),
  );
}

/** A space with one note, enough to give the actions a valid item id. */
async function setUp(t: TestConvex) {
  const token = tokenFor();
  const { spaceId } = await t.mutation(api.session.join, {
    token,
    deviceId: DEVICE_ID,
    tabId: TAB_ID,
    label: LABEL,
  });

  const itemId = await t.run((ctx) =>
    ctx.db.insert("items", {
      spaceId,
      kind: "text",
      storage: "text",
      textBody: "a note",
      sizeBytes: 6,
      b2State: "none",
      deviceId: DEVICE_ID,
      ready: true,
      createdAt: 1,
      expiresAt: Date.now() + 60_000,
    }),
  );

  return { token, spaceId, itemId };
}

beforeEach(() => {
  process.env.SESSION_SECRET = SECRET;
  resetConvexEnv();
});

describe("internal.rateLimits.consume", () => {
  it("counts each action separately, per space", async () => {
    const t = newSpace();
    const token = tokenFor();

    await t.mutation(internal.rateLimits.consume, {
      token,
      name: "downloadInfo",
    });
    await t.mutation(internal.rateLimits.consume, {
      token,
      name: "downloadInfo",
    });
    await t.mutation(internal.rateLimits.consume, {
      token,
      name: "uploadsComplete",
    });

    expect(
      (await counter(t, `downloadInfo:${spaceKey("laptop")}`))?.count,
    ).toBe(2);
    expect(
      (await counter(t, `uploadsComplete:${spaceKey("laptop")}`))?.count,
    ).toBe(1);
  });

  it("refuses an expired token before writing a counter", async () => {
    const t = newSpace();

    await expect(
      t.mutation(internal.rateLimits.consume, {
        token: createSessionToken(
          { spaceKey: spaceKey("laptop"), spaceName: "Quiet Maple", ttlMs: -1 },
          SECRET,
        ).token,
        name: "downloadInfo",
      }),
    ).rejects.toMatchObject({ data: { code: "TOKEN_EXPIRED" } });
  });
});

describe("action rate limits", () => {
  it("stops downloads once the space window is spent", async () => {
    const t = newSpace();
    const { token, itemId } = await setUp(t);

    await t.run(async (ctx) => {
      await ctx.db.insert("rateLimits", {
        key: `downloadInfo:${spaceKey("laptop")}`,
        windowStart: Date.now(),
        count: RATE_LIMITS.downloadInfo.limit,
      });
    });

    await expect(
      t.action(api.files.downloadInfo, { token, itemId }),
    ).rejects.toMatchObject({ data: { code: "RATE_LIMITED" } });
  });

  it("stops upload verification once the space window is spent", async () => {
    const t = newSpace();
    const { token, itemId } = await setUp(t);

    await t.run(async (ctx) => {
      await ctx.db.insert("rateLimits", {
        key: `uploadsComplete:${spaceKey("laptop")}`,
        windowStart: Date.now(),
        count: RATE_LIMITS.uploadsComplete.limit,
      });
    });

    await expect(
      t.action(api.uploads.complete, { token, itemId }),
    ).rejects.toMatchObject({ data: { code: "RATE_LIMITED" } });
  });
});
