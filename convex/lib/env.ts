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
 * Storage and the per-item transfer tokens are optional on purpose: a space can
 * share files directly without a bucket, and tests run with a fake adapter. The
 * features that need them check first and fail with a message a human can act
 * on, instead of an internal error from a half-configured deployment.
 *
 * Never log these values. `npx convex env set` is the only supported way to
 * provide them.
 */

export type ConvexEnv = {
  /** Must be identical to the Vercel `SESSION_SECRET`. */
  SESSION_SECRET: string;
  /** Signs per-item transfer tokens; `null` disables the direct fast path. */
  p2pTokenSecret: string | null;
  /** Backblaze credentials; `null` disables cloud copies. */
  b2: B2Config | null;
};

export type B2Config = {
  endpoint: string;
  region: string;
  bucket: string;
  keyId: string;
  applicationKey: string;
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

  cached = {
    SESSION_SECRET: sessionSecret,
    p2pTokenSecret: nonEmpty(process.env.P2P_TOKEN_SECRET),
    b2: readB2(),
  };

  return cached;
}

/**
 * True when cloud copies can be offered at all.
 *
 * Read without throwing so a caller can answer "not configured" instead of
 * turning a missing optional feature into a crash.
 */
export function hasCloudStorage(): boolean {
  return getConvexEnv().b2 !== null;
}

/**
 * True when the deployment can mint a transfer token.
 *
 * Read without throwing for the same reason as `hasCloudStorage`: the answer
 * decides whether a direct share can be offered, not whether the app works.
 */
export function hasP2pTokenSecret(): boolean {
  return getConvexEnv().p2pTokenSecret !== null;
}

/**
 * All five variables or none. A half-configured bucket would sign URLs for the
 * wrong account, which fails as an opaque 403 halfway through an upload.
 */
function readB2(): B2Config | null {
  const endpoint = nonEmpty(process.env.B2_ENDPOINT);
  const region = nonEmpty(process.env.B2_REGION);
  const bucket = nonEmpty(process.env.B2_BUCKET);
  const keyId = nonEmpty(process.env.B2_KEY_ID);
  const applicationKey = nonEmpty(process.env.B2_APPLICATION_KEY);

  if (!endpoint || !region || !bucket || !keyId || !applicationKey) {
    return null;
  }

  return { endpoint, region, bucket, keyId, applicationKey };
}

function nonEmpty(value: string | undefined): string | null {
  return value === undefined || value.trim() === "" ? null : value.trim();
}

/**
 * Drop the memoized environment. Only tests need this: they set
 * `process.env.SESSION_SECRET` themselves, and a cached value would leak from
 * one test file to the next in the same worker.
 */
export function resetConvexEnv(): void {
  cached = null;
}
