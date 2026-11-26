import "server-only";

/**
 * Origin check for the signing endpoint.
 *
 * `POST /api/session` is the only way to obtain a bearer token, and CORS does
 * not protect it: a cross-site `fetch` with `content-type: application/json`
 * still reaches the server, and a no-cors form post would be limited to
 * `text/plain`. Browsers send `Origin` on every POST, so comparing it to the
 * deployment's configured origin is a cheap way to refuse the request before it
 * spends an HMAC.
 *
 * A missing `Origin` is allowed on purpose: non-browser clients (curl, health
 * probes in tests) omit it, and the token is still bound to the caller's
 * network. Refusing it would add no security, because a browser cannot be made
 * to omit the header.
 */
export function isAllowedOrigin(request: Request, appOrigin: string): boolean {
  const origin = request.headers.get("origin");

  return origin === null || origin === appOrigin;
}
