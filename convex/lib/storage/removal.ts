import { internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";

// Relative path on purpose: the Convex bundler does not resolve the `@/` alias.
import { PRESIGN_PUT_TTL_SECONDS } from "../limits";

/**
 * Schedule removal of an item's object, at once unless an upload may still be
 * writing it.
 *
 * Deleting the row of a pending cloud item does not stop the PUT the browser is
 * already streaming: the reservation is gone, but the request keeps running and
 * finishes by re-creating the object. A removal scheduled at delay `0` would
 * then run *before* that write and leave an object nothing owns until the
 * bucket's one-day lifecycle rule caught it.
 *
 * A pending cloud item still has a live presigned URL, so its object is removed
 * only after that URL's lifetime has elapsed: by then any in-flight PUT has
 * either completed (and is deleted) or expired (and can no longer write). A
 * ready, failed, or direct item has no PUT in flight and is removed immediately.
 *
 * Only the object is delayed; the caller deletes the row and releases the cloud
 * ledger in the same transaction as before, so a cancelled upload frees its slot
 * and its share of the cap right away.
 */
export async function scheduleObjectRemoval(
  ctx: MutationCtx,
  item: Doc<"items">,
): Promise<void> {
  if (item.b2Key === undefined) {
    return;
  }

  const delayMs =
    item.b2State === "pending" ? PRESIGN_PUT_TTL_SECONDS * 1000 : 0;

  await ctx.scheduler.runAfter(delayMs, internal.storage.removeObject, {
    key: item.b2Key,
  });
}
