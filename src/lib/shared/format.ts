/**
 * Human-readable sizes and times.
 *
 * Isomorphic and dependency-free: the board renders these on the client, and
 * unit tests pin the boundaries so the copy does not drift.
 */

/**
 * "72 MB" style sizes.
 *
 * The UI says MB/MB-style units because that is what the spec and the limits
 * copy use, even though the arithmetic is binary (1 MB = 1024 KB).
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }

  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }

  const kib = bytes / 1024;

  if (kib < 1024) {
    return `${trimDecimal(kib)} KB`;
  }

  return `${trimDecimal(kib / 1024)} MB`;
}

/** One decimal at most, dropped when it is zero, so a card never shows "72.0 MB". */
function trimDecimal(value: number): string {
  return value.toFixed(1).replace(/\.0$/, "");
}

/**
 * "50,000" style counts.
 *
 * The locale is pinned rather than using `toLocaleString()`: the server render
 * and the browser can disagree on the machine locale, and a counter whose
 * separators change after hydration is a hydration warning.
 */
const COUNT_FORMAT = new Intl.NumberFormat("en-US");

export function formatCount(value: number): string {
  if (!Number.isFinite(value)) {
    return "0";
  }

  return COUNT_FORMAT.format(Math.max(0, Math.round(value)));
}

/** "just now", "42s ago", "7m ago", "3h ago". */
export function formatAge(ageMs: number): string {
  const seconds = Math.max(0, Math.floor(ageMs / 1000));

  if (seconds < 10) {
    return "just now";
  }

  if (seconds < 60) {
    return `${seconds}s ago`;
  }

  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) {
    return `${minutes}m ago`;
  }

  return `${Math.floor(minutes / 60)}h ago`;
}

/** "45s", "58m", "1h", "1h 5m" — rounded up so a live item never reads 0s. */
export function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));

  if (totalSeconds === 0) {
    return "expired";
  }

  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }

  const totalMinutes = Math.floor(totalSeconds / 60);

  if (totalMinutes < 60) {
    return `${totalMinutes}m`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}
