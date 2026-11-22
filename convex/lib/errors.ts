import { ConvexError } from "convex/values";

// Relative path on purpose: the Convex bundler does not resolve the `@/`
// alias, and `src/lib/shared/errors.ts` is runtime-safe (no Node APIs).
import { ERROR_MESSAGES, type ErrorCode } from "../../src/lib/shared/errors";

/**
 * Throw a user-facing failure from a Convex function.
 *
 * The client reads `error.data` and renders `message`; `code` lets it branch
 * without string-matching. Never include secrets, tokens, or file contents in
 * the message.
 */
export function fail(
  code: ErrorCode,
  message: string = ERROR_MESSAGES[code],
): never {
  throw new ConvexError({ code, message });
}
