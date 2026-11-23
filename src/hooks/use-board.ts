"use client";

import { useQuery } from "convex/react";

import { api } from "../../convex/_generated/api";
import { useSession } from "./use-session";

/**
 * The live board.
 *
 * Two reactive queries, joined client-side: `items` never reads presence, and
 * `devices` never carries text bodies, so a heartbeat or a note write
 * invalidates only what actually changed. Both are skipped until the session
 * has joined, so they never race the space's creation.
 */
export function useBoard() {
  const { status, token, spaceName } = useSession();
  const ready = status === "ready" && token !== null;

  const args = ready && token !== null ? { token } : ("skip" as const);

  const items = useQuery(api.board.items, args);
  const devices = useQuery(api.board.devices, args);

  return {
    items,
    devices,
    spaceName,
    /** True until both queries have produced a snapshot. */
    isLoading: ready && (items === undefined || devices === undefined),
    /** False when the session is not ready yet, e.g. while reconnecting. */
    isReady: ready,
  };
}
