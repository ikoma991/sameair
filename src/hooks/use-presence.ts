"use client";

import { useMutation } from "convex/react";
import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "../../convex/_generated/api";
import { setClockOffset } from "@/lib/client/clock";
import { closePeer, subscribePeer } from "@/lib/client/peer";
import { HEARTBEAT_INTERVAL_MS } from "@/lib/constants";
import { useSession } from "./use-session";

/**
 * Keep this tab alive while it is visible.
 *
 * One presence row per tab, written every 15 seconds. A hidden tab sends
 * nothing (visible-tab presence only), and the heartbeat deliberately touches
 * no table a board query reads, so an idle board receives no updates.
 *
 * The peer id is registered only once the PeerJS socket is actually open:
 * advertising an id that cannot be reached would invite downloads that fail
 * after a timeout. A transient drop keeps it, so a quick reconnect does not
 * end this tab's direct-only files; only a real close clears it.
 *
 * The server echoes `serverTime`; that offset is stored in the shared clock so
 * countdowns stay sane on a device whose clock is wrong. `leave` runs on
 * `pagehide` as a best effort — a tab that dies without it is cleaned up by
 * the cron.
 */
export function usePresence() {
  const { status, token, identity, handleError } = useSession();
  const heartbeat = useMutation(api.presence.heartbeat);
  const leave = useMutation(api.presence.leave);

  const inFlightRef = useRef(false);
  const [peerId, setPeerId] = useState<string | null>(null);

  // The socket opens on demand (first upload), not on page load. A tab that
  // only reads notes never contacts the signaling server.
  useEffect(
    () =>
      subscribePeer((next) => {
        setPeerId((current) => {
          if (next.status === "open") {
            return next.id;
          }

          // A drop is usually a reconnect, not a closed tab. Keeping the id
          // keeps this tab's files downloadable across the blip instead of
          // clearing the peer on the very next heartbeat.
          if (next.status === "connecting") {
            return current;
          }

          // `idle` and `unavailable` are real endings; the server retires the
          // peer and its files have one grace window to be re-advertised.
          return null;
        });
      }),
    [],
  );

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
        ...(peerId === null ? {} : { peerId }),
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

  // The socket opens between beats, so waiting for the next tick would leave
  // this tab's freshly shared files unreachable for up to a quarter minute:
  // `peerIsServing` needs the presence row to carry the peer id. Beat as soon
  // as the id appears (and when it goes away, so the peer is retired at once).
  const previousPeerRef = useRef<string | null>(null);

  useEffect(() => {
    if (previousPeerRef.current === peerId) {
      return;
    }

    previousPeerRef.current = peerId;
    void beat();
  }, [peerId, beat]);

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

      // No file can be served once this tab is gone; releasing the signaling
      // socket immediately is tidier than waiting for the browser to reap it.
      closePeer();
    };

    window.addEventListener("pagehide", onPageHide);

    return () => {
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [status, token, identity, leave]);
}
