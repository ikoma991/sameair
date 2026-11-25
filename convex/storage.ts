"use node";

import { v } from "convex/values";

import { internalAction } from "./_generated/server";
import { getConvexEnv } from "./lib/env";
import { currentStorageAdapter } from "./lib/storage/adapter";
import { createB2Adapter } from "./lib/storage/b2";
import type { StorageAdapter } from "./lib/storage/types";

/**
 * Backblaze, as Convex sees it.
 *
 * Every function here is internal: the browser never signs, checks, or deletes
 * anything directly. `uploads.start` asks for a PUT URL, `files.downloadInfo`
 * asks for a GET URL, and deletions are scheduled by the mutations that remove
 * a row — so an object can never outlive its item by more than one scheduled
 * action.
 *
 * The module is `"use node"` because the S3 SDK needs Node, which also means it
 * cannot export a query or mutation. Callers are actions or mutations that
 * schedule these, never direct client calls.
 */

function storage(): StorageAdapter {
  // Tests install a fake here; production falls through to B2.
  const injected = currentStorageAdapter();

  if (injected) {
    return injected;
  }

  const b2 = getConvexEnv().b2;

  if (!b2) {
    throw new Error(
      "Object storage is not configured. Set B2_ENDPOINT, B2_REGION, B2_BUCKET, B2_KEY_ID, and B2_APPLICATION_KEY on this Convex deployment.",
    );
  }

  return createB2Adapter(b2);
}

export const presignPut = internalAction({
  args: {
    key: v.string(),
    contentType: v.string(),
    contentDisposition: v.string(),
    expiresIn: v.number(),
  },
  returns: v.object({
    url: v.string(),
    method: v.literal("PUT"),
    headers: v.record(v.string(), v.string()),
    expiresIn: v.number(),
  }),
  handler: async (_ctx, args) => {
    return await storage().presignPut(args);
  },
});

export const presignGet = internalAction({
  args: {
    key: v.string(),
    expiresIn: v.number(),
  },
  returns: v.string(),
  handler: async (_ctx, args) => {
    return await storage().presignGet(args);
  },
});

/**
 * HEAD an object so a finished upload can be verified.
 *
 * Returns `null` for a missing object instead of throwing: "the bytes never
 * arrived" is an expected outcome of an upload the user cancelled.
 */
export const statObject = internalAction({
  args: { key: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      contentLength: v.number(),
      contentType: v.union(v.null(), v.string()),
    }),
  ),
  handler: async (_ctx, args) => {
    return await storage().stat(args.key);
  },
});

/**
 * Delete one object.
 *
 * Scheduled rather than awaited from a mutation, because mutations cannot do
 * network I/O. Idempotent, so a retry or a double schedule is harmless.
 */
export const removeObject = internalAction({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (_ctx, args) => {
    await storage().remove(args.key);

    return null;
  },
});
