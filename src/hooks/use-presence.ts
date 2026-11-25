"use client";

import { useMutation } from "convex/react";
import { useCallback, useEffect, useRef } from "react";

import { api } from "../../convex/_generated/api";
import { setClockOffset } from "@/lib/client/clock";
import { getPeerId } from "@/lib/client/peer-id";
import { HEARTBEAT_INTERVAL_MS } from "@/lib/constants";
import { useSession } from "./use-session";

/**
 * Keep this tab alive while it is visible.
 *
 * One presence row per tab, written every 15 seconds. A hidden tab sends
 * nothing (visible-tab presence only), and the heartbeat deliberately touches
 * no table a board query reads, so an idle board receives no updates.
 *
 * The peer id is registered on every beat: files reserved by this tab carry
 * it, and the sweep treats an item as dead once the peer behind it has no live
 * presence row. It is stable for the life of the tab, so the peer row is
 * written once and only its `online` transition is a write.
 *
 * The server echoes `serverTime`; that offset is stored in the shared clock so
 * countdowns stay sane on a device whose clock is wrong. `leave` runs on
 * `pagehide` as a best effort — a tab that dies without it is cleaned up by
 * the cron.
 */
export function usePresence(peerId: string = getPeerId()) {
  const { status, token, identity, handleError } = useSession();
  const heartbeat = useMutation(api.presence.heartbeat);
  const leave = useMutation(api.presence.leave);

  const inFlightRef = useRef(false);

  const beat = useCallback(async () => {
    if (
      status !== "ready" ||
      token === null ||
      identity === null ||
      inFlightRef.current ||
      document.visibilityState !== "visible"
    ) {
      return;
    }

    inFlightRef.current = true;

    try {
      const result = await heartbeat({
        token,
        deviceId: identity.deviceId,
        tabId: identity.tabId,
        label: identity.label,
        peerId,
      });

      // Shared with every countdown; not React state, so an offset change
      // does not re-render the board.
      setClockOffset(result.serverTime - Date.now());
    } catch (error) {
      // A rejected token starts a re-derivation; the next tick uses the new
      // token. Transient failures are covered by the reconnect banner.
      handleError(error);
    } finally {
      inFlightRef.current = false;
    }
  }, [status, token, identity, peerId, heartbeat, handleError]);

  useEffect(() => {
    if (status !== "ready" || token === null || identity === null) {
      return;
    }

    let timer: number | undefined;

    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };

    const start = () => {
      if (timer !== undefined) {
        return;
      }

      void beat();
      timer = window.setInterval(() => {
        void beat();
      }, HEARTBEAT_INTERVAL_MS);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        start();
      } else {
        stop();
      }
    };

    if (document.visibilityState === "visible") {
      start();
    }

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [status, token, identity, beat]);

  useEffect(() => {
    if (status !== "ready" || token === null || identity === null) {
      return;
    }

    const onPageHide = () => {
      // Best effort: the socket may already be closing. The cron is the
      // guarantee; this just avoids waiting up to a minute for an offline flag.
      void leave({
        token,
        deviceId: identity.deviceId,
        tabId: identity.tabId,
      }).catch(() => undefined);
    };

    window.addEventListener("pagehide", onPageHide);

    return () => {
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [status, token, identity, leave]);
}
