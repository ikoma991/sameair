/**
 * This tab's PeerJS id.
 *
 * Generated locally rather than taken from the signaling server so the id is
 * known before the socket exists: a file reservation records it, and the
 * transfer phase later connects with the very same id. PeerJS accepts a caller
 * chosen id, so nothing has to be re-registered when the connection opens.
 *
 * Memory only, and one id per tab: a duplicated tab must not answer as the
 * original, or two receivers would both be routed to whichever socket won.
 *
 * The alphabet is deliberately tiny — lowercase letters and digits — because
 * signaling servers are inconsistent about punctuation in ids.
 */

const PEER_ID_PREFIX = "sameair";

let cached: string | null = null;

export function getPeerId(): string {
  cached ??= `${PEER_ID_PREFIX}${randomSuffix(20)}`;

  return cached;
}

/** Test seam: forget the cached id without adding a reset path to the app. */
export function resetPeerId(): void {
  cached = null;
}

function randomSuffix(length: number): string {
  const bytes = new Uint8Array(Math.ceil(length / 2));

  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    // Only reachable on an ancient engine; uniqueness still matters more than
    // cryptographic quality here.
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }

  let suffix = "";

  for (const byte of bytes) {
    suffix += byte.toString(16).padStart(2, "0");
  }

  return suffix.slice(0, length);
}
