"use client";

import { AlertTriangle, RotateCw } from "lucide-react";
import { Component, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { useSession } from "@/hooks/use-session";
import { isSessionError, toErrorMessage } from "@/lib/shared/errors";

/**
 * Keep a rejected query from blanking the page.
 *
 * `useQuery` throws during render when the backend rejects a subscription. The
 * most common reason is a session token that expired while an established tab
 * was open: the client refreshes five minutes early, but a suspended tab, an
 * offline reload, or a slow re-derivation can let one re-run slip through after
 * expiry. Without a boundary that throw unmounts the whole tree and leaves a
 * blank page until the user reloads.
 *
 * The boundary is deliberately thin. It records the error so it can render an
 * explanation, hands the value to the session provider (which re-derives a
 * token when the error is `TOKEN_EXPIRED` or `UNAUTHORIZED`), and is keyed by
 * the token: when the fresh token arrives the subtree remounts and the failed
 * query retries with the new argument. A non-session error stays visible with a
 * manual retry instead of looping.
 */

type BoundaryProps = {
  /** Session-provider hook: true when it started a re-derivation. */
  onError: (error: unknown) => boolean;
  /** Ask the provider for a fresh token, e.g. after a throttled recovery. */
  onRetry: () => void;
  children: ReactNode;
};

type BoundaryState = {
  error: unknown;
};

class Boundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error): void {
    // No console output: the value may carry request details, and the provider
    // already knows how to recover.
    this.props.onError(error);
  }

  render(): ReactNode {
    if (this.state.error !== null) {
      return (
        <BoardFailure error={this.state.error} onRetry={this.props.onRetry} />
      );
    }

    return this.props.children;
  }
}

function BoardFailure({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  const recovering = isSessionError(error);

  return (
    <div
      role="alert"
      className="border-border bg-card text-card-foreground mx-auto flex max-w-md flex-col items-center gap-3 rounded-xl border px-6 py-8 text-center"
    >
      <AlertTriangle aria-hidden className="text-muted-foreground size-6" />

      <div className="space-y-1">
        <h2 className="text-base font-semibold">
          {recovering ? "Reconnecting your session" : "The board didn't load"}
        </h2>
        <p className="text-muted-foreground text-sm" aria-live="polite">
          {recovering
            ? "Your session expired while this tab was open. A new one is on its way."
            : toErrorMessage(
                error,
                "Something went wrong while loading the board.",
              )}
        </p>
      </div>

      <Button variant="outline" size="sm" onClick={onRetry}>
        <RotateCw aria-hidden />
        Try again
      </Button>
    </div>
  );
}

/**
 * Boundary bound to the current session.
 *
 * Re-keying on the token is what makes recovery automatic: the failed queries
 * are mounted with the old token, so they must be torn down and re-created with
 * the new one rather than re-rendered in place.
 */
export function SessionErrorBoundary({ children }: { children: ReactNode }) {
  const { token, handleError, rederive } = useSession();

  return (
    <Boundary
      key={token ?? "no-token"}
      onError={handleError}
      onRetry={rederive}
    >
      {children}
    </Boundary>
  );
}
