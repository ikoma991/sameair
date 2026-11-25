import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";

// Relative paths on purpose: the Convex bundler does not resolve the `@/` alias.
import { bytesToBase64Url } from "../../src/lib/shared/bytes";

import { getConvexEnv } from "./env";

/**
 * The first-message token a receiver must present before the sender streams
 * bytes over a WebRTC data channel.
 *
 * It is an HMAC of the item id, computed server-side and handed to the sender
 * at reservation time. The receiver does not get to compute it: it asks
 * `files.downloadInfo`, which only answers for its own space. That is enough to
 * stop a random peer who guesses a PeerJS id from pulling a file.
 *
 * It is not a confidentiality mechanism — WebRTC is already DTLS-encrypted —
 * and it is not per-receiver: every device in the space gets the same value for
 * the same item.
 *
 * Returns `null` when the deployment has no P2P secret, so a direct upload
 * still works as a reservation and the client learns that the fast path is
 * unavailable rather than being handed an unverifiable token.
 */
export function mintP2pToken(itemId: string): string | null {
  const secret = getConvexEnv().p2pTokenSecret;

  if (secret === null) {
    return null;
  }

  const mac = hmac(sha256, utf8ToBytes(secret), utf8ToBytes(itemId));

  return bytesToBase64Url(mac);
}
