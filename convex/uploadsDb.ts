import { v } from "convex/values";

// Relative paths on purpose: the Convex bundler does not resolve the `@/` alias.
import { isValidDeviceId, isValidPeerId } from "../src/lib/shared/ids";

import { internalMutation } from "./_generated/server";
import { fail } from "./lib/errors";
import {
  MAX_FILES_PER_SPACE,
  MAX_FILE_BYTES,
  MAX_SPACE_CLOUD_BYTES,
  RATE_LIMITS,
} from "./lib/limits";
import { consumeRateLimit } from "./lib/rateLimit";
import { normalizeMimeType, sanitizeFileName } from "./lib/sanitize";
import { requireSpace } from "./lib/space";
import { sweepSpaceItems } from "./lib/spaceSweep";
import { reserveCloudBytes } from "./lib/usage";

/**
 * File reservation.
 *
 * A file occupies one of five slots from the moment it is reserved, before any
 * byte moves. Pending rows are visible on every device (`ready: false`) so a
 * reserved slot and an in-progress cloud upload are explained instead of
 * discovered through `SPACE_FULL`.
 *
 * There is no slot table. Convex mutations are serializable transactions with
 * optimistic concurrency control: two reservations that read the same set of
 * files conflict, one retries, and it then sees the other's insert. The lowest
 * free slot is therefore never handed out twice, and the fifth file is refused
 * even when two devices race for it.
 */

const MAX_FILE_MB = MAX_FILE_BYTES / 1024 ** 2;
const MAX_SPACE_CLOUD_MB = MAX_SPACE_CLOUD_BYTES / 1024 ** 2;

const modeValidator = v.union(v.literal("p2p"), v.literal("cloud"));

export const reserve = internalMutation({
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
    mode: modeValidator,
    slot: v.number(),
  }),
  handler: async (ctx, args) => {
    const { space } = await requireSpace(ctx, args.token);

    if (!isValidDeviceId(args.deviceId)) {
      fail("VALIDATION", "deviceId must be a UUID.");
    }

    if (args.peerId !== undefined && !isValidPeerId(args.peerId)) {
      fail("VALIDATION", "peerId must be 1-64 characters of [A-Za-z0-9_-].");
    }

    if (!Number.isSafeInteger(args.size) || args.size <= 0) {
      fail("VALIDATION", "Empty files can't be shared.");
    }

    if (args.size > MAX_FILE_BYTES) {
      fail(
        "TOO_LARGE",
        `That file is ${Math.ceil(args.size / 1024 ** 2)} MB. Files are limited to ${MAX_FILE_MB} MB.`,
      );
    }

    // A direct-only item is served by the sender's tab, so it needs a peer to
    // connect to. Cloud copies can exist without one.
    if (!args.keepInCloud && args.peerId === undefined) {
      fail(
        "VALIDATION",
        "A file without a cloud copy needs an open connection from this tab.",
      );
    }

    const fileName = sanitizeFileName(args.fileName);
    const mimeType = normalizeMimeType(args.mimeType);

    await consumeRateLimit(
      ctx,
      `uploads.start:${space._id}:${args.deviceId}`,
      RATE_LIMITS.uploadsStart,
    );

    const now = Date.now();

    // Slot accounting must see the truth, not a row that expired a minute ago
    // or a reservation whose upload was abandoned.
    await sweepSpaceItems(ctx, space._id, now);

    const files = await ctx.db
      .query("items")
      .withIndex("by_space_kind", (q) =>
        q.eq("spaceId", space._id).eq("kind", "file"),
      )
      .collect();

    if (files.length >= MAX_FILES_PER_SPACE) {
      fail(
        "SPACE_FULL",
        `This network already has ${MAX_FILES_PER_SPACE} files. Delete one to make room.`,
      );
    }

    const slot = lowestFreeSlot(files);

    if (args.keepInCloud) {
      const spaceCloudBytes = files.reduce(
        (total, file) =>
          file.storage === "cloud" ? total + file.sizeBytes : total,
        0,
      );

      if (spaceCloudBytes + args.size > MAX_SPACE_CLOUD_BYTES) {
        fail(
          "STORAGE_CAP",
          `This network's cloud copies are limited to ${MAX_SPACE_CLOUD_MB} MB. Sharing without a cloud copy still works.`,
        );
      }

      // Claims the global cap for this reservation; a later failure, delete,
      // or expiry gives it back. Rolled back with the transaction if anything
      // below throws.
      await reserveCloudBytes(ctx, args.size);
    }

    const itemId = await ctx.db.insert("items", {
      spaceId: space._id,
      kind: "file",
      storage: args.keepInCloud ? "cloud" : "p2p",
      fileName,
      mimeType,
      sizeBytes: args.size,
      b2State: args.keepInCloud ? "pending" : "none",
      ...(args.peerId === undefined ? {} : { peerId: args.peerId }),
      slot,
      deviceId: args.deviceId,
      ready: false,
      createdAt: now,
    });

    return {
      itemId,
      mode: args.keepInCloud ? ("cloud" as const) : ("p2p" as const),
      slot,
    };
  },
});

/**
 * The lowest unused slot between 1 and `MAX_FILES_PER_SPACE`.
 *
 * Files always carry a slot, but the parameter is optional in the schema so a
 * hand-inserted row cannot make two items claim the same tile.
 */
function lowestFreeSlot(files: Array<{ slot?: number }>): number {
  const taken = new Set(files.map((file) => file.slot));

  for (let slot = 1; slot <= MAX_FILES_PER_SPACE; slot += 1) {
    if (!taken.has(slot)) {
      return slot;
    }
  }

  // Unreachable: the count check ran first. Returning the last slot keeps the
  // return type honest instead of throwing a second, unrelated error.
  return MAX_FILES_PER_SPACE;
}
