import "server-only";

/**
 * Origin check for the signing endpoint.
 *
 * `POST /api/session` is the only way to obtain a bearer token, and CORS does
 * not protect it: a cross-site `fetch` with `content-type: application/json`
 * still reaches the server, and a no-cors form post would be limited to
 * `text/plain`. Browsers send `Origin` on every POST, so comparing it to the
 * deployment's configured origin is a cheap way to refuse the request before it
 * spends an HMAC. The origin the browser actually loaded the page from is
 * accepted too, because the same deployment answers on several hostnames (a
 * LAN address in development, a preview URL); see `isAllowedOrigin`.
 *
 * A missing `Origin` is allowed on purpose: non-browser clients (curl, health
 * probes in tests) omit it, and the token is still bound to the caller's
 * network. Refusing it would add no security, because a browser cannot be made
 * to omit the header.
 */
export function isAllowedOrigin(request: Request, appOrigin: string): boolean {
  const origin = request.headers.get("origin");

  if (origin === null || origin === appOrigin) {
    return true;
  }

  // The app is also reachable at hostnames the browser used to load it: the
  // development server on `http://192.168.x.x:3000` (a phone on the same
  // LAN), a Vercel preview URL, or a custom domain in front of the
  // deployment. Those pages send their own origin, and refusing them makes
  // the board unreachable from the very devices the product exists for.
  //
  // A browser sets both `Origin` and the request host from the page it is on,
  // so a cross-site post still arrives with a foreign `Origin` and is refused.
  //
  // The host headers are used rather than `request.url`: Next.js reports its
  // configured origin there (`http://localhost:3000`) even when the request
  // arrived on a LAN address or preview host.
  return isSameOrigin(origin, request.headers);
}

function isSameOrigin(
  origin: string,
  headers: { get(name: string): string | null },
): boolean {
  let url: URL;

  try {
    url = new URL(origin);
  } catch {
    return false;
  }

  const host =
    firstHeaderValue(headers.get("x-forwarded-host")) ??
    firstHeaderValue(headers.get("host"));

  if (host === null || url.host !== host) {
    return false;
  }

  const proto = firstHeaderValue(headers.get("x-forwarded-proto"));

  return proto === null || proto === url.protocol.slice(0, -1);
}

function firstHeaderValue(value: string | null): string | null {
  const first = value?.split(",")[0]?.trim();

  return first ? first : null;
}
