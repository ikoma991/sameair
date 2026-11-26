/**
 * Corrupt a session token so its signature no longer verifies.
 *
 * Flipping the *last* base64url character is not reliable: the final character
 * of a 32-byte HMAC carries only four significant bits, so two different
 * characters can decode to the same byte and the "forged" token still verifies.
 * The first character maps to the high bits of the first byte, so changing it
 * always changes the decoded signature.
 */
export function forgeSignature(token: string): string {
  const parts = token.split(".");
  const signature = parts[2];

  if (parts.length !== 3 || signature === undefined || signature.length === 0) {
    throw new Error("Expected a v1.<payload>.<signature> session token.");
  }

  parts[2] = `${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;

  return parts.join(".");
}
