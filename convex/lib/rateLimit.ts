import type { MutationCtx } from "../_generated/server";

import { fail } from "./errors";

/**
 * Fixed-window rate limiting, per device and per action.
 *
 * One row per key holds `windowStart` and `count`. A window expires as a whole,
 * which is cruder than a sliding window but costs a single document and cannot
 * be gamed by straddling a boundary more than the window itself allows.
 *
 * The check runs inside the mutation that does the work, so a rejected call
 * rolls back the counter along with everything else. That is deliberate: an
 * upload refused for being 120 MB should not consume the caller's quota, and a
 * caller cannot burn someone else's by triggering failures.
 *
 * This is anti-abuse, not authorization. `deviceId` is client-supplied and can
 * be rotated; the token is what limits a caller to one network.
 */
export type RateLimitPolicy = { limit: number; windowMs: number };

/**
 * Count one call against `key`, or answer `false` when the window is full.
 *
 * Callers that can degrade silently (the liveness heartbeat) use this directly;
 * everything else wants `consumeRateLimit`, which turns a full window into a
 * `RATE_LIMITED` error.
 */
export async function allowRateLimit(
  ctx: MutationCtx,
  key: string,
  policy: RateLimitPolicy,
): Promise<boolean> {
  const now = Date.now();

  const row = await ctx.db
    .query("rateLimits")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();

  if (!row || now - row.windowStart >= policy.windowMs) {
    if (row) {
      await ctx.db.patch(row._id, { windowStart: now, count: 1 });
    } else {
      await ctx.db.insert("rateLimits", {
        key,
        windowStart: now,
        count: 1,
      });
    }

    return true;
  }

  if (row.count >= policy.limit) {
    return false;
  }

  await ctx.db.patch(row._id, { count: row.count + 1 });

  return true;
}

export async function consumeRateLimit(
  ctx: MutationCtx,
  key: string,
  policy: RateLimitPolicy,
): Promise<void> {
  if (!(await allowRateLimit(ctx, key, policy))) {
    fail("RATE_LIMITED");
  }
}
