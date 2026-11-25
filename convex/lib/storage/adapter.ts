import type { StorageAdapter } from "./types";

/**
 * Test seam for object storage.
 *
 * Convex's own rule is that actions receive their dependencies, but Convex
 * actions have a fixed signature, so the adapter is resolved from here instead:
 * production leaves `override` unset and `convex/storage.ts` builds a real B2
 * client, while tests install a fake and can then assert exactly which keys
 * were signed, checked, and deleted.
 *
 * Module state is shared between the test file and the function modules it
 * loads (the same reason `resetConvexEnv` works), so installing a fake affects
 * the actions under test.
 */

let override: StorageAdapter | null = null;

export function setStorageAdapter(adapter: StorageAdapter | null): void {
  override = adapter;
}

export function currentStorageAdapter(): StorageAdapter | null {
  return override;
}
