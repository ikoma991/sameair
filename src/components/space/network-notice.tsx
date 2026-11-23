"use client";

import { ShieldAlert, X } from "lucide-react";
import { useSyncExternalStore } from "react";

import { getLocalStorage } from "@/lib/client/device";
import {
  dismissNetworkNotice,
  isNetworkNoticeDismissed,
  subscribeNetworkNotice,
} from "@/lib/client/notice";

/**
 * One-time trust warning.
 *
 * The network is the only access boundary, so the first visit says so plainly.
 * The flag lives in `localStorage`, read through `useSyncExternalStore` rather
 * than copied into state: rendering happens client-side only, so the server
 * markup (dismissed) and the hydrated markup never disagree.
 */
export function NetworkNotice() {
  const dismissed = useSyncExternalStore(
    subscribeNetworkNotice,
    () => isNetworkNoticeDismissed(getLocalStorage()),
    // The server cannot read storage; assume dismissed so nothing flashes.
    () => true,
  );

  if (dismissed) {
    return null;
  }

  return (
    <div
      role="note"
      className="border-primary/30 bg-primary/5 mb-6 flex items-start gap-3 rounded-lg border px-3 py-2.5 text-xs"
    >
      <ShieldAlert
        aria-hidden
        className="text-primary mt-0.5 size-4 shrink-0"
      />

      <p className="flex-1 leading-relaxed">
        <span className="font-medium">
          Anyone on this network can see and delete these items.
        </span>{" "}
        <span className="text-muted-foreground">
          Don&apos;t use this on public Wi-Fi for sensitive files.
        </span>
      </p>

      <button
        type="button"
        onClick={() => dismissNetworkNotice(getLocalStorage())}
        aria-label="Dismiss network warning"
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 -m-1 rounded p-1 transition-colors focus-visible:ring-3 focus-visible:outline-none"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
