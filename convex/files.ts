import { v } from "convex/values";

import { internal } from "./_generated/api";
import { action } from "./_generated/server";
import { fail } from "./lib/errors";
import { PRESIGN_GET_TTL_SECONDS } from "./lib/limits";
import { mintP2pToken } from "./lib/p2pToken";

/**
 * How to fetch one file, right now.
 *
 * Two routes, in the order the client should try them:
 *
 * - `p2p` — the sender's tab is live and serving, so bytes can come straight
 *   over a data channel. Includes the per-item token the receiver must present.
 * - `cloud` — a presigned GET for the stored copy, valid for a few minutes.
 *
 * Both can be present: the fast path is preferred, the copy is the fallback.
 * Neither being present is `GONE` — the sender left and nothing was kept.
 *
 * Signing happens here rather than in the browser because the bucket
 * credentials live only on the deployment, and the URL is scoped to one object
 * for one method for a few minutes.
 */

export type DownloadInfo = {
  p2p?: { peerId: string; token: string };
  cloud?: { url: string; expiresAt: number };
};

export const downloadInfo = action({
  args: {
    token: v.string(),
    itemId: v.id("items"),
  },
  returns: v.object({
    p2p: v.optional(
      v.object({
        peerId: v.string(),
        token: v.string(),
      }),
    ),
    cloud: v.optional(
      v.object({
        url: v.string(),
        expiresAt: v.number(),
      }),
    ),
  }),
  handler: async (ctx, args): Promise<DownloadInfo> => {
    // Before any work: a download signs a URL for one object, and an unbounded
    // caller would otherwise be able to spend the deployment's action and
    // bucket budget at will.
    await ctx.runMutation(internal.rateLimits.consume, {
      token: args.token,
      name: "downloadInfo",
    });

    // `now` is passed in because a query must be deterministic; the action is
    // the only place a clock is allowed.
    const now = Date.now();

    const target = await ctx.runQuery(internal.items.downloadTarget, {
      token: args.token,
      itemId: args.itemId,
      now,
    });

    if (target === null) {
      fail("GONE");
    }

    const result: DownloadInfo = {};

    if (target.peerServing && target.peerId !== null && target.ready) {
      const token = mintP2pToken(args.itemId);

      // Without a secret the token could not be verified by the sender, so the
      // honest answer is "no fast path" rather than an unusable one.
      if (token !== null) {
        result.p2p = { peerId: target.peerId, token };
      }
    }

    if (
      target.cloudReady &&
      target.b2Key !== null &&
      target.expiresAt !== null
    ) {
      result.cloud = {
        url: await ctx.runAction(internal.storage.presignGet, {
          key: target.b2Key,
          expiresIn: PRESIGN_GET_TTL_SECONDS,
        }),
        expiresAt: target.expiresAt,
      };
    }

    if (result.p2p === undefined && result.cloud === undefined) {
      fail(
        "GONE",
        "Nobody is serving this file any more. The sender left and no cloud copy was kept.",
      );
    }

    return result;
  },
});
