"use client";

import { useMutation } from "convex/react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import {
  createIdentity,
  DEV_NETWORK_STORAGE_KEY,
  getLocalStorage,
  getSessionStorage,
  type DeviceIdentity,
} from "@/lib/client/device";
import {
  readStoredSession,
  writeStoredSession,
  type StoredSession,
} from "@/lib/client/session-storage";
import { isAppError, parseAppError, type ErrorCode } from "@/lib/shared/errors";

/**
 * Session lifecycle.
 *
 * One provider owns the token for the whole board so every consumer sees the
 * same space and a single page load makes exactly one `POST /api/session`.
 *
 * Re-derivation is event-driven — tab becomes visible, browser comes back
 * online, token is about to expire, or a Convex call reports `TOKEN_EXPIRED` —
 * and throttled to at most once a minute. There is no polling and no timer
 * that repeats: the expiry timer is a single shot per token.
 *
 * A re-derivation is compared against the previous `spaceId`. A different
 * space means the device changed networks; the board automatically shows the
 * new space and `networkChanged` asks the UI for a toast.
 */

/** Event-driven re-derivations are throttled to one per minute. */
const REDERIVE_THROTTLE_MS = 60_000;

/** Recovery from a rejected token may retry sooner, but never in a hot loop. */
const FORCED_REDERIVE_THROTTLE_MS = 5_000;

/** Refresh a few minutes early so no request races the 12-hour expiry. */
const REFRESH_BEFORE_EXPIRY_MS = 5 * 60_000;

export type SessionStatus = "loading" | "joining" | "ready" | "error";

export type SessionError = {
  code: ErrorCode | "NETWORK";
  message: string;
};

export type SessionContextValue = {
  status: SessionStatus;
  /** Bearer token for every Convex call. Never render or log it. */
  token: string | null;
  spaceId: Id<"spaces"> | null;
  spaceName: string | null;
  /** Per-browser device id and per-tab tab id, used by presence. */
  identity: DeviceIdentity | null;
  /** Last transient failure, if any. `null` once a derivation succeeds. */
  error: SessionError | null;
  /** True after a re-derivation resolved to a different space. */
  networkChanged: boolean;
  dismissNetworkChanged: () => void;
  /** Force a fresh token, e.g. from a "Try again" button. */
  rederive: () => void;
  /**
   * Feed any thrown Convex error here. Returns `true` when it signaled an
   * invalid session and recovery has started.
   */
  handleError: (error: unknown) => boolean;
};

type SessionState = {
  status: SessionStatus;
  token: string | null;
  expiresAt: number | null;
  spaceId: Id<"spaces"> | null;
  spaceName: string | null;
  error: SessionError | null;
  networkChanged: boolean;
};

const INITIAL_STATE: SessionState = {
  status: "loading",
  token: null,
  expiresAt: null,
  spaceId: null,
  spaceName: null,
  error: null,
  networkChanged: false,
};

class SessionRequestError extends Error {
  readonly code: ErrorCode | "NETWORK";

  constructor(code: ErrorCode | "NETWORK", message: string) {
    super(message);
    this.name = "SessionRequestError";
    this.code = code;
  }
}

function toSessionError(error: unknown): SessionError {
  const appError = parseAppError(error);

  if (appError) {
    return { code: appError.code, message: appError.message };
  }

  return {
    code: "NETWORK",
    message: "Couldn't reach SameAir. Check your connection and try again.",
  };
}

async function requestSession(
  identity: DeviceIdentity,
): Promise<StoredSession> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };

  // Development-only simulated network. The server ignores the header unless
  // the deployment opted in, so this cannot affect production.
  if (process.env.NODE_ENV !== "production") {
    const override = getLocalStorage()?.getItem(DEV_NETWORK_STORAGE_KEY);

    if (override) {
      headers["x-sameair-dev-network"] = override;
    }
  }

  let response: Response;

  try {
    response = await fetch("/api/session", {
      method: "POST",
      headers,
      cache: "no-store",
      body: JSON.stringify({
        deviceId: identity.deviceId,
        label: identity.label,
      }),
    });
  } catch {
    throw new SessionRequestError(
      "NETWORK",
      "Couldn't reach SameAir. Check your connection and try again.",
    );
  }

  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw isAppError(body)
      ? new SessionRequestError(body.code, body.message)
      : new SessionRequestError(
          "NETWORK",
          "Couldn't start a session. Try reloading the page.",
        );
  }

  if (typeof body !== "object" || body === null) {
    throw new SessionRequestError(
      "NETWORK",
      "Couldn't start a session. Try reloading the page.",
    );
  }

  const { token, expiresAt } = body as Record<string, unknown>;

  if (
    typeof token !== "string" ||
    token.length === 0 ||
    typeof expiresAt !== "number" ||
    !Number.isFinite(expiresAt)
  ) {
    throw new SessionRequestError(
      "NETWORK",
      "Couldn't start a session. Try reloading the page.",
    );
  }

  return { token, expiresAt };
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const join = useMutation(api.session.join);
  const leave = useMutation(api.presence.leave);

  const [state, setState] = useState<SessionState>(INITIAL_STATE);
  const [identity, setIdentity] = useState<DeviceIdentity | null>(null);

  const identityRef = useRef<DeviceIdentity | null>(null);
  const tokenRef = useRef<string | null>(null);
  const expiresAtRef = useRef<number | null>(null);
  const spaceIdRef = useRef<Id<"spaces"> | null>(null);
  const lastAttemptRef = useRef(0);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  /**
   * Derive a token and join the space it names.
   *
   * `force` ignores the one-per-minute event throttle (used for expiry and
   * error recovery) but keeps a five-second floor so a persistently rejected
   * token cannot turn into a request loop.
   */
  const establish = useCallback(
    async (force: boolean) => {
      const identity = identityRef.current;

      if (!identity || inFlightRef.current) {
        return;
      }

      const now = Date.now();
      const minimumGap = force
        ? FORCED_REDERIVE_THROTTLE_MS
        : REDERIVE_THROTTLE_MS;

      if (now - lastAttemptRef.current < minimumGap) {
        return;
      }

      lastAttemptRef.current = now;
      inFlightRef.current = true;

      const storage = getSessionStorage();
      const previousToken = tokenRef.current;

      // The stored token is a fallback for a reload while offline; it is never
      // preferred over a fresh derivation.
      let session: StoredSession | null =
        tokenRef.current !== null && expiresAtRef.current !== null
          ? { token: tokenRef.current, expiresAt: expiresAtRef.current }
          : readStoredSession(storage);

      try {
        try {
          session = await requestSession(identity);
          writeStoredSession(storage, session);
        } catch (error) {
          const usable = session !== null && session.expiresAt > Date.now();

          if (!usable) {
            throw error;
          }

          // Keep the board alive on an offline reload; the banner explains why.
          if (mountedRef.current) {
            setState((prev) => ({ ...prev, error: toSessionError(error) }));
          }
        }

        if (!session) {
          throw new SessionRequestError(
            "NETWORK",
            "Couldn't start a session. Try reloading the page.",
          );
        }

        const activeSession: StoredSession = session;

        tokenRef.current = activeSession.token;
        expiresAtRef.current = activeSession.expiresAt;

        if (mountedRef.current) {
          setState((prev) => ({
            ...prev,
            token: activeSession.token,
            expiresAt: activeSession.expiresAt,
            status: prev.status === "ready" ? "ready" : "joining",
          }));
        }

        let joined;

        try {
          joined = await join({
            token: activeSession.token,
            deviceId: identity.deviceId,
            tabId: identity.tabId,
            label: identity.label,
          });
        } catch (error) {
          const code = parseAppError(error)?.code;

          if (code !== "TOKEN_EXPIRED" && code !== "UNAUTHORIZED") {
            throw error;
          }

          // The token was signed with an old secret, or its empty space was
          // swept after 24 h. One fresh derivation, then one retry.
          const fresh = await requestSession(identity);

          writeStoredSession(storage, fresh);
          tokenRef.current = fresh.token;
          expiresAtRef.current = fresh.expiresAt;

          if (mountedRef.current) {
            setState((prev) => ({
              ...prev,
              token: fresh.token,
              expiresAt: fresh.expiresAt,
            }));
          }

          joined = await join({
            token: fresh.token,
            deviceId: identity.deviceId,
            tabId: identity.tabId,
            label: identity.label,
          });
        }

        const previousSpaceId = spaceIdRef.current;
        const spaceChanged =
          previousSpaceId !== null && previousSpaceId !== joined.spaceId;

        spaceIdRef.current = joined.spaceId;

        if (spaceChanged && previousToken !== null) {
          // The device moved networks. Retire this tab's old-space presence
          // with the old token; whether or not it lands, the cron also sweeps.
          void leave({
            token: previousToken,
            deviceId: identity.deviceId,
            tabId: identity.tabId,
          }).catch(() => undefined);
        }

        if (mountedRef.current) {
          setState((prev) => ({
            status: "ready",
            token: tokenRef.current,
            expiresAt: expiresAtRef.current,
            spaceId: joined.spaceId,
            spaceName: joined.name,
            error: null,
            networkChanged: prev.networkChanged || spaceChanged,
          }));
        }
      } catch (error) {
        const sessionError = toSessionError(error);
        const hasUsableToken =
          tokenRef.current !== null && (expiresAtRef.current ?? 0) > Date.now();

        if (mountedRef.current) {
          setState((prev) => ({
            ...prev,
            status: hasUsableToken && prev.spaceId !== null ? "ready" : "error",
            error: sessionError,
          }));
        }
      } finally {
        inFlightRef.current = false;
      }
    },
    [join, leave],
  );

  useEffect(() => {
    mountedRef.current = true;

    const created = createIdentity();

    identityRef.current = created;
    setIdentity(created);

    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!identity) {
      return;
    }

    void establish(false);
  }, [identity, establish]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void establish(false);
      }
    };

    const onOnline = () => {
      void establish(false);
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
    };
  }, [establish]);

  // One shot per token: refresh before it expires, then re-arm with the new
  // token. This is not polling — no timer survives a successful derivation.
  useEffect(() => {
    if (state.expiresAt === null) {
      return;
    }

    const delay = Math.max(
      state.expiresAt - Date.now() - REFRESH_BEFORE_EXPIRY_MS,
      0,
    );
    const timer = window.setTimeout(() => {
      void establish(true);
    }, delay);

    return () => {
      window.clearTimeout(timer);
    };
  }, [state.expiresAt, establish]);

  const rederive = useCallback(() => {
    void establish(true);
  }, [establish]);

  const handleError = useCallback(
    (error: unknown) => {
      const code = parseAppError(error)?.code;

      if (code === "TOKEN_EXPIRED" || code === "UNAUTHORIZED") {
        void establish(true);

        return true;
      }

      return false;
    },
    [establish],
  );

  const dismissNetworkChanged = useCallback(() => {
    setState((prev) => ({ ...prev, networkChanged: false }));
  }, []);

  const value = useMemo<SessionContextValue>(
    () => ({
      status: state.status,
      token: state.token,
      spaceId: state.spaceId,
      spaceName: state.spaceName,
      identity,
      error: state.error,
      networkChanged: state.networkChanged,
      dismissNetworkChanged,
      rederive,
      handleError,
    }),
    [state, identity, dismissNetworkChanged, rederive, handleError],
  );

  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);

  if (!value) {
    throw new Error("useSession must be used inside <SessionProvider>.");
  }

  return value;
}
