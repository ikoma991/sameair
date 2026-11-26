"use client";

import { useMutation } from "convex/react";
import { Check, Copy, Trash2 } from "lucide-react";
import { useState } from "react";

import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useSession } from "@/hooks/use-session";
import { copyText } from "@/lib/client/clipboard";
import { toErrorMessage } from "@/lib/shared/errors";
import { formatAge, formatCountdown } from "@/lib/shared/format";

export type TextCardProps = {
  id: string;
  text: string;
  /** Device label of the author, or a neutral fallback. */
  author: string;
  isOwn: boolean;
  createdAt: number;
  expiresAt?: number;
  /** Shared ticking clock, so every card counts down from the same instant. */
  now: number;
};

/**
 * One shared note.
 *
 * The body is rendered as plain text with `whitespace-pre-wrap` — never HTML
 * or Markdown — because anyone on the network can write anything. Deletion is
 * confirmed in a modal even though it is undoable only by retyping, since a
 * mis-tap on a phone should not silently destroy someone's note.
 */
export function TextCard({
  id,
  text,
  author,
  isOwn,
  createdAt,
  expiresAt,
  now,
}: TextCardProps) {
  const { token, identity, handleError } = useSession();
  const remove = useMutation(api.items.remove);

  const [copied, setCopied] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onCopy() {
    if (await copyText(text)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    }
  }

  async function onDelete() {
    if (token === null || identity === null) {
      return;
    }

    setPending(true);
    setError(null);

    try {
      // The board query hands back a plain string; it is a Convex id by
      // construction, and the server re-checks ownership by space anyway.
      await remove({
        token,
        deviceId: identity.deviceId,
        itemId: id as Id<"items">,
      });
    } catch (caught) {
      if (!handleError(caught)) {
        setError(toErrorMessage(caught));
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <article className="bg-card ring-foreground/10 flex flex-col gap-3 rounded-xl p-4 ring-1">
      <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
        {text}
      </p>

      <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
        <span className="text-foreground/80 max-w-40 truncate font-medium">
          {author}
          {isOwn ? " (you)" : ""}
        </span>
        <span aria-hidden>·</span>
        <span>{formatAge(now - createdAt)}</span>
        {expiresAt === undefined ? null : (
          <>
            <span aria-hidden>·</span>
            <span className="tabular-nums">
              {formatCountdown(expiresAt - now)} left
            </span>
          </>
        )}

        <div className="ml-auto flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => void onCopy()}
            aria-label={copied ? "Copied" : "Copy note text"}
          >
            {copied ? (
              <Check aria-hidden className="text-primary" />
            ) : (
              <Copy aria-hidden />
            )}
          </Button>

          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Delete note"
              >
                <Trash2 aria-hidden />
              </Button>
            </AlertDialogTrigger>

            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete this note?</AlertDialogTitle>
                <AlertDialogDescription>
                  It disappears for everyone on this network immediately. This
                  can&apos;t be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>

              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  disabled={pending}
                  onClick={(event) => {
                    // Keep the dialog open while the mutation is in flight so a
                    // failure can be reported instead of silently swallowed.
                    event.preventDefault();
                    void onDelete();
                  }}
                >
                  {pending ? "Deleting…" : "Delete"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </article>
  );
}
