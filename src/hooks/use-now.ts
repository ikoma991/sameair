"use client";

import { useEffect, useState } from "react";

import { serverNow } from "@/lib/client/clock";

/**
 * A clock that ticks once a second, in the server's frame of reference.
 *
 * Countdowns and "3m ago" labels all read from this one value, so a board of
 * ten notes still has exactly one interval. The first render uses the current
 * instant, which is also what the server rendered, so hydration stays quiet.
 */
export function useNow(intervalMs = 1_000): number {
  const [now, setNow] = useState(() => serverNow());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(serverNow());
    }, intervalMs);

    return () => {
      window.clearInterval(timer);
    };
  }, [intervalMs]);

  return now;
}
