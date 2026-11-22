import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";

import { base64UrlToBytes, bytesToBase64Url } from "./bytes";

/**
 * Signed session tokens.
 *
 * The token is the only credential in SameAir: it binds one browser tab to one
 * network space for 12 hours. It is signed by the Vercel route and verified by
 * Convex, so this module must run in both runtimes — no Node APIs, no crypto
 * module. HMAC-SHA256 comes from `@noble/hashes`, which is pure JavaScript.
 *
 * Format:
 *
 *   v1.<base64url(payload)>.<base64url(HMAC-SHA256(secret, "v1." + payload))>
 *   payload = { h, n, iat, exp }
 *
 * `h` is the HMAC space key (never returned as a separate field), `n` the
 * cosmetic name, and `iat`/`exp` are epoch milliseconds.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Bump only with a coordinated change to both signer and verifier. */
export const SESSION_TOKEN_VERSION = "v1";

/** 12 hours, per AGENTS.md section 4.1. */
export const SESSION_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * Upper bound on accepted token length. A real token is ~200 characters; the
 * cap keeps a hostile client from making the verifier decode megabytes.
 */
const MAX_TOKEN_LENGTH = 1024;

const MAX_SPACE_KEY_LENGTH = 128;
const MAX_SPACE_NAME_LENGTH = 64;

export type SessionPayload = {
  /** HMAC space key. Opaque; never rendered or logged. */
  h: string;
  /** Cosmetic space name, e.g. "Quiet Maple". */
  n: string;
  /** Issued at, epoch milliseconds. */
  iat: number;
  /** Expires at, epoch milliseconds. */
  exp: number;
};

export type TokenVerification =
  | { ok: true; payload: SessionPayload }
  | { ok: false; reason: "malformed" | "bad-signature" | "expired" };

const signingInput = (encodedPayload: string) =>
  `${SESSION_TOKEN_VERSION}.${encodedPayload}`;

const signatureOf = (encodedPayload: string, secret: string) =>
  hmac(sha256, utf8ToBytes(secret), utf8ToBytes(signingInput(encodedPayload)));

/**
 * Compare two byte strings without short-circuiting on the first mismatch.
 * The token signature is not a password, but constant-time comparison costs
 * nothing and removes a category of reasoning from the verifier.
 */
function equalInConstantTime(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }

  let difference = 0;

  for (let index = 0; index < a.length; index += 1) {
    difference |= a[index]! ^ b[index]!;
  }

  return difference === 0;
}

/**
 * Sign a session token.
 *
 * Returns the payload alongside the token so the caller can report
 * `expiresAt` without decoding what it just signed.
 */
export function createSessionToken(
  input: { spaceKey: string; spaceName: string; ttlMs?: number },
  secret: string,
  now: number = Date.now(),
): { token: string; payload: SessionPayload } {
  if (!secret) {
    throw new Error("SESSION_SECRET must be set to sign a session token");
  }

  const payload: SessionPayload = {
    h: input.spaceKey,
    n: input.spaceName,
    iat: now,
    exp: now + (input.ttlMs ?? SESSION_TOKEN_TTL_MS),
  };

  const encodedPayload = bytesToBase64Url(
    encoder.encode(JSON.stringify(payload)),
  );
  const signature = bytesToBase64Url(signatureOf(encodedPayload, secret));

  return {
    token: `${signingInput(encodedPayload)}.${signature}`,
    payload,
  };
}

/**
 * Verify a token and return its payload.
 *
 * Never throws: a bad token from an untrusted client is an expected outcome,
 * and the caller maps `reason` to the `UNAUTHORIZED` / `TOKEN_EXPIRED` error
 * codes. Expiry is only reported after the signature checks out, so a forged
 * token cannot masquerade as an expired-but-valid one.
 */
export function verifySessionToken(
  token: string,
  secret: string,
  now: number = Date.now(),
): TokenVerification {
  if (!secret) {
    throw new Error("SESSION_SECRET must be set to verify a session token");
  }

  if (
    typeof token !== "string" ||
    token.length === 0 ||
    token.length > MAX_TOKEN_LENGTH
  ) {
    return { ok: false, reason: "malformed" };
  }

  const segments = token.split(".");

  if (segments.length !== 3) {
    return { ok: false, reason: "malformed" };
  }

  const [version, encodedPayload, encodedSignature] = segments as [
    string,
    string,
    string,
  ];

  // An unknown version means the signer and verifier disagree; treat it as
  // unauthenticated rather than attempting a best-effort parse.
  if (version !== SESSION_TOKEN_VERSION) {
    return { ok: false, reason: "malformed" };
  }

  const providedSignature = base64UrlToBytes(encodedSignature);

  if (!providedSignature) {
    return { ok: false, reason: "malformed" };
  }

  if (
    !equalInConstantTime(providedSignature, signatureOf(encodedPayload, secret))
  ) {
    return { ok: false, reason: "bad-signature" };
  }

  const payload = decodePayload(encodedPayload);

  if (!payload) {
    return { ok: false, reason: "malformed" };
  }

  if (payload.exp <= now) {
    return { ok: false, reason: "expired" };
  }

  return { ok: true, payload };
}

function decodePayload(encodedPayload: string): SessionPayload | null {
  const bytes = base64UrlToBytes(encodedPayload);

  if (!bytes) {
    return null;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const { h, n, iat, exp } = parsed as Record<string, unknown>;

  if (
    typeof h !== "string" ||
    h.length === 0 ||
    h.length > MAX_SPACE_KEY_LENGTH ||
    typeof n !== "string" ||
    n.length === 0 ||
    n.length > MAX_SPACE_NAME_LENGTH ||
    typeof iat !== "number" ||
    typeof exp !== "number" ||
    !Number.isFinite(iat) ||
    !Number.isFinite(exp)
  ) {
    return null;
  }

  return { h, n, iat, exp };
}
