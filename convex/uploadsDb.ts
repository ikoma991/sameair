import { v } from "convex/values";

// Relative paths on purpose: the Convex bundler does not resolve the `@/` alias.
import { isValidDeviceId, isValidPeerId } from "../src/lib/shared/ids";

import type { Doc } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import type { MutationCtx } from "./_generated/server";
import { internalMutation, internalQuery } from "./_generated/server";
import { fail } from "./lib/errors";
import {
  CLOUD_TTL_MS,
  MAX_FILES_PER_SPACE,
  MAX_FILE_BYTES,
  MAX_SPACE_CLOUD_BYTES,
  RATE_LIMITS,
} from "./lib/limits";
import { consumeRateLimit } from "./lib/rateLimit";
import { normalizeMimeType, sanitizeFileName } from "./lib/sanitize";
import { requireSpace } from "./lib/space";
import { peerIsServing, sweepSpaceItems } from "./lib/spaceSweep";
import { objectKey, randomKeySuffix } from "./lib/storage/key";
import {
  holdsCloudReservation,
  releaseCloudBytes,
  reserveCloudBytes,
} from "./lib/usage";

/**
 * File reservation and the state transitions that follow it.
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
    // Sanitized values. The browser must sign and send exactly these, not the
    // name and type it reported.
    fileName: v.string(),
    mimeType: v.string(),
    sizeBytes: v.number(),
    /** Server-only: names the object to sign. Never returned to a client. */
    b2Key: v.optional(v.string()),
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

    // Built here rather than by the action: the key needs the id, and the
    // prefix makes the owning item obvious in the bucket.
    let b2Key: string | undefined;

    if (args.keepInCloud) {
      b2Key = objectKey(itemId, randomKeySuffix(), fileName);
      await ctx.db.patch(itemId, { b2Key });
    }

    return {
      itemId,
      mode: args.keepInCloud ? ("cloud" as const) : ("p2p" as const),
      slot,
      fileName,
      mimeType,
      sizeBytes: args.size,
      ...(b2Key === undefined ? {} : { b2Key }),
    };
  },
});

/**
 * What a finishing upload needs to verify itself, or `null`.
 *
 * `null` covers every reason the caller must not write: a missing row, another
 * space's row, a direct item, or a cloud copy that was already settled. The
 * action cannot distinguish those, which is the point — it fails closed.
 */
export const uploadTarget = internalQuery({
  args: {
    token: v.string(),
    itemId: v.id("items"),
  },
  returns: v.union(
    v.null(),
    v.object({
      b2Key: v.string(),
      sizeBytes: v.number(),
      mimeType: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const { space } = await requireSpace(ctx, args.token);
    const item = await ctx.db.get(args.itemId);

    if (
      !item ||
      item.spaceId !== space._id ||
      item.kind !== "file" ||
      item.storage !== "cloud" ||
      item.b2State !== "pending" ||
      item.b2Key === undefined
    ) {
      return null;
    }

    return {
      b2Key: item.b2Key,
      sizeBytes: item.sizeBytes,
      mimeType: item.mimeType ?? "",
    };
  },
});

/**
 * Mark a cloud reservation as uploaded.
 *
 * Re-checks that the row is still a pending cloud item: a delete or a failure
 * may have committed while the action was talking to the bucket. When that
 * happened the caller deletes the object, so nothing is orphaned.
 */
export const markReady = internalMutation({
  args: { itemId: v.id("items") },
  returns: v.object({
    ok: v.boolean(),
    expiresAt: v.optional(v.number()),
  }),
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);

    if (
      !item ||
      item.kind !== "file" ||
      item.storage !== "cloud" ||
      item.b2State !== "pending" ||
      item.b2Key === undefined
    ) {
      return { ok: false };
    }

    const now = Date.now();
    const expiresAt = now + CLOUD_TTL_MS;

    await ctx.db.patch(item._id, {
      b2State: "ready",
      ready: true,
      readyAt: now,
      expiresAt,
    });

    return { ok: true, expiresAt };
  },
});

export const markFailed = internalMutation({
  args: { itemId: v.id("items") },
  returns: v.object({ kept: v.boolean() }),
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);

    return await settleFailedUpload(ctx, item);
  },
});

/**
 * Resolve a cloud upload that will not become ready.
 *
 * A cloud item that is already downloadable over the sender's tab is worth
 * keeping: it loses the cloud copy, keeps the transfer, and the ledger gives
 * the bytes back. Anything else is not downloadable at all — a failed cloud
 * copy with no live sender would sit in a slot until its reservation timed out,
 * so it is removed now.
 *
 * Idempotent, because both the client and the sweep may call it for the same
 * row. `kept` answers "is the file still on the board?".
 */
export async function settleFailedUpload(
  ctx: MutationCtx,
  item: Doc<"items"> | null,
): Promise<{ kept: boolean }> {
  if (!item) {
    return { kept: false };
  }

  if (
    item.kind !== "file" ||
    item.storage !== "cloud" ||
    item.b2State !== "pending"
  ) {
    return { kept: true };
  }

  if (item.b2Key !== undefined) {
    await ctx.scheduler.runAfter(0, internal.storage.removeObject, {
      key: item.b2Key,
    });
  }

  if (holdsCloudReservation(item)) {
    await releaseCloudBytes(ctx, item.sizeBytes);
  }

  const stillServing =
    item.ready &&
    item.peerId !== undefined &&
    (await peerIsServing(ctx, item.spaceId, item.peerId, Date.now()));

  if (stillServing) {
    await ctx.db.patch(item._id, {
      storage: "p2p",
      b2State: "failed",
      expiresAt: undefined,
    });

    return { kept: true };
  }

  await ctx.db.delete(item._id);

  return { kept: false };
}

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
