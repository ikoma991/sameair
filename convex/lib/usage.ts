import type { MutationCtx, QueryCtx } from "../_generated/server";

// Relative path on purpose: the Convex bundler does not resolve the `@/` alias.
import { GLOBAL_CLOUD_CAP_BYTES } from "../../src/lib/shared/limits";

import { fail } from "./errors";

/**
 * The global cloud-storage ledger.
 *
 * The per-space cap is computed from that space's five items at most, so it
 * needs no counter. The global cap cannot be: counting every cloud item across
 * every network on each upload would scan a table that grows with usage. A
 * single `usage` document is therefore read and written in the same
 * transaction as the reservation, so concurrent uploads in different spaces
 * cannot collectively overshoot the cap.
 *
 * Pending reservations count against the cap. Otherwise a burst of uploads
 * could reserve ten times the free tier before the first byte landed.
 */

const GLOBAL_LEDGER_KEY = "global";

export type CloudLedger = { cloudBytes: number; cloudCount: number };

const EMPTY_LEDGER: CloudLedger = { cloudBytes: 0, cloudCount: 0 };

async function readLedger(ctx: QueryCtx | MutationCtx): Promise<CloudLedger> {
  const doc = await ctx.db
    .query("usage")
    .withIndex("by_key", (q) => q.eq("key", GLOBAL_LEDGER_KEY))
    .unique();

  if (!doc) {
    return EMPTY_LEDGER;
  }

  return { cloudBytes: doc.cloudBytes, cloudCount: doc.cloudCount };
}

/**
 * Claim `bytes` of the global cloud cap, or fail with `STORAGE_CAP`.
 *
 * Reads the ledger and writes the new total in one transaction: Convex
 * serializes conflicting mutations and retries them, so two uploads that both
 * see "1 GB free" cannot both claim it.
 */
export async function reserveCloudBytes(
  ctx: MutationCtx,
  bytes: number,
): Promise<CloudLedger> {
  const ledger = await readLedger(ctx);
  const nextBytes = ledger.cloudBytes + bytes;

  if (nextBytes > GLOBAL_CLOUD_CAP_BYTES) {
    fail(
      "STORAGE_CAP",
      "Cloud storage is full right now. Sharing without a cloud copy still works.",
    );
  }

  await writeLedger(ctx, {
    cloudBytes: nextBytes,
    cloudCount: ledger.cloudCount + 1,
  });

  return { cloudBytes: nextBytes, cloudCount: ledger.cloudCount + 1 };
}

/**
 * Give `bytes` back when a cloud item leaves, whatever the reason: deletion,
 * expiry, a failed upload, or the cleanup cron.
 *
 * Clamped at zero rather than trusted, because the cron reconciles the ledger
 * against the items table and a double release must not make the total
 * negative.
 */
export async function releaseCloudBytes(
  ctx: MutationCtx,
  bytes: number,
): Promise<void> {
  const ledger = await readLedger(ctx);

  if (ledger.cloudBytes === 0 && ledger.cloudCount === 0) {
    return;
  }

  await writeLedger(ctx, {
    cloudBytes: Math.max(0, ledger.cloudBytes - bytes),
    cloudCount: Math.max(0, ledger.cloudCount - 1),
  });
}

/** Read-only view for the sweep's reconciliation. */
export async function currentCloudLedger(
  ctx: QueryCtx | MutationCtx,
): Promise<CloudLedger> {
  return await readLedger(ctx);
}

/**
 * Overwrite the ledger with a value derived from the items table.
 *
 * Only the cleanup cron calls this, after it has scanned the rows that actually
 * hold bytes. Writing the sum rather than a delta means a drifted ledger is
 * repaired in one step instead of being slowly nudged back by releases.
 */
export async function reconcileCloudLedger(
  ctx: MutationCtx,
  ledger: CloudLedger,
): Promise<void> {
  await writeLedger(ctx, {
    cloudBytes: Math.max(0, ledger.cloudBytes),
    cloudCount: Math.max(0, ledger.cloudCount),
  });
}

async function writeLedger(
  ctx: MutationCtx,
  ledger: CloudLedger,
): Promise<void> {
  const doc = await ctx.db
    .query("usage")
    .withIndex("by_key", (q) => q.eq("key", GLOBAL_LEDGER_KEY))
    .unique();

  if (doc) {
    await ctx.db.patch(doc._id, ledger);
  } else {
    await ctx.db.insert("usage", { key: GLOBAL_LEDGER_KEY, ...ledger });
  }
}

/** True when an item currently holds a cloud reservation. */
export function holdsCloudReservation(item: {
  storage: string;
  b2State: string;
}): boolean {
  return (
    item.storage === "cloud" &&
    (item.b2State === "pending" || item.b2State === "ready")
  );
}
