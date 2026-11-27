import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

import { getConvexEnv } from "./env";
import { fail } from "./errors";
import { verifyTokenOrFail, type SessionPayload } from "./token";

/**
 * Authorize a Convex function call.
 *
 * The session token is the only credential in SameAir, so every public
 * function starts here: verify the signature, check expiry, then load the
 * `spaces` document named by the token's key. The client never supplies a
 * `spaceId`, so a function cannot be tricked into reading another space.
 *
 * Expired tokens are reported as `TOKEN_EXPIRED` so the client re-derives its
 * session; every other failure is `UNAUTHORIZED`. A valid token whose space
 * does not exist yet is also unauthorized — `session.join` is the only
 * function allowed to create a space, and it verifies the token itself.
 *
 * Expiry is the one wall-clock read on the query path: `board.items` and
 * `board.devices` are otherwise deterministic and never filter by time. It is
 * needed so a leaked token stops working, and the client refreshes five
 * minutes early so the window is rarely hit. If a query does re-run after
 * expiry, it throws and the session error boundary re-derives a token and
 * remounts the board rather than leaving it blank.
 */
export type SpaceContext = {
  space: Doc<"spaces">;
  payload: SessionPayload;
};

export async function requireSpace(
  ctx: QueryCtx | MutationCtx,
  token: string,
): Promise<SpaceContext> {
  const payload = verifyTokenOrFail(token, getConvexEnv().SESSION_SECRET);

  const space = await ctx.db
    .query("spaces")
    .withIndex("by_hash", (q) => q.eq("hash", payload.h))
    .unique();

  if (!space) {
    fail("UNAUTHORIZED");
  }

  return { space, payload };
}
