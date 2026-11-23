/**
 * Session token continuity across reloads.
 *
 * The token lives in `sessionStorage` so a reload keeps working when the
 * network is down. It is not the source of truth: every page load re-derives a
 * token from `POST /api/session`, and the stored one is only a fallback when
 * that request fails. `sessionStorage` (not `localStorage`) means closing the
 * tab ends the continuity, matching the token's role as a tab credential.
 */

import type { StorageLike } from "./device";

export const SESSION_STORAGE_KEY = "sameair.session";

/**
 * A token within a minute of expiry is useless for a request that has to
 * round-trip, so treat it as already gone and derive a fresh one.
 */
export const STORED_SESSION_MIN_REMAINING_MS = 60_000;

export type StoredSession = {
  token: string;
  /** Epoch milliseconds, as returned by `POST /api/session`. */
  expiresAt: number;
};

function isStoredSession(value: unknown): value is StoredSession {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const { token, expiresAt } = value as Record<string, unknown>;

  return (
    typeof token === "string" &&
    token.length > 0 &&
    typeof expiresAt === "number" &&
    Number.isFinite(expiresAt)
  );
}

export function readStoredSession(
  storage: StorageLike | null,
  now: number = Date.now(),
): StoredSession | null {
  try {
    const raw = storage?.getItem(SESSION_STORAGE_KEY);

    if (!raw) {
      return null;
    }

    const parsed: unknown = JSON.parse(raw);

    if (
      !isStoredSession(parsed) ||
      parsed.expiresAt - now <= STORED_SESSION_MIN_REMAINING_MS
    ) {
      return null;
    }

    return { token: parsed.token, expiresAt: parsed.expiresAt };
  } catch {
    return null;
  }
}

export function writeStoredSession(
  storage: StorageLike | null,
  session: StoredSession,
): void {
  try {
    storage?.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Quota or private mode: the in-memory token still works for this page.
  }
}

export function clearStoredSession(storage: StorageLike | null): void {
  try {
    storage?.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Nothing to do; a stale value is revalidated on read anyway.
  }
}
