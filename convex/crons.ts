import { cronJobs } from "convex/server";

import { internal } from "./_generated/api";

/**
 * Minute-granularity cleanup.
 *
 * `SWEEP_CRON` in `src/lib/shared/limits.ts` documents the same cadence, but
 * `crons.interval` takes a schedule object rather than a string, so the value
 * is repeated here in the form the runtime needs.
 */
const crons = cronJobs();

crons.interval(
  "sweep expired items",
  { minutes: 1 },
  internal.cleanup.sweep,
  {},
);

// The ledger repair is the only cleanup phase that must read every live cloud
// item, so it runs on its own schedule: a slow pass can skip itself without
// rolling back the expiry and presence sweeps.
crons.interval(
  "reconcile the cloud ledger",
  { minutes: 10 },
  internal.cleanup.reconcile,
  {},
);

export default crons;
