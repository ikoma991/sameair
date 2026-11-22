/**
 * Base64url helpers shared by the token code and the space-key derivation.
 *
 * Isomorphic on purpose: `convex/lib/token.ts` inlines this module at push
 * time, and the Convex runtime has no `Buffer`. It also avoids `btoa`, which
 * is not available in every runtime the backend code can run in.
 *
 * Base64url (RFC 4648 section 5) uses `-` and `_` instead of `+` and `/` and
 * omits padding, so the result is safe in URLs, headers, and signed payloads.
 */

const ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const LOOKUP: Record<string, number> = Object.fromEntries(
  Array.from(ALPHABET, (character, index) => [character, index]),
);

export function bytesToBase64Url(bytes: Uint8Array): string {
  let output = "";

  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]!;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const chunk = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);

    output += ALPHABET[(chunk >> 18) & 63];
    output += ALPHABET[(chunk >> 12) & 63];

    if (second !== undefined) {
      output += ALPHABET[(chunk >> 6) & 63];
    }

    if (third !== undefined) {
      output += ALPHABET[chunk & 63];
    }
  }

  return output;
}

/**
 * Decode base64url. Returns `null` on any malformed input instead of throwing:
 * this decodes attacker-supplied token payloads, and a bad payload should be
 * an `UNAUTHORIZED` error, not an unhandled exception.
 */
export function base64UrlToBytes(value: string): Uint8Array | null {
  // Reject padding and stray characters. A 1-character remainder is not a
  // valid base64 length (a 6-bit fragment cannot encode a whole byte).
  if (value.length % 4 === 1) {
    return null;
  }

  const bytes = new Uint8Array(Math.floor((value.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let offset = 0;

  for (const character of value) {
    const digit = LOOKUP[character];

    if (digit === undefined) {
      return null;
    }

    buffer = (buffer << 6) | digit;
    bits += 6;

    if (bits >= 8) {
      bits -= 8;
      bytes[offset++] = (buffer >> bits) & 0xff;
      // Keep only the unconsumed bits so the accumulator cannot grow.
      buffer &= (1 << bits) - 1;
    }
  }

  return bytes;
}
