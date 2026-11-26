import { v } from "convex/values";

// Relative path on purpose: the Convex bundler does not resolve the `@/` alias.
import { isValidDeviceId } from "../src/lib/shared/ids";

import { mutation } from "./_generated/server";
import { fail } from "./lib/errors";
import {
  MAX_TEXT_BYTES,
  MAX_TEXT_NOTES,
  RATE_LIMITS,
  TEXT_TTL_MS,
} from "./lib/limits";
import { consumeRateLimit } from "./lib/rateLimit";
import { requireSpace } from "./lib/space";

/**
 * Text notes.
 *
 * A note is one small document with a one-hour TTL. It is inserted `ready` in
 * a single mutation — there is no upload, no storage slot, and no second state
 * — so other devices see it as soon as the write commits.
 */

/** 50 KiB renders as "50 KB" in copy; keep the number derived, not repeated. */
const MAX_TEXT_KIB = MAX_TEXT_BYTES / 1024;

/**
 * Create a note in the caller's space.
 *
 * The size limit is enforced on **UTF-8 bytes**, not JavaScript string length:
 * 25,000 emoji are 25,000 code units but 100,000 bytes, and the database bill
 * follows the bytes.
 *
 * Expired notes are swept inside this transaction before the count is taken.
 * Without that, twenty abandoned notes would block the space for up to a
 * minute until the cron ran, and the limit would look broken.
 */
export const create = mutation({
  args: {
    token: v.string(),
    deviceId: v.string(),
    text: v.string(),
  },
  returns: v.object({ itemId: v.id("items") }),
  handler: async (ctx, args) => {
    const { space } = await requireSpace(ctx, args.token);

    if (!isValidDeviceId(args.deviceId)) {
      fail("VALIDATION", "deviceId must be a UUID.");
    }

    if (args.text.length === 0) {
      fail("VALIDATION", "Write something before sharing a note.");
    }

    const sizeBytes = new TextEncoder().encode(args.text).byteLength;

    if (sizeBytes > MAX_TEXT_BYTES) {
      fail(
        "TOO_LARGE",
        `Text notes are limited to ${MAX_TEXT_KIB} KB. This one is ${Math.ceil(
          sizeBytes / 1024,
        )} KB.`,
      );
    }

    const now = Date.now();

    // Checked after the byte limit so a rejected oversized note does not spend
    // the caller's quota, which is also how `uploads.start` treats a bad file.
    await consumeRateLimit(
      ctx,
      `text.create:${space._id}:${args.deviceId}`,
      RATE_LIMITS.textCreate,
    );

    const notes = await ctx.db
      .query("items")
      .withIndex("by_space_kind", (q) =>
        q.eq("spaceId", space._id).eq("kind", "text"),
      )
      .collect();

    let active = 0;

    for (const note of notes) {
      if (note.expiresAt !== undefined && note.expiresAt <= now) {
        await ctx.db.delete(note._id);
      } else {
        active += 1;
      }
    }

    if (active >= MAX_TEXT_NOTES) {
      fail(
        "TOO_MANY_NOTES",
        `This network already has ${MAX_TEXT_NOTES} notes. Delete one to add more.`,
      );
    }

    const itemId = await ctx.db.insert("items", {
      spaceId: space._id,
      kind: "text",
      storage: "text",
      textBody: args.text,
      sizeBytes,
      b2State: "none",
      deviceId: args.deviceId,
      ready: true,
      createdAt: now,
      expiresAt: now + TEXT_TTL_MS,
    });

    return { itemId };
  },
});
