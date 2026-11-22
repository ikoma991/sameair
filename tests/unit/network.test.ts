import { describe, expect, it, vi } from "vitest";

// `network.ts` starts with `import "server-only"`, which throws outside a
// React Server Component. The logic under test is environment-independent.
vi.mock("server-only", () => ({}));

import {
  clientIpFromHeaders,
  deriveDevSpaceKey,
  deriveSpace,
  deriveSpaceKey,
  DEV_NETWORK_HEADER,
  normalizeDevNetwork,
  normalizeIp,
  resolveSpace,
  type HeaderSource,
} from "../../src/lib/server/network";
import { SPACE_NAME_WORDS } from "../../src/lib/shared/names";

const headers = (values: Record<string, string>): HeaderSource => ({
  get: (name) => values[name.toLowerCase()] ?? null,
});

const SALT = "test-salt-that-is-at-least-32-characters";

describe("normalizeIp", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    ["  203.0.113.7  ", "203.0.113.7"],
    ["203.0.113.7:51234", "203.0.113.7"],
    ["0.0.0.0", "0.0.0.0"],
  ])("normalizes IPv4 %s to %s", (input, expected) => {
    expect(normalizeIp(input)).toBe(expected);
  });

  it("treats an IPv4-mapped IPv6 address as the IPv4 address", () => {
    expect(normalizeIp("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(normalizeIp("::FFFF:203.0.113.7")).toBe("203.0.113.7");
  });

  it("collapses IPv6 to its /64 prefix", () => {
    expect(normalizeIp("2001:DB8::1")).toBe("2001:0db8:0000:0000");
    expect(normalizeIp("2001:db8:0:1:aaaa:bbbb:cccc:dddd")).toBe(
      "2001:0db8:0000:0001",
    );
    expect(normalizeIp("::1")).toBe("0000:0000:0000:0000");
  });

  it("strips brackets, ports, and zone identifiers", () => {
    expect(normalizeIp("[2001:db8::1]:443")).toBe("2001:0db8:0000:0000");
    expect(normalizeIp("[2001:db8::1]")).toBe("2001:0db8:0000:0000");
    expect(normalizeIp("fe80::1%eth0")).toBe("fe80:0000:0000:0000");
  });

  it("handles an embedded dotted quad inside IPv6", () => {
    expect(normalizeIp("2001:db8::192.0.2.1")).toBe("2001:0db8:0000:0000");
  });

  it.each([
    "",
    "   ",
    "unknown",
    "203.0.113",
    "203.0.113.7.5",
    "203.0.113.256",
    "010.0.0.1",
    "-1.0.0.1",
    "1:2:3:4:5:6:7:8:9",
    "12345::1",
    ":::",
    "1.2.3.4:not-a-port",
    "[2001:db8::1",
  ])("rejects %j", (input) => {
    expect(normalizeIp(input)).toBeNull();
  });

  it("treats nullish input as absent", () => {
    expect(normalizeIp(null)).toBeNull();
    expect(normalizeIp(undefined)).toBeNull();
  });
});

describe("clientIpFromHeaders", () => {
  it("prefers x-real-ip from the platform proxy", () => {
    const source = headers({
      "x-real-ip": "203.0.113.9",
      "x-forwarded-for": "198.51.100.4, 10.0.0.1",
    });

    expect(clientIpFromHeaders(source, { isProduction: true })).toBe(
      "203.0.113.9",
    );
  });

  it("falls back to the first valid x-forwarded-for entry", () => {
    const source = headers({ "x-forwarded-for": "198.51.100.4, 10.0.0.1" });

    expect(clientIpFromHeaders(source, { isProduction: true })).toBe(
      "198.51.100.4",
    );
  });

  it("skips malformed forwarded entries", () => {
    const source = headers({
      "x-forwarded-for": "unknown, , 198.51.100.4, 10.0.0.1",
    });

    expect(clientIpFromHeaders(source, { isProduction: true })).toBe(
      "198.51.100.4",
    );
  });

  it("ignores a malformed x-real-ip in favor of x-forwarded-for", () => {
    const source = headers({
      "x-real-ip": "unknown",
      "x-forwarded-for": "198.51.100.4",
    });

    expect(clientIpFromHeaders(source, { isProduction: true })).toBe(
      "198.51.100.4",
    );
  });

  it("returns null in production when no trusted header is usable", () => {
    expect(clientIpFromHeaders(headers({}), { isProduction: true })).toBeNull();
  });

  it("shares one space across localhost during development", () => {
    const source = headers({ "x-real-ip": "203.0.113.9" });

    expect(clientIpFromHeaders(source, { isProduction: false })).toBe(
      "127.0.0.1",
    );
  });
});

describe("deriveSpaceKey", () => {
  it("returns a 43-character base64url digest", () => {
    const key = deriveSpaceKey("203.0.113.7", SALT);

    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("is deterministic for the same address and salt", () => {
    expect(deriveSpaceKey("203.0.113.7", SALT)).toBe(
      deriveSpaceKey("203.0.113.7", SALT),
    );
  });

  it("separates addresses and salts", () => {
    const key = deriveSpaceKey("203.0.113.7", SALT);

    expect(deriveSpaceKey("203.0.113.8", SALT)).not.toBe(key);
    expect(deriveSpaceKey("203.0.113.7", `${SALT}-other`)).not.toBe(key);
  });

  it("agrees for two hosts inside the same IPv6 /64", () => {
    const first = normalizeIp("2001:db8:0:1::1");
    const second = normalizeIp("2001:db8:0:1:ffff::2");

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(deriveSpaceKey(first!, SALT)).toBe(deriveSpaceKey(second!, SALT));
  });

  it("refuses to hash with an empty salt", () => {
    expect(() => deriveSpaceKey("203.0.113.7", "")).toThrow("NETWORK_SALT");
  });
});

describe("deriveSpace", () => {
  const space = deriveSpace("203.0.113.7", SALT);

  it("returns the key and a cosmetic name", () => {
    expect(space.key).toBe(deriveSpaceKey("203.0.113.7", SALT));
    expect(space.name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
  });

  it("picks the name from the shared word lists", () => {
    const [adjective, noun] = space.name.split(" ");

    expect(SPACE_NAME_WORDS.adjectives).toContain(adjective);
    expect(SPACE_NAME_WORDS.nouns).toContain(noun);
  });

  it("is stable across calls", () => {
    expect(deriveSpace("203.0.113.7", SALT)).toEqual(space);
  });
});

describe("normalizeDevNetwork", () => {
  it.each(["laptop", "phone", "e2e-a", "a", "a".repeat(64), "  laptop  "])(
    "accepts %j",
    (value) => {
      expect(normalizeDevNetwork(value)).toBe(value.trim());
    },
  );

  it.each(["", "   ", null, undefined])("treats %j as absent", (value) => {
    expect(normalizeDevNetwork(value)).toBeNull();
  });

  it.each([
    "Laptop",
    "-laptop",
    "laptop-",
    "laptop phone",
    "laptop/../phone",
    "a".repeat(65),
  ])("rejects %j", (value) => {
    expect(normalizeDevNetwork(value)).toBeNull();
  });
});

describe("resolveSpace", () => {
  const production = { salt: SALT, isProduction: true, allowDevNetwork: false };

  it("uses the derived IP space in production", () => {
    const result = resolveSpace(
      headers({ "x-real-ip": "203.0.113.9" }),
      production,
    );

    expect(result).toEqual({
      ok: true,
      source: "ip",
      space: deriveSpace("203.0.113.9", SALT),
    });
  });

  it("reports a missing address in production", () => {
    expect(resolveSpace(headers({}), production)).toEqual({
      ok: false,
      reason: "missing-client-ip",
    });
  });

  it("honors the dev override outside production", () => {
    const result = resolveSpace(headers({ [DEV_NETWORK_HEADER]: "laptop" }), {
      salt: SALT,
      isProduction: false,
      allowDevNetwork: true,
    });

    expect(result.ok).toBe(true);
    expect(result.ok && result.source).toBe("dev-network");
    expect(result.ok && result.space.key).toBe(
      deriveDevSpaceKey("laptop", SALT),
    );
  });

  it("gives different dev networks different spaces", () => {
    const laptop = resolveSpace(headers({ [DEV_NETWORK_HEADER]: "laptop" }), {
      salt: SALT,
      isProduction: false,
      allowDevNetwork: true,
    });
    const phone = resolveSpace(headers({ [DEV_NETWORK_HEADER]: "phone" }), {
      salt: SALT,
      isProduction: false,
      allowDevNetwork: true,
    });

    expect(laptop.ok && phone.ok).toBe(true);
    expect(laptop.ok && phone.ok && laptop.space.key).not.toBe(
      phone.ok && laptop.ok && phone.space.key,
    );
  });

  it("keeps the dev namespace separate from an identical IPv4 string", () => {
    const viaIp = deriveSpace("203.0.113.9", SALT);
    const viaLabel = deriveDevSpaceKey("203.0.113.9", SALT);

    expect(viaLabel).not.toBe(viaIp.key);
  });

  it("ignores the dev header when the override is disabled", () => {
    const result = resolveSpace(headers({ [DEV_NETWORK_HEADER]: "laptop" }), {
      salt: SALT,
      isProduction: false,
      allowDevNetwork: false,
    });

    expect(result).toEqual({
      ok: true,
      source: "ip",
      space: deriveSpace("127.0.0.1", SALT),
    });
  });

  it("ignores the dev header in production even when asked to allow it", () => {
    const result = resolveSpace(
      headers({
        [DEV_NETWORK_HEADER]: "laptop",
        "x-real-ip": "203.0.113.9",
      }),
      { salt: SALT, isProduction: true, allowDevNetwork: true },
    );

    expect(result).toEqual({
      ok: true,
      source: "ip",
      space: deriveSpace("203.0.113.9", SALT),
    });
  });

  it("rejects a malformed dev header instead of falling back to the IP", () => {
    expect(
      resolveSpace(headers({ [DEV_NETWORK_HEADER]: "not a network!" }), {
        salt: SALT,
        isProduction: false,
        allowDevNetwork: true,
      }),
    ).toEqual({ ok: false, reason: "invalid-dev-network" });
  });
});
