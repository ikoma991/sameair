import "server-only";

import { z } from "zod";

/**
 * Server-only environment validation.
 *
 * The module is guarded by `server-only`, so a client component that imports
 * it fails the build instead of shipping secrets to the browser. Client code
 * must read `process.env.NEXT_PUBLIC_*` directly (Next.js only inlines literal
 * member accesses); this schema validates the deployment's values once, on the
 * server, so a misconfigured deploy fails loudly instead of at request time.
 *
 * Validation is lazy: `getEnv()` parses on first use and caches the result, so
 * a static build does not require secrets that only route handlers need.
 */

const MIN_SECRET_LENGTH = 32;

const secret = (name: string) =>
  z
    .string()
    .min(
      MIN_SECRET_LENGTH,
      `${name} must be at least ${MIN_SECRET_LENGTH} characters of random data (generate one with \`openssl rand -base64 32\`)`,
    );

const httpUrl = (name: string) =>
  z.url().refine((value) => {
    const { protocol } = new URL(value);

    return protocol === "http:" || protocol === "https:";
  }, `${name} must be an http:// or https:// URL`);

const appOrigin = z.url().refine((value) => {
  const url = new URL(value);
  const isHttp = url.protocol === "http:" || url.protocol === "https:";

  // An origin is what browsers send in the `Origin` header: scheme, host, and
  // port only. Compare against `url.origin` so a path, query, hash, or trailing
  // slash is rejected instead of silently mismatching during the origin check.
  return isHttp && value === url.origin;
}, "APP_ORIGIN must be a bare http:// or https:// origin, e.g. https://sameair.example.com (no path, query, hash, or trailing slash)");

export const envSchema = z.object({
  // Signing secrets. `SESSION_SECRET` must match the Convex deployment value.
  NETWORK_SALT: secret("NETWORK_SALT"),
  SESSION_SECRET: secret("SESSION_SECRET"),
  APP_ORIGIN: appOrigin,

  // Public URLs, inlined into the browser bundle at build time.
  NEXT_PUBLIC_CONVEX_URL: httpUrl("NEXT_PUBLIC_CONVEX_URL"),
  NEXT_PUBLIC_CONVEX_SITE_URL: httpUrl("NEXT_PUBLIC_CONVEX_SITE_URL"),

  // Backblaze S3 endpoint, used only to build the CSP connect-src allowlist.
  // It is public configuration; the key pair lives in the Convex deployment.
  B2_ENDPOINT: httpUrl("B2_ENDPOINT").optional(),

  // PeerJS signaling. Defaults match PeerJS Cloud; override for local tests.
  NEXT_PUBLIC_PEERJS_HOST: z.string().min(1).default("0.peerjs.com"),
  NEXT_PUBLIC_PEERJS_PORT: z.coerce
    .number()
    .int()
    .min(1)
    .max(65_535)
    .default(443),
  NEXT_PUBLIC_PEERJS_PATH: z.string().startsWith("/").default("/"),
  NEXT_PUBLIC_PEERJS_SECURE: z.stringbool().optional().default(true),

  // Development only: enables the `x-sameair-dev-network` header override.
  // The route handler also refuses it when NODE_ENV is "production".
  DEV_NETWORK_OVERRIDE: z.stringbool().optional().default(false),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Validate an environment map. Exported for tests; application code should use
 * `getEnv()` instead. Unknown keys are stripped, so a local `.env.local` can
 * carry Convex CLI variables without leaking them into the parsed result.
 */
export function parseEnv(
  source: Record<string, string | undefined> = process.env,
): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => {
        const path = issue.path.join(".") || "(root)";

        return `  - ${path}: ${issue.message}`;
      })
      .join("\n");

    // Never include the offending value: it may be a secret.
    throw new Error(
      `Invalid environment configuration:\n${details}\n\nSee .env.example and AGENTS.md section 15.`,
    );
  }

  return result.data;
}

let cached: Env | undefined;

/** Parse `process.env` once and reuse the result for the process lifetime. */
export function getEnv(): Env {
  cached ??= parseEnv(process.env);

  return cached;
}
