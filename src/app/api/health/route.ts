/**
 * Liveness probe: confirms the app is deployed and serving, and gives clients
 * (or uptime checks) a reference clock. Deliberately touches no environment,
 * no database, and no Convex deployment.
 *
 * Route handlers are dynamic by default in this Next.js version, so `Date.now()`
 * is evaluated per request rather than baked into a build artifact.
 */
export function GET() {
  return Response.json(
    { ok: true, now: Date.now() },
    {
      headers: {
        // Never let a CDN or browser serve a stale timestamp.
        "Cache-Control": "no-store",
      },
    },
  );
}
