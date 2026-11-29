"use client";

import { useMutation } from "convex/react";
import { Send } from "lucide-react";
import { useState } from "react";

import { api } from "../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import { useSession } from "@/hooks/use-session";
import { MAX_TEXT_BYTES, MAX_TEXT_CHARS } from "@/lib/constants";
import { toErrorMessage } from "@/lib/shared/errors";
import { formatCount } from "@/lib/shared/format";

/**
 * Note composer.
 *
 * The counter speaks in characters because that is the unit a person can see;
 * bytes mean nothing to someone pasting a paragraph. The server still enforces
 * UTF-8 bytes, so text full of emoji or non-Latin script can reach the ceiling
 * before the counter reaches its total — the counter turns red and the hint
 * says why, instead of letting Share fail on the server.
 */
export function TextComposer() {
  const { status, token, identity, handleError } = useSession();
  const create = useMutation(api.text.create);

  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // Code points, not UTF-16 units: one emoji reads as one character, which is
  // how a person counts them.
  const characters = [...text].length;
  const bytes = new TextEncoder().encode(text).byteLength;
  const tooManyCharacters = characters > MAX_TEXT_CHARS;
  const tooManyBytes = bytes > MAX_TEXT_BYTES;
  const overLimit = tooManyCharacters || tooManyBytes;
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
            {formatCount(characters)} / {formatCount(MAX_TEXT_CHARS)} characters
          </span>
          <span aria-hidden className="hidden sm:inline">
            ·
          </span>
          <span className="hidden sm:inline">Expires after 1 hour</span>
          {tooManyBytes && !tooManyCharacters ? (
            <span className="text-destructive">
              Some characters take extra room — shorten it a little.
            </span>
          ) : null}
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
