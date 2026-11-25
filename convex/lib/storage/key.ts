// Relative path on purpose: the Convex bundler does not resolve the `@/` alias.
import { sanitizeFileName } from "../sanitize";

/**
 * Object keys and download headers.
 *
 * Keys are generated here and never accepted from a client: a caller-supplied
 * key could escape the prefix, address another network's file, or overwrite an
 * existing object. `items/<item>/<suffix>-<name>` keeps every object inside one
 * prefix, makes the owning item obvious in the B2 console, and survives the
 * sanitizer collapsing a hostile name.
 */

/** Convex ids are lowercase alphanumerics; the slack is for future formats. */
const ITEM_ID = /^[A-Za-z0-9]{8,64}$/;

/** 32 hex characters of randomness by default; accept 16–64. */
const SUFFIX = /^[a-z0-9]{16,64}$/;

export function objectKey(
  itemId: string,
  suffix: string,
  fileName: string,
): string {
  if (!ITEM_ID.test(itemId)) {
    throw new Error("Object keys are only built for Convex item ids.");
  }

  if (!SUFFIX.test(suffix)) {
    throw new Error("Object key suffixes must be 16-64 lowercase hex chars.");
  }

  // The sanitizer already dropped separators, control characters, and trailing
  // dots; running it again here means a caller cannot forget.
  return `items/${itemId}/${suffix}-${sanitizeFileName(fileName)}`;
}

/**
 * Random suffix for a key.
 *
 * The item id is what makes a key unguessable — this suffix only stops two
 * names in the same slot from colliding if a key is ever reused. So a
 * non-cryptographic fallback is acceptable on a runtime without Web Crypto,
 * and it is never used as a credential.
 */
export function randomKeySuffix(bytes = 16): string {
  const buffer = new Uint8Array(bytes);

  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(buffer);
  } else {
    for (let index = 0; index < buffer.length; index += 1) {
      buffer[index] = Math.floor(Math.random() * 256);
    }
  }

  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/**
 * `Content-Disposition` for a stored object.
 *
 * Files are downloads, not documents to render: an HTML or SVG upload shown
 * inline would run with the storage origin, and `nosniff` alone does not stop
 * a browser from rendering a type it was told about. The header is written at
 * upload time and replayed by the bucket on every GET, so the browser saves
 * the file instead of displaying it.
 *
 * The plain `filename` is an ASCII fallback for clients that do not understand
 * RFC 5987; `filename*` carries the real name, UTF-8 and percent-encoded.
 */
export function contentDisposition(fileName: string): string {
  const ascii = fileName
    .replace(/[^\x20-\x7e]/g, "_")
    // A quote or backslash would end the quoted string early.
    .replace(/["\\]/g, "_");

  const encoded = encodeURIComponent(fileName).replace(
    // RFC 5987 attr-char excludes these, and encodeURIComponent leaves them.
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
