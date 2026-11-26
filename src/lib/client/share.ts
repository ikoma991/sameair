import { setConnectionHandler } from "./peer";
import { serveFile, type ShareEntry } from "./transfer";

/**
 * Files this tab is currently serving.
 *
 * A direct share lives entirely in this map: the `File` object stays in memory
 * and is streamed to whoever asks with the right token. Nothing is uploaded,
 * so closing the tab ends the share — which is exactly what the "LAN only"
 * badge promises.
 *
 * The map is module-level because a share must outlive the component that
 * started it: switching from the Files tab to Text, or closing the staging
 * list, must not turn a running transfer into a dead one.
 */

const shares = new Map<string, ShareEntry>();

/**
 * A share is registered just before `uploads.ready` and before the board update
 * that announces it. Pruning against the board inside that window would delete
 * the very share that is about to become visible, so young entries are spared.
 */
const PRUNE_GRACE_MS = 60_000;

export function registerShare(itemId: string, entry: ShareEntry): void {
  shares.set(itemId, entry);
}

export function unregisterShare(itemId: string): void {
  shares.delete(itemId);
}

export function getShare(itemId: string): ShareEntry | undefined {
  return shares.get(itemId);
}

/**
 * Drop everything that is no longer on the board.
 *
 * Expiry, deletion by another device, and the sender's own delete all remove
 * the row without telling this map; without a prune, a 100 MiB `File` would
 * stay alive for as long as the tab does.
 */
export function pruneShares(
  live: ReadonlySet<string>,
  now: number = Date.now(),
): void {
  for (const [itemId, entry] of shares) {
    if (!live.has(itemId) && now - entry.registeredAt > PRUNE_GRACE_MS) {
      shares.delete(itemId);
    }
  }
}

/** Test seam. */
export function clearShares(): void {
  shares.clear();
}

setConnectionHandler((connection) => {
  void serveFile(connection, getShare);
});
