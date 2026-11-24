"use client";

import { useMutation } from "convex/react";
import { Send } from "lucide-react";
import { useState } from "react";

import { api } from "../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import { useSession } from "@/hooks/use-session";
import { MAX_TEXT_BYTES } from "@/lib/constants";
import { toErrorMessage } from "@/lib/shared/errors";
import { formatBytes } from "@/lib/shared/format";

const MAX_TEXT_KB = MAX_TEXT_BYTES / 1024;

/**
 * Note composer.
 *
 * The byte counter mirrors the server's rule exactly: `TextEncoder`, not
 * `String.length`. The button stays disabled over the limit, but the server
 * rejects independently — the counter is only there to avoid a pointless round
 * trip.
 */
export function TextComposer() {
  const { status, token, identity, handleError } = useSession();
  const create = useMutation(api.text.create);

  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const bytes = new TextEncoder().encode(text).byteLength;
  const overLimit = bytes > MAX_TEXT_BYTES;
  const canShare =
    status === "ready" &&
    token !== null &&
    identity !== null &&
    text.length > 0 &&
    !overLimit &&
    !pending;

  async function share() {
    if (!canShare || token === null || identity === null) {
      return;
    }

    setPending(true);
    setError(null);

    try {
      await create({ token, deviceId: identity.deviceId, text });
      setText("");
    } catch (caught) {
      // A rejected token starts a re-derivation; anything else is shown here.
      if (!handleError(caught)) {
        setError(toErrorMessage(caught));
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="bg-card ring-foreground/10 flex flex-col gap-3 rounded-xl p-4 ring-1"
      onSubmit={(event) => {
        event.preventDefault();
        void share();
      }}
    >
      <label htmlFor="note-text" className="sr-only">
        Note text
      </label>

      <textarea
        id="note-text"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void share();
          }
        }}
        rows={4}
        placeholder="Paste text to share with this network…"
        aria-invalid={overLimit}
        aria-describedby={error ? "note-error note-count" : "note-count"}
        className="placeholder:text-muted-foreground/70 min-h-24 w-full resize-y bg-transparent text-sm leading-relaxed outline-none"
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground flex flex-wrap items-center gap-2 text-[11px]">
          <span
            id="note-count"
            className={overLimit ? "text-destructive font-medium" : undefined}
          >
            {formatBytes(bytes)} / {MAX_TEXT_KB} KB
          </span>
          <span aria-hidden className="hidden sm:inline">
            ·
          </span>
          <span className="hidden sm:inline">Expires after 1 hour</span>
        </p>

        <Button type="submit" size="sm" disabled={!canShare}>
          <Send aria-hidden data-icon="inline-start" />
          {pending ? "Sharing…" : "Share"}
        </Button>
      </div>

      {error ? (
        <p id="note-error" role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </form>
  );
}
