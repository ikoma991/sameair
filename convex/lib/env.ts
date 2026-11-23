/**
 * Convex deployment environment.
 *
 * Convex exposes deployment environment variables on `process.env`, in both
 * the default V8 runtime and `"use node"` actions. Reading them lazily keeps
 * `npx convex dev`'s static analysis and tests that do not touch secrets
 * working, while a missing variable still fails loudly on first use instead of
 * verifying signatures with an empty secret (which would accept everything a
 * caller signs with an empty key).
 *
 * Never log these values. `npx convex env set` is the only supported way to
 * provide them.
 */

export type ConvexEnv = {
  /** Must be identical to the Vercel `SESSION_SECRET`. */
  SESSION_SECRET: string;
};

let cached: ConvexEnv | null = null;

export function getConvexEnv(): ConvexEnv {
  if (cached) {
    return cached;
  }

  const sessionSecret = process.env.SESSION_SECRET;

  if (!sessionSecret) {
    throw new Error(
      "SESSION_SECRET is not set on this Convex deployment. " +
        "Run `npx convex env set SESSION_SECRET <value>` with the same value as Vercel.",
    );
  }

  cached = { SESSION_SECRET: sessionSecret };

  return cached;
}

/**
 * Drop the memoized environment. Only tests need this: they set
 * `process.env.SESSION_SECRET` themselves, and a cached value would leak from
 * one test file to the next in the same worker.
 */
export function resetConvexEnv(): void {
  cached = null;
}
