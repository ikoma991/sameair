import { getEnv } from "@/lib/server/env";
import { resolveSpace } from "@/lib/server/network";
import { isAllowedOrigin } from "@/lib/server/security";
import { signSessionToken } from "@/lib/server/token";
import type { ErrorCode } from "@/lib/shared/errors";
import { sessionRequestSchema } from "@/lib/shared/schemas";

/**
 * `POST /api/session` -- the only Vercel endpoint in normal use.
 *
 * It derives the network space from the request's public IP, signs a
 * 12-hour token bound to that space, and returns the cosmetic name. No
 * database access, no Convex call: a hit is one HMAC. The raw IP is used for
 * that HMAC and discarded; it is never stored, logged, or returned.
 */

const NO_STORE = { "Cache-Control": "no-store" } as const;

/** Error body matches the shared `AppError` shape the client already parses. */
function problem(status: number, code: ErrorCode, message: string): Response {
  return Response.json({ code, message }, { status, headers: NO_STORE });
}

export async function POST(request: Request): Promise<Response> {
  // Fail loudly on a misconfigured deployment instead of signing with an empty
  // secret. The thrown message lists variable names, never values.
  const env = getEnv();
  const isProduction = process.env.NODE_ENV === "production";

  // Refuse a cross-site post before any work: the token is a bearer
  // credential, and only this app's own origin needs to mint one.
  if (!isAllowedOrigin(request, env.APP_ORIGIN)) {
    return problem(403, "UNAUTHORIZED", "Origin not allowed.");
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return problem(400, "VALIDATION", "Request body must be valid JSON.");
  }

  const parsed = sessionRequestSchema.safeParse(body);

  if (!parsed.success) {
    return problem(
      400,
      "VALIDATION",
      "Expected a JSON body with `deviceId` (UUID) and `label` (1-64 characters).",
    );
  }

  const resolution = resolveSpace(request.headers, {
    salt: env.NETWORK_SALT,
    isProduction,
    // Defense in depth: resolveSpace also refuses the override in production.
    allowDevNetwork: !isProduction && env.DEV_NETWORK_OVERRIDE,
  });

  if (!resolution.ok) {
    return problem(
      400,
      "VALIDATION",
      resolution.reason === "invalid-dev-network"
        ? "Invalid x-sameair-dev-network header."
        : "Could not determine your network. Try again from Wi-Fi or mobile data.",
    );
  }

  const { token, expiresAt } = signSessionToken(resolution.space);

  // The space key stays inside the signed token: it is not returned as a
  // separate field, and it never appears in a URL or the DOM.
  return Response.json(
    { token, space: { name: resolution.space.name }, expiresAt },
    { headers: NO_STORE },
  );
}
