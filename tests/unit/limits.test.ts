import { describe, expect, it } from "vitest";

import * as convexLimits from "../../convex/lib/limits";
import * as clientLimits from "../../src/lib/constants";
import * as canonical from "../../src/lib/shared/limits";

/**
 * The spec, restated independently of the implementation.
 *
 * These literals come from AGENTS.md section 6 and must never be imported
 * from `src/lib/shared/limits.ts`: wiring them to the implementation would
 * turn the test into a tautology that can never catch a change to a limit.
 * If a number here needs to change, that is a product decision — update the
 * spec first, then this map, then the canonical module.
 */
const EXPECTED = {
  MAX_FILE_BYTES: 100 * 1024 * 1024, // 100 MiB per file
  MAX_FILES_PER_SPACE: 5, // active files per network
  MAX_TEXT_BYTES: 50 * 1024, // 50 KiB of UTF-8 per note
  MAX_TEXT_CHARS: 50_000, // the same budget, said in characters
  MAX_TEXT_NOTES: 20, // active notes per network
  MAX_DEVICES_PER_SPACE: 50, // display-label rows, capped against id churn
  TEXT_TTL_MS: 60 * 60 * 1000, // 1 hour
  CLOUD_TTL_MS: 60 * 60 * 1000, // 1 hour after ready
  PENDING_UPLOAD_TTL_MS: 10 * 60 * 1000, // reservation hold
  HEARTBEAT_INTERVAL_MS: 15 * 1000, // 15 s per visible tab
  PEER_OFFLINE_MS: 45 * 1000, // 3 missed heartbeats
  DEVICE_OFFLINE_MS: 60 * 1000, // 4 missed heartbeats
  SWEEP_CRON: "1 minute",
  SWEEP_BATCH: 100, // rows per cleanup phase per transaction
  STALE_SPACE_MS: 24 * 60 * 60 * 1000, // 24 hours
  GLOBAL_CLOUD_CAP_BYTES: 9 * 1024 ** 3, // 9 GB, under B2's 10 GB
  MAX_SPACE_CLOUD_BYTES: 500 * 1024 ** 2, // 5 x 100 MiB
  // Transport parameters rather than product limits: a PUT must outlive a slow
  // 100 MiB upload, a GET only has to cover the click that asked for it.
  PRESIGN_PUT_TTL_SECONDS: 10 * 60,
  PRESIGN_GET_TTL_SECONDS: 5 * 60,
  RATE_LIMITS: {
    sessionJoin: { limit: 10, windowMs: 60 * 1000 }, // 10/min per device
    sessionJoinPerSpace: { limit: 60, windowMs: 60 * 1000 }, // 60/min per space
    presenceHeartbeat: { limit: 1200, windowMs: 60 * 1000 }, // 1200/min per space
    textCreate: { limit: 20, windowMs: 60 * 1000 }, // 20/min per device
    uploadsStart: { limit: 10, windowMs: 10 * 60 * 1000 }, // 10/10 min
    itemsRemove: { limit: 60, windowMs: 60 * 1000 }, // 60/min per device
    downloadInfo: { limit: 60, windowMs: 60 * 1000 }, // 60/min per space
    uploadsComplete: { limit: 30, windowMs: 60 * 1000 }, // 30/min per space
  },
} as const;

type LimitKey = keyof typeof EXPECTED;

describe("shared limits", () => {
  it("matches the values documented in AGENTS.md section 6", () => {
    for (const [key, value] of Object.entries(EXPECTED)) {
      // `toEqual` for the rate-limit object, `toBe` for the numeric scalars.
      expect(canonical[key as LimitKey]).toEqual(value);
    }
  });

  it("exposes the same bindings to the client and the backend", () => {
    const expectedKeys = Object.keys(EXPECTED).sort();

    expect(Object.keys(canonical).sort()).toEqual(expectedKeys);
    expect(Object.keys(clientLimits).sort()).toEqual(expectedKeys);
    expect(Object.keys(convexLimits).sort()).toEqual(expectedKeys);

    for (const key of expectedKeys) {
      expect(clientLimits[key as LimitKey]).toEqual(canonical[key as LimitKey]);
      expect(convexLimits[key as LimitKey]).toEqual(canonical[key as LimitKey]);
    }
  });
});
