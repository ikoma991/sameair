import { base64UrlToBytes } from "./bytes";

/**
 * Deterministic cosmetic names for network spaces.
 *
 * The name is derived from the space key, never from an IP: two devices on the
 * same network compute the same name without the server storing anything
 * readable, and the name leaks nothing about the network.
 *
 * Isomorphic: the Vercel route signs the token (with the name in its payload)
 * and Convex reads it back, so this module must not touch Node APIs.
 */

const ADJECTIVES = [
  "Amber",
  "Birch",
  "Bright",
  "Calm",
  "Cozy",
  "Crisp",
  "Golden",
  "Gentle",
  "Hidden",
  "Honey",
  "Jade",
  "Lucky",
  "Mellow",
  "Misty",
  "Nimble",
  "Olive",
  "Opal",
  "Peach",
  "Placid",
  "Polar",
  "Quiet",
  "Rapid",
  "Rosy",
  "Ruby",
  "Rustic",
  "Sandy",
  "Silky",
  "Silver",
  "Soft",
  "Solar",
  "Steady",
  "Sunny",
  "Swift",
  "Tidy",
  "Velvet",
  "Violet",
  "Warm",
  "Willow",
  "Windy",
  "Zesty",
] as const;

const NOUNS = [
  "Aspen",
  "Brook",
  "Canyon",
  "Cedar",
  "Clover",
  "Cloud",
  "Comet",
  "Creek",
  "Dawn",
  "Dusk",
  "Ember",
  "Fern",
  "Frost",
  "Garden",
  "Glade",
  "Grove",
  "Harbor",
  "Island",
  "Lagoon",
  "Lake",
  "Lantern",
  "Maple",
  "Marsh",
  "Meadow",
  "Orchard",
  "Pebble",
  "Pine",
  "Prairie",
  "Reef",
  "Ridge",
  "River",
  "Shore",
  "Spring",
  "Stone",
  "Summit",
  "Trail",
  "Valley",
  "Willow",
  "Woods",
  "Zephyr",
] as const;

export const SPACE_NAME_WORDS = { adjectives: ADJECTIVES, nouns: NOUNS };

/** Index into a list from one byte, kept as a named helper for testability. */
function pick(words: readonly string[], byte: number): string {
  return words[byte % words.length]!;
}

/**
 * Map a space key to a stable name such as "Quiet Maple".
 *
 * The key is a base64url HMAC digest, which decodes to 32 high-entropy bytes.
 * Two different bytes select the adjective and the noun, giving 1,600
 * combinations; collisions are possible and harmless (the name is cosmetic).
 */
export function deriveSpaceName(spaceKey: string): string {
  const bytes = base64UrlToBytes(spaceKey);

  // A malformed key should not throw in a rendering path, and still ought to
  // produce a stable name. Fall back to a cheap hash of the characters.
  const first = bytes?.[0] ?? cheapHash(spaceKey, 0);
  const second = bytes?.[1] ?? cheapHash(spaceKey, 1);

  return `${pick(ADJECTIVES, first)} ${pick(NOUNS, second)}`;
}

function cheapHash(value: string, salt: number): number {
  let hash = 2166136261 ^ salt;

  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return (hash >>> 24) & 0xff;
}
