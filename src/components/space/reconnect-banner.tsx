"use client";

import { useConvexConnectionState } from "convex/react";
import { CloudOff, X } from "lucide-react";

import { useSession } from "@/hooks/use-session";

/**
 * Connectivity notices, rendered as a small fixed stack above the page.
 *
 * Two independent signals:
 * - the Convex socket, which reconnects on its own and re-subscribes every
 *   query, so this is informational rather than a retry button;
 * - a resolved space change, which means the device moved networks.
 *
 * Notices are positioned rather than inserted into the header so appearing and
 * disappearing never shifts the board. The reconnect notice is delayed with
 * CSS (`fill-mode-backwards` + `delay`) because a tab waking from sleep often
 * reconnects within a few hundred milliseconds; a sleeping tab should not flash
 * "offline". Nothing here is stateful, so there is nothing to reset.
 */
export function ReconnectBanner() {
  const { isWebSocketConnected, hasEverConnected } = useConvexConnectionState();
  const { networkChanged, dismissNetworkChanged, spaceName } = useSession();

  // The first connection is already explained by the header's "Connecting…";
  // only an interruption of an established connection needs a notice.
  const showReconnecting = hasEverConnected && !isWebSocketConnected;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 p-4 sm:p-6"
    >
      {networkChanged ? (
        <div className="bg-primary text-primary-foreground animate-in fade-in slide-in-from-bottom-2 pointer-events-auto flex w-full max-w-md items-center gap-2 rounded-lg px-3 py-2 text-xs shadow-lg">
          <p className="min-w-0 flex-1">
            <span className="font-medium">Network changed — new space.</span>{" "}
            <span className="opacity-80">{spaceName ?? "Reconnecting"}</span>
          </p>
          <button
            type="button"
            onClick={dismissNetworkChanged}
            aria-label="Dismiss network change notice"
            className="hover:bg-primary-foreground/15 focus-visible:ring-primary-foreground/40 -m-1 rounded p-1 transition-colors focus-visible:ring-3 focus-visible:outline-none"
          >
            <X aria-hidden className="size-3.5" />
          </button>
        </div>
      ) : null}

      {showReconnecting ? (
        <div
          role="status"
          className="bg-popover text-popover-foreground animate-in fade-in slide-in-from-bottom-2 fill-mode-backwards pointer-events-auto flex w-full max-w-md items-center gap-2 rounded-lg border px-3 py-2 text-xs shadow-lg delay-700 motion-reduce:animate-none"
        >
          <CloudOff
            aria-hidden
            className="text-muted-foreground size-3.5 shrink-0"
          />
          <p className="min-w-0 flex-1">
            <span className="font-medium">Reconnecting…</span>{" "}
            <span className="text-muted-foreground">
              board updates resume automatically.
            </span>
          </p>
        </div>
      ) : null}
    </div>
  );
}
