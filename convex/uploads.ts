import { v } from "convex/values";

import { isValidDeviceId } from "../src/lib/shared/ids";

import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { action, mutation, query } from "./_generated/server";
import { hasCloudStorage, hasP2pTokenSecret } from "./lib/env";
import { fail as failWith } from "./lib/errors";
import { MAX_FILE_BYTES, PRESIGN_PUT_TTL_SECONDS } from "./lib/limits";
import { mintP2pToken } from "./lib/p2pToken";
import { requireSpace } from "./lib/space";
import { contentDisposition } from "./lib/storage/key";
import { settleFailedUpload } from "./uploadsDb";

/**
 * Upload lifecycle, as the browser sees it.
 *
 * `start` and `complete` are actions because both ends of a cloud upload need
 * the bucket: one signs a PUT, the other HEADs the object to verify it. The
 * reservation itself is a mutation (`internal.uploadsDb.reserve`) so limits,
 * slot counting, and the global ledger stay in one serializable transaction.
 *
 * A direct item never reaches any of this: `start` reserves, returns, and no
 * storage call is made at all. That is the default mode, so the common path
 * costs nothing and cannot fail because a bucket is down.
 */

export type UploadStartResult = {
  itemId: Id<"items">;
  mode: "p2p" | "cloud";
  slot: number;
  /** Present whenever this tab has a peer; unused until the transfer phase. */
  p2pToken?: string;
  /** Present for a cloud reservation only. */
  upload?: {
    url: string;
    method: "PUT";
    headers: Record<string, string>;
    expiresIn: number;
  };
};

const uploadValidator = v.object({
  url: v.string(),
  method: v.literal("PUT"),
  headers: v.record(v.string(), v.string()),
  expiresIn: v.number(),
});

/**
 * Whether this deployment can keep a cloud copy.
 *
 * A capability flag, not a secret: it says nothing about the bucket beyond
 * "configured". The UI uses it to disable the opt-in checkbox, so a user on a
 * direct-only deployment is not offered something that would fail after they
 * chose it. No token is required because there is nothing to protect.
 */
export const cloudStatus = query({
  args: {},
  returns: v.object({ available: v.boolean() }),
  handler: async () => {
    return { available: hasCloudStorage() };
  },
});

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
    p2pToken: v.optional(v.string()),
    upload: v.optional(uploadValidator),
  }),
  handler: async (ctx, args): Promise<UploadStartResult> => {
    // Fail before reserving: an item that can never receive bytes would hold a
    // slot and 100 MB of the global ledger until its reservation timed out.
    if (args.keepInCloud && !hasCloudStorage()) {
      failWith(
        "VALIDATION",
        "Cloud copies aren't configured on this server. Uncheck \u201cKeep for 1 hour\u201d to share directly.",
      );
    }

    // A direct item is only useful if its sender can prove who may fetch it,
    // and that proof is the token minted below. Without the secret the row
    // would be visible and undownloadable, so refuse it up front instead.
    if (!args.keepInCloud && !hasP2pTokenSecret()) {
      failWith(
        "VALIDATION",
        "Direct sharing isn't configured on this server. Check \u201cKeep for 1 hour\u201d to keep a cloud copy.",
      );
    }

    const reservation = await ctx.runMutation(internal.uploadsDb.reserve, {
      token: args.token,
      deviceId: args.deviceId,
      fileName: args.fileName,
      mimeType: args.mimeType,
      size: args.size,
      keepInCloud: args.keepInCloud,
      ...(args.peerId === undefined ? {} : { peerId: args.peerId }),
    });

    // A transfer token is useless without the secret that proves it, so a
    // deployment without one advertises no fast path rather than a token the
    // sender could never check.
    const p2pToken =
      args.peerId === undefined ? null : mintP2pToken(reservation.itemId);

    const envelope = p2pToken === null ? {} : { p2pToken };

    if (reservation.mode === "p2p") {
      return {
        itemId: reservation.itemId,
        mode: "p2p",
        slot: reservation.slot,
        ...envelope,
      };
    }

    if (reservation.b2Key === undefined) {
      // Unreachable unless the reservation is changed to lie about its mode;
      // treat it as a failed cloud copy so the slot does not leak.
      await ctx.runMutation(internal.uploadsDb.markFailed, {
        itemId: reservation.itemId,
      });

      failWith("VALIDATION", "The cloud copy couldn't be prepared.");
    }

    let upload;

    try {
      upload = await ctx.runAction(internal.storage.presignPut, {
        key: reservation.b2Key,
        contentType: reservation.mimeType,
        contentDisposition: contentDisposition(reservation.fileName),
        expiresIn: PRESIGN_PUT_TTL_SECONDS,
      });
    } catch {
      // No logging: a presign failure message can carry the endpoint, and the
      // user-visible outcome does not depend on the reason.
      await ctx.runMutation(internal.uploadsDb.markFailed, {
        itemId: reservation.itemId,
      });

      failWith(
        "VALIDATION",
        "The cloud copy couldn't be prepared. Uncheck \u201cKeep for 1 hour\u201d to share directly.",
      );
    }

    return {
      itemId: reservation.itemId,
      mode: "cloud",
      slot: reservation.slot,
      ...envelope,
      upload,
    };
  },
});

/**
 * Announce that the sender is ready to serve the file.
 *
 * For a direct item this means the tab has registered its transfer listener;
 * for a cloud item it means the P2P fast path is live while the upload
 * continues. Until this runs, other devices see the row with Download disabled.
 *
 * Scoped to the reserving device. Any device in the space can see and delete an
 * item, but only the sender holds the bytes, so only the sender can declare them
 * ready — otherwise a peer could announce a file before its listener exists and
 * every download would fail.
 *
 * Idempotent, and safe to call after the item was deleted (it returns `GONE`
 * rather than resurrecting a slot).
 */
export const ready = mutation({
  args: {
    token: v.string(),
    deviceId: v.string(),
    itemId: v.id("items"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { space } = await requireSpace(ctx, args.token);

    if (!isValidDeviceId(args.deviceId)) {
      failWith("VALIDATION", "deviceId must be a UUID.");
    }

    const item = await ctx.db.get(args.itemId);

    if (!item || item.spaceId !== space._id) {
      failWith("GONE");
    }

    if (item.deviceId !== args.deviceId) {
      failWith(
        "VALIDATION",
        "Only the device that reserved this file can prepare it for transfer.",
      );
    }

    if (item.kind !== "file") {
      failWith("VALIDATION", "Only files can be prepared for transfer.");
    }

    if (!item.ready) {
      await ctx.db.patch(item._id, { ready: true });
    }

    return null;
  },
});

export type UploadCompleteResult = {
  ok: boolean;
  code?: "GONE";
  warning?: string;
};

/**
 * Verify a finished cloud upload and make it downloadable.
 *
 * The browser has already PUT the bytes; this is the gate that decides whether
 * they count. `ContentLength` must equal the reservation exactly — a shorter
 * object means the upload was truncated, a longer one means the client sent
 * something other than the file it declared.
 *
 * The content type is checked too, but only when the bucket reports one: the
 * PUT was signed with the stored type, so a mismatch means the object was
 * written by something other than this reservation, and a missing type is a
 * bucket that does not echo metadata rather than a reason to fail.
 */
export const complete = action({
  args: {
    token: v.string(),
    itemId: v.id("items"),
  },
  returns: v.object({
    ok: v.boolean(),
    code: v.optional(v.literal("GONE")),
    warning: v.optional(v.string()),
  }),
  handler: async (ctx, args): Promise<UploadCompleteResult> => {
    // Verifying costs a HEAD request. The limit is per space, so a cooperative
    // network is unaffected while a scripted caller is stopped after thirty a
    // minute instead of driving the bucket API indefinitely.
    await ctx.runMutation(internal.rateLimits.consume, {
      token: args.token,
      name: "uploadsComplete",
    });

    const target = await ctx.runQuery(internal.uploadsDb.uploadTarget, {
      token: args.token,
      itemId: args.itemId,
    });

    // Deleted, cancelled, swept, or already downgraded while the bytes were in
    // flight. That path scheduled the object's removal; the row is not coming
    // back, so there is nothing to verify.
    if (target === null) {
      return { ok: false, code: "GONE" };
    }

    const stat = await ctx.runAction(internal.storage.statObject, {
      key: target.b2Key,
    });

    const sizeMatches =
      stat !== null &&
      stat.contentLength === target.sizeBytes &&
      stat.contentLength <= MAX_FILE_BYTES;

    const storedType = stat?.contentType ?? null;
    const typeMatches =
      storedType === null ||
      mediaType(storedType) === mediaType(target.mimeType);

    if (!sizeMatches || !typeMatches) {
      await ctx.runMutation(internal.uploadsDb.markFailed, {
        itemId: args.itemId,
      });

      return {
        ok: false,
        warning:
          stat === null
            ? "The cloud copy never arrived."
            : "The cloud copy didn't match the file that was reserved.",
      };
    }

    const marked = await ctx.runMutation(internal.uploadsDb.markReady, {
      itemId: args.itemId,
    });

    if (!marked.ok) {
      // The row disappeared between the query and this write; the deletion path
      // has already scheduled the object, but scheduling is cheap and the row
      // may have been settled by `fail` instead.
      await ctx.scheduler.runAfter(0, internal.storage.removeObject, {
        key: target.b2Key,
      });

      return { ok: false, code: "GONE" };
    }

    return { ok: true };
  },
});

/**
 * Resolve a cloud upload that will not become ready.
 *
 * Called by the browser on an XHR error and by `complete` when verification
 * fails. A copy that is already downloadable over the sender's tab survives as
 * a direct item with no expiry; anything else is removed, freeing its slot and
 * its share of the ledger immediately instead of at the reservation timeout.
 */
export const fail = mutation({
  args: {
    token: v.string(),
    itemId: v.id("items"),
  },
  returns: v.object({ kept: v.boolean() }),
  handler: async (ctx, args) => {
    const { space } = await requireSpace(ctx, args.token);
    const item = await ctx.db.get(args.itemId);

    if (!item || item.spaceId !== space._id) {
      failWith("GONE");
    }

    return await settleFailedUpload(ctx, item);
  },
});

/** Lowercased `type/subtype`, without parameters such as `; charset=utf-8`. */
function mediaType(value: string): string {
  return (value.split(";")[0] ?? "").trim().toLowerCase();
}
