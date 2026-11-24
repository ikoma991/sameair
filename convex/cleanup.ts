import { v } from "convex/values";

import { internalMutation } from "./_generated/server";

/**
 * Periodic cleanup.
 *
 * Phase 2 only needs expired notes gone: the UI hides them the moment their
 * countdown ends, but the rows (and their text) must not outlive the hour by
 * much. The cron is the backstop for a space nobody is looking at.
 *
 * Items that carry a B2 key are skipped here on purpose. Deleting one before
 * its object is removed would leak storage until the lifecycle rule fired, so
 * those wait for the storage-aware sweep in Phase 4. Nothing creates such an
 * item yet.
 */
export const sweep = internalMutation({
  args: {},
  returns: v.object({ removed: v.number() }),
  handler: async (ctx) => {
    const now = Date.now();

    const expired = await ctx.db
      .query("items")
      .withIndex("by_expires", (q) => q.lte("expiresAt", now))
      .collect();

    let removed = 0;

    for (const item of expired) {
      if (item.expiresAt === undefined || item.expiresAt > now) {
        continue;
      }

      if (item.b2Key !== undefined) {
        continue;
      }

      await ctx.db.delete(item._id);
      removed += 1;
    }

    return { removed };
  },
});
