import { v } from "convex/values";

import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { action, mutation } from "./_generated/server";
import { fail } from "./lib/errors";
import { requireSpace } from "./lib/space";

/**
 * Upload lifecycle, as the browser sees it.
 *
 * `start` is an action because the cloud branch has to sign a presigned URL,
 * which is network I/O; a mutation cannot do that. The actual reservation is a
 * mutation (`internal.uploadsDb.reserve`) so limits, slot counting, and the
 * global ledger stay in one serializable transaction.
 *
 * Phase 3 ships the direct (P2P) branch: no storage call is made at all, and
 * the item is served by the sender's tab. The cloud branch and the presigned
 * PUT land with the storage module next.
 */

export type UploadStartResult = {
  itemId: Id<"items">;
  mode: "p2p" | "cloud";
  slot: number;
};

export const start = action({
  args: {
    token: v.string(),
    deviceId: v.string(),
    peerId: v.optional(v.string()),
    fileName: v.string(),
    mimeType: v.string(),
    size: v.number(),
    keepInCloud: v.boolean(),
  },
  returns: v.object({
    itemId: v.id("items"),
    mode: v.union(v.literal("p2p"), v.literal("cloud")),
    slot: v.number(),
  }),
  handler: async (ctx, args): Promise<UploadStartResult> => {
    if (args.keepInCloud) {
      // Fail before reserving a slot: an item that can never receive bytes
      // would hold a slot and the global cloud ledger for ten minutes.
      fail(
        "VALIDATION",
        'Cloud copies aren\'t available yet. Uncheck "Keep for 1 hour" to share directly.',
      );
    }

    return await ctx.runMutation(internal.uploadsDb.reserve, args);
  },
});

/**
 * Announce that the sender is ready to serve the file.
 *
 * For a direct item this means the tab has registered its transfer listener;
 * for a cloud item it means the P2P fast path is live while the upload
 * continues. Until this runs, other devices see the row with Download disabled.
 *
 * Idempotent, and safe to call after the item was deleted (it returns `GONE`
 * rather than resurrecting a slot).
 */
export const ready = mutation({
  args: {
    token: v.string(),
    itemId: v.id("items"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { space } = await requireSpace(ctx, args.token);

    const item = await ctx.db.get(args.itemId);

    if (!item || item.spaceId !== space._id) {
      fail("GONE");
    }

    if (item.kind !== "file") {
      fail("VALIDATION", "Only files can be prepared for transfer.");
    }

    if (!item.ready) {
      await ctx.db.patch(item._id, { ready: true });
    }

    return null;
  },
});
