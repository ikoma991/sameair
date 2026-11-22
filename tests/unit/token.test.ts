import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it, vi } from "vitest";

import {
  createSessionToken,
  SESSION_TOKEN_TTL_MS,
  SESSION_TOKEN_VERSION,
  verifySessionToken,
} from "../../src/lib/shared/token";
import { bytesToBase64Url } from "../../src/lib/shared/bytes";

const SECRET = "s".repeat(32);
const NOW = 1_760_000_000_000;
const SPACE = { spaceKey: "k".repeat(43), spaceName: "Quiet Maple" };

const sign = (now: number = NOW) => createSessionToken(SPACE, SECRET, now);

/** Build a correctly signed token around an arbitrary payload string. */
function signRaw(payloadJson: string): string {
  const encodedPayload = bytesToBase64Url(utf8ToBytes(payloadJson));
  const signature = hmac(
    sha256,
    utf8ToBytes(SECRET),
    utf8ToBytes(`${SESSION_TOKEN_VERSION}.${encodedPayload}`),
  );

  return `${SESSION_TOKEN_VERSION}.${encodedPayload}.${bytesToBase64Url(signature)}`;
}

describe("createSessionToken", () => {
  it("round-trips the space identity and lifetime", () => {
    const { token, payload } = sign();
    const verified = verifySessionToken(token, SECRET, NOW + 1);

    expect(verified).toEqual({
      ok: true,
      payload: {
        h: SPACE.spaceKey,
        n: SPACE.spaceName,
        iat: NOW,
        exp: NOW + SESSION_TOKEN_TTL_MS,
      },
    });
    expect(payload.exp).toBe(NOW + 12 * 60 * 60 * 1000);
  });

  it("emits three base64url segments prefixed with the version", () => {
    const { token } = sign();

    expect(token.split(".")).toHaveLength(3);
    expect(token.startsWith(`${SESSION_TOKEN_VERSION}.`)).toBe(true);
    expect(token).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(token).not.toContain("=");
    expect(token).not.toContain("+");
    expect(token).not.toContain("/");
  });

  it("is deterministic for the same payload, secret, and time", () => {
    expect(sign().token).toBe(sign().token);
  });

  it("changes when the space changes", () => {
    const other = createSessionToken(
      { spaceKey: "z".repeat(43), spaceName: "Quiet Maple" },
      SECRET,
      NOW,
    );

    expect(other.token).not.toBe(sign().token);
  });

  it("refuses to sign without a secret", () => {
    expect(() => createSessionToken(SPACE, "", NOW)).toThrow("SESSION_SECRET");
  });
});

describe("verifySessionToken", () => {
  it("accepts a token one millisecond before expiry", () => {
    const { token } = sign();

    expect(
      verifySessionToken(token, SECRET, NOW + SESSION_TOKEN_TTL_MS - 1),
    ).toMatchObject({
      ok: true,
    });
  });

  it("reports an expired token separately from a forged one", () => {
    const { token } = sign();

    expect(
      verifySessionToken(token, SECRET, NOW + SESSION_TOKEN_TTL_MS),
    ).toEqual({
      ok: false,
      reason: "expired",
    });
    expect(
      verifySessionToken(token, SECRET, NOW + SESSION_TOKEN_TTL_MS * 2),
    ).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("rejects a tampered payload", () => {
    const { token } = sign();
    const [version, , signature] = token.split(".");
    const forgedPayload = bytesToBase64Url(
      utf8ToBytes(
        JSON.stringify({
          h: "x".repeat(43),
          n: SPACE.spaceName,
          iat: NOW,
          exp: NOW + SESSION_TOKEN_TTL_MS,
        }),
      ),
    );

    expect(
      verifySessionToken(
        `${version}.${forgedPayload}.${signature}`,
        SECRET,
        NOW + 1,
      ),
    ).toEqual({ ok: false, reason: "bad-signature" });
  });

  it("rejects a tampered signature", () => {
    const { token } = sign();
    const [version, payload] = token.split(".");
    const forgedSignature = bytesToBase64Url(new Uint8Array(32));

    expect(
      verifySessionToken(
        `${version}.${payload}.${forgedSignature}`,
        SECRET,
        NOW + 1,
      ),
    ).toEqual({ ok: false, reason: "bad-signature" });
  });

  it("rejects a token signed with another secret", () => {
    const { token } = createSessionToken(SPACE, `${SECRET}-other`, NOW);

    expect(verifySessionToken(token, SECRET, NOW + 1)).toEqual({
      ok: false,
      reason: "bad-signature",
    });
  });

  it("rejects an unsupported version before checking the signature", () => {
    const { token } = sign();
    const rest = token.slice(2);

    expect(verifySessionToken(`v2.${rest}`, SECRET, NOW + 1)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it.each([
    "",
    "v1",
    "v1.payload",
    "not-a-token",
    "v1.!!!!.!!!!",
    `v1.${"A".repeat(2000)}.AAAA`,
  ])("rejects malformed token %j", (token) => {
    expect(verifySessionToken(token, SECRET, NOW + 1)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("rejects an empty payload segment as a bad signature", () => {
    expect(verifySessionToken("v1..AAAA", SECRET, NOW + 1)).toEqual({
      ok: false,
      reason: "bad-signature",
    });
  });

  it("rejects non-string input instead of throwing", () => {
    for (const value of [null, undefined, 42, {}, []]) {
      expect(
        verifySessionToken(value as unknown as string, SECRET, NOW + 1),
      ).toEqual({ ok: false, reason: "malformed" });
    }
  });

  it("rejects a correctly signed token whose payload is not JSON", () => {
    expect(verifySessionToken(signRaw("not json"), SECRET, NOW + 1)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("rejects correctly signed payloads with the wrong shape", () => {
    const cases = [
      { h: SPACE.spaceKey, n: SPACE.spaceName, iat: NOW }, // missing exp
      { h: "", n: SPACE.spaceName, iat: NOW, exp: NOW + 1 },
      { h: SPACE.spaceKey, n: "", iat: NOW, exp: NOW + 1 },
      { h: SPACE.spaceKey, n: SPACE.spaceName, iat: "now", exp: NOW + 1 },
      { h: SPACE.spaceKey, n: SPACE.spaceName, iat: NOW, exp: "later" },
      { h: SPACE.spaceKey, n: SPACE.spaceName, iat: NOW, exp: Infinity },
      [SPACE.spaceKey, SPACE.spaceName, NOW, NOW + 1],
      null,
    ];

    for (const payload of cases) {
      expect(
        verifySessionToken(signRaw(JSON.stringify(payload)), SECRET, NOW + 1),
      ).toEqual({ ok: false, reason: "malformed" });
    }
  });

  it("refuses to verify without a secret", () => {
    const { token } = sign();

    expect(() => verifySessionToken(token, "", NOW)).toThrow("SESSION_SECRET");
  });
});

describe("signSessionToken (server wrapper)", () => {
  it("signs with SESSION_SECRET from the validated environment", async () => {
    vi.resetModules();
    vi.doMock("server-only", () => ({}));
    vi.doMock("../../src/lib/server/env", () => ({
      getEnv: () => ({ SESSION_SECRET: SECRET }),
    }));

    const { signSessionToken } = await import("../../src/lib/server/token");
    const signed = signSessionToken(
      { key: SPACE.spaceKey, name: SPACE.spaceName },
      NOW,
    );

    expect(signed.expiresAt).toBe(NOW + SESSION_TOKEN_TTL_MS);
    expect(verifySessionToken(signed.token, SECRET, NOW + 1)).toMatchObject({
      ok: true,
    });

    vi.doUnmock("../../src/lib/server/env");
    vi.doUnmock("server-only");
    vi.resetModules();
  });
});
