/**
 * Canonical limits and timings for SameAir.
 *
 * Isomorphic on purpose: the Next.js client and the Convex deployment both
 * import this module. Convex's bundler inlines it at push time, so keep it
 * free of Node APIs, React, and anything that is not valid in the Convex V8
 * runtime.
 */
export const MAX_FILE_BYTES = 100 * 1024 * 1024; // 100 MiB
export const MAX_FILES_PER_SPACE = 5;
export const MAX_TEXT_BYTES = 50 * 1024; // 50 KiB
export const MAX_TEXT_NOTES = 20;
export const TEXT_TTL_MS = 60 * 60 * 1000; // 1 hour
export const CLOUD_TTL_MS = 60 * 60 * 1000; // 1 hour after ready
export const PENDING_UPLOAD_TTL_MS = 10 * 60 * 1000; // reservation hold
export const HEARTBEAT_INTERVAL_MS = 15_000;
export const PEER_OFFLINE_MS = 45_000;
export const DEVICE_OFFLINE_MS = 60_000;
export const SWEEP_CRON = "1 minute" as const;
export const STALE_SPACE_MS = 24 * 60 * 60 * 1000;
export const GLOBAL_CLOUD_CAP_BYTES = 9 * 1024 ** 3; // under B2's 10 GB
export const MAX_SPACE_CLOUD_BYTES = 500 * 1024 ** 2; // 5 x 100 MiB

/**
 * How long a presigned URL stays usable.
 *
 * A PUT has to outlive a slow 100 MiB upload on a phone, so it is ten minutes;
 * a GET only has to cover the click that asked for it, so five is plenty. Both
 * are bounded by the S3 signature maximum of seven days, and neither is a
 * credential worth reusing: each is scoped to one object and one method.
 */
export const PRESIGN_PUT_TTL_SECONDS = 10 * 60;
export const PRESIGN_GET_TTL_SECONDS = 5 * 60;

/**
 * Fixed-window rate limits, keyed per device.
 *
 * These are anti-abuse heuristics, not a security boundary: a caller can rotate
 * `deviceId` at will. `presence.heartbeat` is deliberately absent because it is
 * the liveness signal, and throttling it would make devices look offline.
 */
export const RATE_LIMITS = {
  sessionJoin: { limit: 10, windowMs: 60_000 },
  textCreate: { limit: 20, windowMs: 60_000 },
  uploadsStart: { limit: 10, windowMs: 10 * 60_000 },
  itemsRemove: { limit: 60, windowMs: 60_000 },
} as const;
