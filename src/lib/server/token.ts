import "server-only";

import {
  createSessionToken,
  SESSION_TOKEN_TTL_MS,
  type SessionPayload,
} from "@/lib/shared/token";

import { getEnv } from "./env";

/**
 * Sign the session token issued by `POST /api/session`.
 *
 * The secret comes from the validated server environment, which is why this
 * wrapper exists: route handlers never touch `SESSION_SECRET` directly, and
 * the signing algorithm stays isomorphic and unit-testable in
 * `src/lib/shared/token.ts`.
 */
export function signSessionToken(
  space: { key: string; name: string },
  now: number = Date.now(),
): { token: string; payload: SessionPayload; expiresAt: number } {
  const { token, payload } = createSessionToken(
    { spaceKey: space.key, spaceName: space.name },
    getEnv().SESSION_SECRET,
    now,
  );

  return { token, payload, expiresAt: now + SESSION_TOKEN_TTL_MS };
}
