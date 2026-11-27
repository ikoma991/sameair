import { convexTest } from "convex-test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { resetConvexEnv } from "../../convex/lib/env";
import schema from "../../convex/schema";
import {
  CLOUD_TTL_MS,
  STALE_SPACE_MS,
  SWEEP_BATCH,
  TEXT_TTL_MS,
} from "../../src/lib/shared/limits";
import { createSessionToken } from "../../src/lib/shared/token";

/**
 * The sweep is deliberately bounded per phase: Convex rolls back an entire
 * transaction when it exceeds its read or write budget, which would silently
 * disable expiry, offline detection, and ledger repair at the moment a flood
 * hits. These tests pin the batching, the continuation, and the fact that the
 * ledger repair is not part of the same transaction.
 */
const modules = import.meta.glob("../../convex/**/*.ts");

const SECRET = "s".repeat(32);
const DEVICE_ID = "3f2f0f3e-9c1a-4c3e-8f77-2a1b3c4d5e6f";
const TAB_ID = "tab-laptop";
const LABEL = "Laptop";
const SPACE_NAME = "Quiet Maple";
const MB = 1024 * 1024;

type TestConvex = ReturnType<typeof newSpace>;

const newSpace = () => convexTest(schema, modules);

function spaceKey(network: string): string {
  return `key-for-${network}`.padEnd(43, "0");
}

function tokenFor(network = "laptop"): string {
  return createSessionToken(
    { spaceKey: spaceKey(network), spaceName: SPACE_NAME },
    SECRET,
  ).token;
}

async function join(t: TestConvex): Promise<Id<"spaces">> {
  const { spaceId } = await t.mutation(api.session.join, {
    token: tokenFor(),
    deviceId: DEVICE_ID,
    tabId: TAB_ID,
    label: LABEL,
  });

  return spaceId;
}

/** Insert `count` already-expired notes, straight into the table. */
async function insertExpiredNotes(
  t: TestConvex,
  spaceId: Id<"spaces">,
  count: number,
) {
  const now = Date.now();

  await t.run(async (ctx) => {
    for (let index = 0; index < count; index += 1) {
      await ctx.db.insert("items", {
        spaceId,
        kind: "text",
        storage: "text",
        textBody: `expired note ${index}`,
        sizeBytes: 1,
        b2State: "none",
        deviceId: DEVICE_ID,
        ready: true,
        createdAt: now - TEXT_TTL_MS - 1,
        expiresAt: now - 1,
      });
    }
  });
}

async function items(t: TestConvex) {
  return t.run((ctx) => ctx.db.query("items").collect());
}

async function ledger(t: TestConvex) {
  return t.run((ctx) => ctx.db.query("usage").unique());
}

beforeEach(() => {
  process.env.SESSION_SECRET = SECRET;
  resetConvexEnv();
});

describe("cleanup.sweep batching", () => {
  it("works through expired rows one bounded batch at a time", async () => {
    const t = newSpace();
    const spaceId = await join(t);
    const overflow = 20;

    await insertExpiredNotes(t, spaceId, SWEEP_BATCH + overflow);

    const first = await t.mutation(internal.cleanup.sweep, {});

    expect(first.removed).toBe(SWEEP_BATCH);
    expect(first.more).toBe(true);
    expect(await items(t)).toHaveLength(overflow);

    // A continuation round is a normal call with the next round number; the
    // cron and the scheduler pass the same shape.
    const second = await t.mutation(internal.cleanup.sweep, { round: 1 });

    expect(second.removed).toBe(overflow);
    expect(second.more).toBe(false);
    expect(await items(t)).toHaveLength(0);
  });

  it("chains the next round from inside the sweep", async () => {
    vi.useFakeTimers();

    try {
      const t = newSpace();
      const spaceId = await join(t);

      await insertExpiredNotes(t, spaceId, SWEEP_BATCH + 5);

      // One call: everything beyond the first batch is drained by the
      // function it scheduled for itself.
      await t.mutation(internal.cleanup.sweep, {});
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      expect(await items(t)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes the activity of a stale space it must keep", async () => {
    const t = newSpace();
    const spaceId = await join(t);
    const now = Date.now();

    await t.run(async (ctx) => {
      const activity = await ctx.db.query("spaceActivity").unique();

      if (!activity) {
        throw new Error("join should have created an activity row");
      }

      await ctx.db.patch(activity._id, {
        lastActiveAt: now - STALE_SPACE_MS - 1,
      });

      // No live tab: the note alone is why the space must survive.
      const tabs = await ctx.db.query("presence").collect();

      for (const tab of tabs) {
        await ctx.db.delete(tab._id);
      }

      await ctx.db.insert("items", {
        spaceId,
        kind: "text",
        storage: "text",
        textBody: "still wanted",
        sizeBytes: 1,
        b2State: "none",
        deviceId: DEVICE_ID,
        ready: true,
        createdAt: now,
        expiresAt: now + TEXT_TTL_MS,
      });
    });

    const result = await t.mutation(internal.cleanup.sweep, {});

    expect(result.idleSpaces).toBe(0);

    const activity = await t.run((ctx) =>
      ctx.db.query("spaceActivity").unique(),
    );

    // Refreshed rather than left at the head of the oldest-first index, where
    // it would be re-inspected every minute and could starve later spaces.
    expect(activity!.lastActiveAt).toBeGreaterThanOrEqual(now);
  });
});

describe("cleanup.reconcile", () => {
  it("is not part of the sweep", async () => {
    const t = newSpace();
    const spaceId = await join(t);
    const now = Date.now();

    await t.run(async (ctx) => {
      await ctx.db.insert("items", {
        spaceId,
        kind: "file",
        storage: "cloud",
        fileName: "kept.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 5 * MB,
        b2Key: "items/kept/kept.bin",
        b2State: "ready",
        slot: 1,
        deviceId: DEVICE_ID,
        ready: true,
        createdAt: now,
        readyAt: now,
        expiresAt: now + CLOUD_TTL_MS,
      });

      // Drifted: the item holds 5 MB but the ledger claims nothing.
      await ctx.db.insert("usage", {
        key: "global",
        cloudBytes: 0,
        cloudCount: 0,
      });
    });

    await t.mutation(internal.cleanup.sweep, {});

    // A slow scan must not be able to roll back the expiry and presence work,
    // so the sweep leaves the ledger exactly as it found it.
    expect(await ledger(t)).toMatchObject({ cloudBytes: 0, cloudCount: 0 });

    const result = await t.mutation(internal.cleanup.reconcile, {});

    expect(result).toMatchObject({ reconciled: true, skipped: false });
    expect(await ledger(t)).toMatchObject({
      cloudBytes: 5 * MB,
      cloudCount: 1,
    });
  });
});
