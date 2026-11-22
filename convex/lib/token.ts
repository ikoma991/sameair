// Relative path on purpose: the Convex bundler does not resolve the `@/`
// alias, and `src/lib/shared/token.ts` is runtime-safe (pure JavaScript HMAC).
import {
  verifySessionToken,
  type SessionPayload,
  type TokenVerification,
} from "../../src/lib/shared/token";

import { fail } from "./errors";

/**
 * Verify a session token inside a Convex function.
 *
 * `verifySessionToken` never throws, so this helper owns the mapping from
 * verification failures to the documented error codes: an expired token tells
 * the client to re-derive its session, anything else means the caller is not
 * authorized for this space.
 */
export function verifyTokenOrFail(
  token: string,
  secret: string,
  now: number = Date.now(),
): SessionPayload {
  const result = verifySessionToken(token, secret, now);

  if (!result.ok) {
    fail(result.reason === "expired" ? "TOKEN_EXPIRED" : "UNAUTHORIZED");
  }

  return result.payload;
}

export { verifySessionToken };
export type { SessionPayload, TokenVerification };
