import type Peer from "peerjs";
import type { DataConnection } from "peerjs";

import { getPeerId, resetPeerId } from "./peer-id";

/**
 * This tab's connection to the PeerJS signaling server.
 *
 * One `Peer` per tab, created lazily: opening the site to read notes should not
 * hold a signaling socket. The id is generated locally (`peer-id.ts`) so a file
 * reservation can record it before the socket exists.
 *
 * The library is loaded on demand too (`import("peerjs")` in `openPeer`). It is
 * about 28 KB gzipped and a tab that only reads notes never needs it.
 * `peerjs` is imported as a type here on purpose: a value import would pull the
 * whole library into the first page load.
 *
 * The signaling server only introduces peers; the file bytes travel over the
 * resulting WebRTC data channel. Consequently this module never sees file
 * content — it owns the socket lifecycle and hands incoming connections to the
 * transfer layer.
 *
 * Everything here is best effort. A blocked signaling server must degrade to
 * "no direct transfers, cloud copies only" rather than break the board, so
 * failures surface as a rejected promise and a `status` the UI can read; they
 * are not thrown from module scope.
 */

export type PeerStatus = "idle" | "connecting" | "open" | "unavailable";

export type PeerState = {
  status: PeerStatus;
  /** The id actually registered with the server; `null` until open. */
  id: string | null;
};

export class PeerUnavailableError extends Error {
  constructor() {
    super("Direct connections aren't available right now.");
    this.name = "PeerUnavailableError";
  }
}

/** A signaling server that never answers must not hang an upload forever. */
const OPEN_TIMEOUT_MS = 10_000;

/** PeerJS does not reconnect on its own after a socket drop. */
const RECONNECT_DELAY_MS = 3_000;

let peer: Peer | null = null;
let opening: Promise<Peer> | null = null;

/** Set by an `unavailable-id` error so the next attempt uses a fresh id. */
let retryAfterCollision = false;

let state: PeerState = { status: "idle", id: null };

const stateListeners = new Set<(state: PeerState) => void>();

/**
 * One handler, replaced rather than appended. That keeps a hot reload from
 * registering a second listener that steals the first message of a connection.
 */
let connectionHandler: ((connection: DataConnection) => void) | null = null;

export function getPeerState(): PeerState {
  return state;
}

export function subscribePeer(
  listener: (state: PeerState) => void,
): () => void {
  listener(state);
  stateListeners.add(listener);

  return () => {
    stateListeners.delete(listener);
  };
}

export function setConnectionHandler(
  handler: ((connection: DataConnection) => void) | null,
): void {
  connectionHandler = handler;
}

/**
 * The open peer, opening it if this is the first caller.
 *
 * Concurrent callers share one attempt. A failed attempt is forgotten, so a
 * later upload gets a fresh try instead of a permanently rejected promise.
 */
export async function ensurePeer(): Promise<Peer> {
  if (peer !== null && peer.open) {
    return peer;
  }

  if (opening !== null) {
    return opening;
  }

  const attempt = openPeer().then(
    (opened) => {
      opening = null;
      return opened;
    },
    (error: unknown) => {
      opening = null;

      if (retryAfterCollision) {
        retryAfterCollision = false;
        return ensurePeer();
      }

      throw error;
    },
  );

  opening = attempt;

  return attempt;
}

/** An already-open peer, or `null`. Used by paths that must not trigger I/O. */
export function getOpenPeer(): Peer | null {
  return peer !== null && peer.open ? peer : null;
}

/** Close the socket (pagehide, or a test reset). */
export function closePeer(): void {
  const current = peer;

  peer = null;
  emit({ status: "idle", id: null });

  if (current !== null) {
    try {
      current.destroy();
    } catch {
      // Already destroyed or never opened; nothing to clean up.
    }
  }
}

/**
 * Open one PeerJS instance and resolve on its `open` event.
 *
 * The returned promise settles exactly once. A timeout destroys the instance so
 * a half-open socket cannot linger and keep `ensurePeer` returning a broken
 * peer on the next attempt.
 */
async function openPeer(): Promise<Peer> {
  const id = getPeerId();

  // Split into its own chunk: the board is usable without direct transfers, so
  // the WebRTC client must not delay the first render.
  const { default: PeerJs } = await import("peerjs");
  const instance = new PeerJs(id, peerOptions());

  peer = instance;
  emit({ status: "connecting", id: null });

  return new Promise<Peer>((resolve, reject) => {
    let settled = false;
    let reconnectDeadline: number | undefined;

    const clearReconnectDeadline = () => {
      if (reconnectDeadline !== undefined) {
        window.clearTimeout(reconnectDeadline);
        reconnectDeadline = undefined;
      }
    };

    const fail = () => {
      if (settled) {
        return;
      }

      settled = true;
      window.clearTimeout(timer);
      clearReconnectDeadline();

      if (peer === instance) {
        peer = null;
      }

      try {
        instance.destroy();
      } catch {
        // Nothing to release.
      }

      emit({ status: "unavailable", id: null });
      reject(new PeerUnavailableError());
    };

    const timer = window.setTimeout(fail, OPEN_TIMEOUT_MS);

    instance.on("open", (openId) => {
      if (settled) {
        // A reconnect after a drop: the instance and its id are live again.
        // Without this the state would stay "connecting" forever and the tab
        // would never re-advertise the peer it is serving from.
        if (peer === instance) {
          clearReconnectDeadline();
          emit({ status: "open", id: openId });
        }

        return;
      }

      settled = true;
      window.clearTimeout(timer);

      emit({ status: "open", id: openId });
      resolve(instance);
    });

    instance.on("connection", (connection) => {
      connectionHandler?.(connection);
    });

    instance.on("disconnected", () => {
      if (peer !== instance) {
        return;
      }

      emit({ status: "connecting", id: null });

      // A laptop waking from sleep or a Wi-Fi change drops the signaling
      // socket while the Peer stays usable. One delayed reconnect is enough;
      // if it fails, the next upload calls ensurePeer again.
      window.setTimeout(() => {
        if (peer !== instance) {
          return;
        }

        try {
          instance.reconnect();
        } catch {
          // Destroyed in the meantime.
        }

        // The socket must not claim to be reachable forever. If the reconnect
        // never completes, announce that it is unavailable so the tab stops
        // advertising files nobody can fetch over the direct path.
        clearReconnectDeadline();
        reconnectDeadline = window.setTimeout(() => {
          if (peer !== instance || instance.open) {
            return;
          }

          emit({ status: "unavailable", id: null });
        }, OPEN_TIMEOUT_MS);
      }, RECONNECT_DELAY_MS);
    });

    instance.on("error", (error) => {
      // Every incoming attempt to a peer that is not there lands here. It says
      // nothing about *our* socket, so it must not tear the peer down.
      if (error.type === "peer-unavailable") {
        return;
      }

      // A locally generated id colliding with a live one is astronomically
      // unlikely, but retrying with a new id is both correct and cheap. Drop
      // the cached id so the next attempt does not reuse it.
      if (error.type === "unavailable-id") {
        resetPeerId();
      }

      fail();
    });

    instance.on("close", () => {
      if (peer !== instance) {
        return;
      }

      clearReconnectDeadline();
      peer = null;
      emit({ status: "idle", id: null });
    });
  });
}

function emit(next: PeerState): void {
  state = next;

  for (const listener of stateListeners) {
    listener(next);
  }
}

/**
 * Signaling configuration.
 *
 * Defaults match PeerJS Cloud, which is what the app uses in production. Any
 * deployment can point at its own PeerServer with the `NEXT_PUBLIC_PEERJS_*`
 * variables; see `.env.example`.
 */
function peerOptions() {
  const host = process.env.NEXT_PUBLIC_PEERJS_HOST || "0.peerjs.com";
  const port = Number(process.env.NEXT_PUBLIC_PEERJS_PORT || "443");
  const path = process.env.NEXT_PUBLIC_PEERJS_PATH || "/";
  const secure = process.env.NEXT_PUBLIC_PEERJS_SECURE !== "false";

  return {
    host,
    port: Number.isFinite(port) ? port : 443,
    path,
    secure,
    // No console logging: PeerJS logs connection internals and can spill
    // signaling details into a shared-screen demo.
    debug: 0,
  };
}
