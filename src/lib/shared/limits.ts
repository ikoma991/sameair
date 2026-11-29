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
/**
 * The text budget a person actually sees.
 *
 * The hard rule stays UTF-8 bytes, because the database bill follows bytes, not
 * characters. This number is the friendly face of the same budget: plain
 * English is one byte per character, so the two ceilings sit about 1,200
 * characters apart — close enough that the counter never lies by much. Text
 * made of emoji or non-Latin script reaches the byte ceiling first, and the
 * composer says so instead of letting Share fail on the server.
 */
export const MAX_TEXT_CHARS = 50_000;
export const MAX_TEXT_NOTES = 20;
/**
 * How many devices one network keeps a row for.
 *
 * A device row is a display label that outlives the tab, so it is not deleted
 * on leave. `deviceId` is client-generated, which means the table would grow
 * without bound if nothing capped it. Far above a real household or small
 * office; when the cap is reached, the oldest offline device that authors no
 * items is evicted rather than refusing the newcomer.
 */
export const MAX_DEVICES_PER_SPACE = 50;
export const TEXT_TTL_MS = 60 * 60 * 1000; // 1 hour
export const CLOUD_TTL_MS = 60 * 60 * 1000; // 1 hour after ready
export const PENDING_UPLOAD_TTL_MS = 10 * 60 * 1000; // reservation hold
export const HEARTBEAT_INTERVAL_MS = 15_000;
export const PEER_OFFLINE_MS = 45_000;
export const DEVICE_OFFLINE_MS = 60_000;
export const SWEEP_CRON = "1 minute" as const;
export const STALE_SPACE_MS = 24 * 60 * 60 * 1000;
/**
 * How many rows one cleanup transaction may touch per phase.
 *
 * A sweep that reads and writes an unbounded slice is one bad minute away from
 * exceeding the transaction budget, and Convex rolls the whole transaction back
 * when that happens — expired rows, offline flips, and ledger repair included.
 * Small batches turn a flood into a slow drip, and every batch is chained to the
 * next round from inside the sweep.
 */
export const SWEEP_BATCH = 100;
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
 * Fixed-window rate limits.
 *
 * The per-device limits are anti-abuse heuristics, not a security boundary: a
 * caller can rotate `deviceId` at will. Anything keyed per device therefore has
 * a per-space companion whose key cannot be rotated, so identity churn is
 * bounded by the network instead of being free.
 *
 * `presence.heartbeat` is treated specially: it is the liveness signal, so the
 * ceiling is far above what honest tabs use (four beats a minute each) and a
 * flood is dropped silently instead of throwing, which would make every device
 * in the space look offline.
 */
export const RATE_LIMITS = {
  sessionJoin: { limit: 10, windowMs: 60_000 },
  sessionJoinPerSpace: { limit: 60, windowMs: 60_000 },
  presenceHeartbeat: { limit: 1200, windowMs: 60_000 },
  textCreate: { limit: 20, windowMs: 60_000 },
  uploadsStart: { limit: 10, windowMs: 10 * 60_000 },
  itemsRemove: { limit: 60, windowMs: 60_000 },
  // Actions, not mutations: each one is a billed call plus a B2 request, and
  // neither signs anything a caller could not otherwise trigger.
  downloadInfo: { limit: 60, windowMs: 60_000 },
  uploadsComplete: { limit: 30, windowMs: 60_000 },
} as const;
