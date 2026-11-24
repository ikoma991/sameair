/**
 * Server-clock correction.
 *
 * `presence.heartbeat` returns the server's clock; the difference is kept in a
 * module-level value so every countdown agrees even when the device's clock is
 * wrong by minutes. It is not React state on purpose: the offset changes on
 * each heartbeat, and re-rendering the whole board for it would be wasteful.
 * `useNow` reads it on every tick, so a correction lands within a second.
 */

let offsetMs = 0;

export function setClockOffset(ms: number): void {
  if (Number.isFinite(ms)) {
    offsetMs = ms;
  }
}

export function getClockOffset(): number {
  return offsetMs;
}

/** Current time in the server's frame of reference. */
export function serverNow(): number {
  return Date.now() + offsetMs;
}
