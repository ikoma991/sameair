/**
 * Error codes shared by the Convex backend and the browser.
 *
 * Isomorphic on purpose: `convex/lib/errors.ts` inlines this module at push
 * time, and client components import it through `@/lib/shared/errors`. Keep it
 * free of Node APIs, React, and Convex runtime dependencies.
 *
 * Backend functions throw `ConvexError({ code, message })`; the client turns
 * that into a readable message with `toErrorMessage()`.
 */
export const ERROR_CODES = [
  "UNAUTHORIZED",
  "TOKEN_EXPIRED",
  "VALIDATION",
  "SPACE_FULL",
  "TOO_LARGE",
  "TOO_MANY_NOTES",
  "NOT_READY",
  "GONE",
  "RATE_LIMITED",
  "STORAGE_CAP",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export type AppError = {
  code: ErrorCode;
  message: string;
};

/** Default copy for each code, used when a caller does not need specifics. */
export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  UNAUTHORIZED: "This session isn't valid. Reload the page to reconnect.",
  TOKEN_EXPIRED: "Your session expired. Reconnecting…",
  VALIDATION: "That input isn't valid.",
  SPACE_FULL: "This network already has 5 files. Delete one to make room.",
  TOO_LARGE: "That file is larger than 100 MB.",
  TOO_MANY_NOTES: "This network already has 20 notes. Delete one to add more.",
  NOT_READY: "That file isn't ready yet.",
  GONE: "That item is no longer available.",
  RATE_LIMITED: "Too many requests. Wait a moment and try again.",
  STORAGE_CAP: "Cloud storage is full right now. Try again later.",
};

const codeSet: ReadonlySet<string> = new Set(ERROR_CODES);

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && codeSet.has(value);
}

export function isAppError(value: unknown): value is AppError {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as { code?: unknown; message?: unknown };

  return isErrorCode(candidate.code) && typeof candidate.message === "string";
}

/**
 * Read the structured payload out of an error thrown by Convex.
 *
 * `ConvexError` stores the value passed to its constructor on `.data`, so a
 * plain `Error` (network failure, browser error) correctly yields `null` and
 * the caller falls back to a generic message.
 */
export function parseAppError(error: unknown): AppError | null {
  if (isAppError(error)) {
    return error;
  }

  if (typeof error === "object" && error !== null && "data" in error) {
    const { data } = error as { data: unknown };

    if (isAppError(data)) {
      return data;
    }
  }

  return null;
}

/** User-facing message for any thrown value, with a safe fallback. */
export function toErrorMessage(
  error: unknown,
  fallback = "Something went wrong. Try again.",
): string {
  return parseAppError(error)?.message ?? fallback;
}

/**
 * True when an error means the session itself is stale rather than the request.
 *
 * Both codes are answered by re-deriving a token; anything else is a real
 * failure the caller must report. Shared so the mutation hooks, the session
 * provider, and the query error boundary agree on what "recoverable" means.
 */
export function isSessionError(error: unknown): boolean {
  const code = parseAppError(error)?.code;

  return code === "TOKEN_EXPIRED" || code === "UNAUTHORIZED";
}
