import "server-only";

import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";

import { bytesToBase64Url } from "@/lib/shared/bytes";
import { deriveSpaceName } from "@/lib/shared/names";

/**
 * Network space derivation.
 *
 * The space is a keyed pseudonym of the caller's public IP: the IP is
 * normalized, HMACed with `NETWORK_SALT`, and immediately discarded. Nothing
 * downstream (token payload, database, logs) ever sees the raw address, and
 * the key cannot be reversed into an IP without the salt.
 *
 * Trust model: on Vercel, `x-real-ip` is set by the platform. `x-forwarded-for`
 * is only consulted as a fallback and its first *valid* entry is used, because
 * anything after the first hop can be client-supplied.
 */

/** The subset of `Headers` this module needs, so tests can pass a literal map. */
export type HeaderSource = { get(name: string): string | null };

/** Bumped when the derivation changes, so old and new keys never collide. */
const KEY_VERSION = "v1";

/** Header a development client may send to simulate a different network. */
export const DEV_NETWORK_HEADER = "x-sameair-dev-network";

/**
 * Accept only a short, harmless label. It is hashed, never rendered, so the
 * main goals are bounding length and rejecting anything that looks like it
 * could be smuggled into a log line or a URL.
 */
const DEV_NETWORK_PATTERN = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/;

/** Every localhost context shares one space during development. */
const DEV_IP = "127.0.0.1";

/**
 * Collapse an address to the form used for hashing.
 *
 * - IPv4 is kept verbatim (`203.0.113.7`).
 * - IPv4-mapped IPv6 (`::ffff:203.0.113.7`) is treated as the IPv4 address,
 *   because proxies and dual-stack hosts represent the same client that way.
 * - IPv6 is truncated to its first four hextets (`/64`), with zero compression
 *   and case expanded, so two devices on the same LAN prefix agree.
 * - Ports, brackets, and zone identifiers are stripped.
 *
 * Returns `null` for anything that is not an address, so callers can skip bad
 * `x-forwarded-for` entries instead of hashing garbage.
 */
export function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }

  let value = raw.trim();

  if (!value) {
    return null;
  }

  // "[2001:db8::1]:443" and "[2001:db8::1]"
  if (value.startsWith("[")) {
    const end = value.indexOf("]");

    if (end === -1) {
      return null;
    }

    value = value.slice(1, end);
  } else {
    // "203.0.113.7:51234" -- an IPv4 authority, not an IPv6 address.
    const withPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(value);

    if (withPort) {
      value = withPort[1]!;
    }
  }

  return value.includes(":") ? normalizeIpv6(value) : normalizeIpv4(value);
}

function normalizeIpv4(value: string): string | null {
  const parts = value.split(".");

  if (parts.length !== 4) {
    return null;
  }

  const octets: number[] = [];

  for (const part of parts) {
    // Reject empty parts, signs, whitespace, and leading zeros ("010").
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) {
      return null;
    }

    const octet = Number(part);

    if (octet > 255) {
      return null;
    }

    octets.push(octet);
  }

  return octets.join(".");
}

function normalizeIpv6(value: string): string | null {
  let text = value.toLowerCase();

  // Strip a zone identifier ("fe80::1%eth0"); it is host-local, not part of
  // the address that identifies the network.
  const zone = text.indexOf("%");

  if (zone !== -1) {
    text = text.slice(0, zone);
  }

  // A trailing dotted quad is legal in IPv6 ("::ffff:203.0.113.7") and must be
  // converted to two hextets before splitting on ":".
  if (text.includes(".")) {
    const lastColon = text.lastIndexOf(":");

    if (lastColon === -1) {
      return null;
    }

    const ipv4 = normalizeIpv4(text.slice(lastColon + 1));

    if (!ipv4) {
      return null;
    }

    const [a, b, c, d] = ipv4.split(".").map(Number) as [
      number,
      number,
      number,
      number,
    ];
    const high = ((a << 8) | b).toString(16).padStart(4, "0");
    const low = ((c << 8) | d).toString(16).padStart(4, "0");

    text = `${text.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = text.split("::");

  if (halves.length > 2) {
    return null;
  }

  const compressed = halves.length === 2;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = compressed && halves[1] ? halves[1].split(":") : [];

  if (compressed) {
    // "::" must stand for at least one 16-bit group.
    if (left.length + right.length > 7) {
      return null;
    }
  } else if (left.length !== 8) {
    return null;
  }

  const groups = [
    ...left,
    ...Array<string>(8 - left.length - right.length).fill("0"),
    ...right,
  ];

  const hextets: number[] = [];

  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) {
      return null;
    }

    hextets.push(Number.parseInt(group, 16));
  }

  // IPv4-mapped address: ::ffff:a.b.c.d. Same client as the bare IPv4 form.
  if (
    hextets.slice(0, 5).every((hextet) => hextet === 0) &&
    hextets[5] === 0xffff
  ) {
    const high = hextets[6]!;
    const low = hextets[7]!;

    return [
      (high >> 8) & 0xff,
      high & 0xff,
      (low >> 8) & 0xff,
      low & 0xff,
    ].join(".");
  }

  return hextets
    .slice(0, 4)
    .map((hextet) => hextet.toString(16).padStart(4, "0"))
    .join(":");
}

/**
 * Read the caller's address from trusted proxy headers.
 *
 * In development every localhost context shares one space, so the value is a
 * constant. In production a missing or malformed header yields `null` and the
 * route responds 400 rather than grouping strangers into one space.
 */
export function clientIpFromHeaders(
  headers: HeaderSource,
  options: { isProduction?: boolean } = {},
): string | null {
  const isProduction =
    options.isProduction ?? process.env.NODE_ENV === "production";

  if (!isProduction) {
    return DEV_IP;
  }

  const realIp = normalizeIp(headers.get("x-real-ip"));

  if (realIp) {
    return realIp;
  }

  const forwarded = headers.get("x-forwarded-for");

  if (forwarded) {
    for (const entry of forwarded.split(",")) {
      const normalized = normalizeIp(entry);

      if (normalized) {
        return normalized;
      }
    }
  }

  return null;
}

/**
 * Derive the opaque space key.
 *
 * `base64url(HMAC-SHA256(NETWORK_SALT, "v1:" + normalizedIp))`. The version
 * prefix means a future derivation change produces different keys instead of
 * silently reshuffling existing spaces.
 */
export function deriveSpaceKey(normalizedIp: string, salt: string): string {
  return hashSpaceKey(normalizedIp, salt);
}

/**
 * Derive a key for a simulated network.
 *
 * Development-only: the label is hashed under a `dev:` namespace so it can
 * never collide with a real address (an IPv4 string could otherwise be reused
 * as a label and silently share a space with production traffic).
 */
export function deriveDevSpaceKey(devNetwork: string, salt: string): string {
  return hashSpaceKey(`dev:${devNetwork}`, salt);
}

function hashSpaceKey(input: string, salt: string): string {
  if (!salt) {
    throw new Error("NETWORK_SALT must be set to derive a space key");
  }

  const message = `${KEY_VERSION}:${input}`;
  const digest = hmac(sha256, utf8ToBytes(salt), utf8ToBytes(message));

  return bytesToBase64Url(digest);
}

/** Normalize a dev network label, or `null` if it fails the pattern. */
export function normalizeDevNetwork(
  value: string | null | undefined,
): string | null {
  const trimmed = value?.trim();

  if (!trimmed) {
    return null;
  }

  return DEV_NETWORK_PATTERN.test(trimmed) ? trimmed : null;
}

export type SpaceIdentity = {
  /** Opaque key; only ever inside the signed token. */
  key: string;
  /** Cosmetic name shown in the UI, e.g. "Quiet Maple". */
  name: string;
};

/** Key plus display name, so callers cannot derive one without the other. */
export function deriveSpace(normalizedIp: string, salt: string): SpaceIdentity {
  return spaceFromKey(deriveSpaceKey(normalizedIp, salt));
}

export type SpaceResolution =
  | {
      ok: true;
      space: SpaceIdentity;
      source: "ip" | "dev-network";
    }
  | { ok: false; reason: "missing-client-ip" | "invalid-dev-network" };

/**
 * Resolve the request's space from its headers.
 *
 * `resolveSpace` is the single place that decides between the real network and
 * the development override, so the route handler cannot accidentally honor
 * the override in production: the check is repeated here even if the caller
 * passes `allowDevNetwork: true`.
 */
export function resolveSpace(
  headers: HeaderSource,
  options: {
    salt: string;
    isProduction: boolean;
    /** Effective flag: false unless both the env opt-in and non-production. */
    allowDevNetwork: boolean;
  },
): SpaceResolution {
  const allowDevNetwork = options.allowDevNetwork && !options.isProduction;

  if (allowDevNetwork) {
    const override = headers.get(DEV_NETWORK_HEADER);

    if (override !== null) {
      const devNetwork = normalizeDevNetwork(override);

      if (!devNetwork) {
        return { ok: false, reason: "invalid-dev-network" };
      }

      return {
        ok: true,
        source: "dev-network",
        space: spaceFromKey(deriveDevSpaceKey(devNetwork, options.salt)),
      };
    }
  }

  const ip = clientIpFromHeaders(headers, {
    isProduction: options.isProduction,
  });

  if (!ip) {
    return { ok: false, reason: "missing-client-ip" };
  }

  return { ok: true, source: "ip", space: deriveSpace(ip, options.salt) };
}

function spaceFromKey(key: string): SpaceIdentity {
  return { key, name: deriveSpaceName(key) };
}
