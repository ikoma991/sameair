/**
 * Client-supplied identity validation, shared by the route handler and Convex.
 *
 * Isomorphic on purpose: `convex/session.ts` inlines this module at push time,
 * so it must stay free of Node APIs, Zod, React, and Convex dependencies.
 *
 * These checks are anti-abuse heuristics, not a security boundary. A caller
 * can always rotate a `deviceId`; the token is what authorizes a space.
 */

/** RFC 4122 shape, case-insensitive. Generated with `crypto.randomUUID()`. */
export const DEVICE_ID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Matches `crypto.randomUUID()` and `nanoid`, the two client generators. */
export const TAB_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * PeerJS ids are the same alphabet: a client-chosen id, or one from the
 * signaling server's own generator. `peerId` is not a credential — the P2P
 * token authorizes a transfer — so shape validation is enough here.
 */
export const PEER_ID_REGEX = TAB_ID_REGEX;

export const MAX_LABEL_LENGTH = 64;

/** Control characters would render as invisible noise or split log lines. */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export function isValidDeviceId(value: string): boolean {
  return DEVICE_ID_REGEX.test(value);
}

export function isValidTabId(value: string): boolean {
  return TAB_ID_REGEX.test(value);
}

export function isValidPeerId(value: string): boolean {
  return PEER_ID_REGEX.test(value);
}

/**
 * Trim and validate a device label, returning `null` when it is unusable.
 *
 * Returning the normalized value keeps the client and the backend writing the
 * same string to `devices.label`.
 */
export function normalizeLabel(value: string): string | null {
  const label = value.trim();

  if (
    label.length === 0 ||
    label.length > MAX_LABEL_LENGTH ||
    CONTROL_CHARACTERS.test(label)
  ) {
    return null;
  }

  return label;
}
