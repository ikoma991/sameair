"use client";

import { ThemeToggle } from "@/components/theme-toggle";
import { useBoard } from "@/hooks/use-board";
import { usePresence } from "@/hooks/use-presence";
import { useSession } from "@/hooks/use-session";
import { DeviceList } from "./device-list";

/**
 * The whole sticky header: brand, space identity, live device count, theme.
 *
 * Rendering here also mounts the presence heartbeat exactly once per page, so
 * no individual tab needs to remember to do it.
 */
export function SpaceHeader() {
  usePresence();

  const { status, spaceName, identity, error, rederive } = useSession();
  const { devices } = useBoard();

  const unavailable = status === "error";

  return (
    <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-4 py-3">
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden
          className="bg-primary size-2.5 shrink-0 rounded-full shadow-[0_0_12px_var(--primary)]"
        />
        <span className="shrink-0 text-base font-semibold tracking-tight">
          SameAir
        </span>

        <span aria-hidden className="bg-border mx-1 h-5 w-px shrink-0" />

        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <span className="truncate text-sm font-medium">
              {spaceName ?? (unavailable ? "Can't connect" : "Connecting…")}
            </span>

            {unavailable ? (
              <button
                type="button"
                onClick={rederive}
                className="text-primary focus-visible:ring-ring/50 shrink-0 rounded text-xs font-medium underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:outline-none"
              >
                Retry
              </button>
            ) : null}
          </div>

          <p className="text-muted-foreground hidden max-w-72 truncate text-[11px] sm:block">
            {unavailable
              ? (error?.message ?? "SameAir can't reach the server right now.")
              : "Only devices on this network can see this."}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {devices ? (
          <DeviceList
            devices={devices.devices}
            currentDeviceId={identity?.deviceId}
          />
        ) : null}
        <ThemeToggle />
      </div>
    </div>
  );
}
