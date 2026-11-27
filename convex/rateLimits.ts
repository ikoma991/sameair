import { v } from "convex/values";

import { internalMutation } from "./_generated/server";
import { getConvexEnv } from "./lib/env";
import { RATE_LIMITS } from "./lib/limits";
import { consumeRateLimit } from "./lib/rateLimit";
import { verifyTokenOrFail } from "./lib/token";

/**
 * Rate limiting for actions.
 *
 * An action cannot read or write the database, so the counter lives in a small
 * internal mutation that the action awaits before it touches the bucket. Two
 * action calls are worth limiting because each one is a billed call plus a
 * storage request: signing a download URL and verifying a finished upload.
 *
 * The key is the space from the signed token, never a device id: it is the one
 * identity a caller cannot rotate, and the spend it protects is per network.
 * The space key inside the token is a keyed pseudonym — the same value already
 * stored in `spaces.hash` — so using it here is not a new disclosure.
 */
export const consume = internalMutation({
  args: {
    token: v.string(),
    name: v.union(v.literal("downloadInfo"), v.literal("uploadsComplete")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const payload = verifyTokenOrFail(
      args.token,
      getConvexEnv().SESSION_SECRET,
    );

    const policy =
      args.name === "downloadInfo"
        ? RATE_LIMITS.downloadInfo
        : RATE_LIMITS.uploadsComplete;

    await consumeRateLimit(ctx, `${args.name}:${payload.h}`, policy);

    return null;
  },
});
