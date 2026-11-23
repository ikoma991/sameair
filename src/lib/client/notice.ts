/**
 * Persisted UI preferences that must survive a reload.
 *
 * Kept separate from `device.ts` because these are not identity: clearing them
 * changes what the app explains, never who the device is.
 */

import type { StorageLike } from "./device";

export const NETWORK_NOTICE_STORAGE_KEY = "sameair.network-notice-dismissed";

/**
 * True once the visitor has dismissed the "anyone on this network" warning.
 *
 * A missing store (private mode, sandboxed iframe) means the notice cannot be
 * remembered, so it is shown again — the safe direction for a trust warning.
 */
export function isNetworkNoticeDismissed(storage: StorageLike | null): boolean {
  try {
    return storage?.getItem(NETWORK_NOTICE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

const listeners = new Set<() => void>();

/**
 * Subscription for `useSyncExternalStore`, so the component reads the flag
 * from `localStorage` instead of mirroring it into React state.
 */
export function subscribeNetworkNotice(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function dismissNetworkNotice(storage: StorageLike | null): void {
  try {
    storage?.setItem(NETWORK_NOTICE_STORAGE_KEY, "1");
  } catch {
    // Not remembering the dismissal is harmless; the notice just reappears.
  }

  // Notify even when the write failed: the visitor asked to close it for this
  // page load, and a reload shows it again.
  for (const listener of listeners) {
    listener();
  }
}
