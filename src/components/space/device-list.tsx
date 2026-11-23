"use client";

import { ChevronDown } from "lucide-react";

export type DeviceSummary = {
  deviceId: string;
  label: string;
  online: boolean;
};

/**
 * Compact "N online" disclosure listing every device in this space.
 *
 * A native `<details>` element gives keyboard and screen-reader behaviour for
 * free; the list is small enough (a handful of devices) that it does not need
 * a popover dependency. Offline devices stay listed and dimmed so the board
 * does not silently lose history when a laptop sleeps.
 */
export function DeviceList({
  devices,
  currentDeviceId,
}: {
  devices: DeviceSummary[];
  currentDeviceId?: string | null;
}) {
  const online = devices.filter((device) => device.online).length;
  const label = `${online} ${online === 1 ? "device" : "devices"} online`;

  return (
    <details className="group relative">
      <summary
        className="border-border bg-background hover:bg-muted focus-visible:ring-ring/50 flex h-7 cursor-pointer list-none items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors select-none focus-visible:ring-3 focus-visible:outline-none [&::-webkit-details-marker]:hidden"
        aria-label={label}
      >
        <span aria-hidden className="bg-primary size-1.5 rounded-full" />
        <span aria-hidden className="tabular-nums">
          {online} online
        </span>
        <ChevronDown
          aria-hidden
          className="size-3 transition-transform group-open:rotate-180"
        />
      </summary>

      <div className="bg-popover text-popover-foreground absolute top-full right-0 z-50 mt-2 w-60 rounded-lg border p-1.5 shadow-lg">
        <p className="text-muted-foreground px-2 py-1 text-[11px] font-medium tracking-wide uppercase">
          {devices.length} {devices.length === 1 ? "device" : "devices"}
        </p>

        <ul className="space-y-0.5">
          {devices.map((device) => (
            <li
              key={device.deviceId}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm"
            >
              <span
                aria-hidden
                className={
                  device.online
                    ? "bg-primary size-1.5 shrink-0 rounded-full"
                    : "bg-muted-foreground/40 size-1.5 shrink-0 rounded-full"
                }
              />
              <span
                className={
                  device.online ? "truncate" : "text-muted-foreground truncate"
                }
              >
                {device.label}
                {device.deviceId === currentDeviceId ? (
                  <span className="text-muted-foreground"> (you)</span>
                ) : null}
              </span>
              {device.online ? (
                <span className="sr-only">online</span>
              ) : (
                <span className="text-muted-foreground ml-auto text-[11px]">
                  offline
                </span>
              )}
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
