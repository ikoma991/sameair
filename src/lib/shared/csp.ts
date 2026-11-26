/**
 * Content-Security-Policy for the static shell.
 *
 * Isomorphic and secret-free: it takes the environment as an argument, so the
 * Next.js build config and the unit tests can both call it. It lives under
 * `shared/` rather than `server/` because `next.config.ts` imports it before
 * any server runtime exists, and `server-only` would throw there.
 *
 * The app talks to exactly three kinds of origin, and each has a reason:
 *
 * - `*.convex.cloud` over HTTPS and WSS: queries, mutations, and the live
 *   subscription socket.
 * - PeerJS signaling over WSS: only the handshake, because file bytes move over
 *   the encrypted WebRTC data channel.
 * - The Backblaze S3 endpoint over HTTPS: the presigned PUT uploaded by XHR.
 *   Downloads are navigations to a signed URL, which a policy does not gate.
 *
 * `connect-src` is therefore an allowlist rather than `*`. The B2 endpoint is
 * not a secret, so it is supplied to the Next.js deployment as `B2_ENDPOINT`
 * even though the credentials stay in Convex.
 *
 * `script-src` allows inline scripts because the Next.js bootstrap is inline;
 * without a nonce, `unsafe-inline` is the only option. It still blocks remote
 * script origins, which is the threat that matters for injected markup.
 */

type CspEnv = Record<string, string | undefined>;

export function contentSecurityPolicy(env: CspEnv = process.env): string {
  const dev = env.NODE_ENV !== "production";

  const connect = [
    "'self'",
    ...httpOrigin(env.NEXT_PUBLIC_CONVEX_URL),
    ...webSocketOrigin(env.NEXT_PUBLIC_CONVEX_URL),
    ...httpOrigin(env.NEXT_PUBLIC_CONVEX_SITE_URL),
    ...webSocketOrigin(env.NEXT_PUBLIC_CONVEX_SITE_URL),
    ...peerOrigin(env),
    ...b2Origins(env, dev),
    // Next.js HMR and the router use a same-origin socket, which some browsers
    // do not treat as covered by 'self' when the scheme changes.
    ...(dev ? ["ws:", "http:"] : []),
  ];

  const scripts = dev
    ? "'self' 'unsafe-inline' 'unsafe-eval'"
    : "'self' 'unsafe-inline'";

  return [
    "default-src 'self'",
    `script-src ${scripts}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connect.join(" ")}`,
    "worker-src 'self' blob:",
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "manifest-src 'self'",
  ].join("; ");
}

function httpOrigin(value: string | undefined): string[] {
  const origin = safeOrigin(value);

  if (
    origin === null ||
    (origin.protocol !== "https:" && origin.protocol !== "http:")
  ) {
    return [];
  }

  return [origin.origin];
}

function webSocketOrigin(value: string | undefined): string[] {
  const origin = safeOrigin(value);

  if (origin === null) {
    return [];
  }

  const protocol = origin.protocol === "https:" ? "wss:" : "ws:";

  return [`${protocol}//${origin.host}`];
}

function peerOrigin(env: CspEnv): string[] {
  // Mirrors the defaults in `env.ts`: PeerJS Cloud when nothing is configured.
  const host = env.NEXT_PUBLIC_PEERJS_HOST?.trim() || "0.peerjs.com";
  const secure = env.NEXT_PUBLIC_PEERJS_SECURE !== "false";
  const port = env.NEXT_PUBLIC_PEERJS_PORT?.trim() || "443";

  return [`${secure ? "wss" : "ws"}://${host}:${port}`];
}

function b2Origins(env: CspEnv, dev: boolean): string[] {
  const exact = httpOrigin(env.B2_ENDPOINT);

  if (exact.length > 0) {
    return exact;
  }

  // A local developer often configures the bucket only in the Convex
  // deployment. Without the exact endpoint, cloud uploads would fail on the
  // preflight in development; production has no such fallback, so a missing
  // value is visible in the console instead of silently widening the policy.
  return dev ? ["https://*.backblazeb2.com"] : [];
}

function safeOrigin(value: string | undefined): URL | null {
  if (value === undefined || value.trim() === "") {
    return null;
  }

  try {
    return new URL(value);
  } catch {
    return null;
  }
}
