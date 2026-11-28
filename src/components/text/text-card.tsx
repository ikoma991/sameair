"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { DeleteItemButton } from "@/components/delete-item-button";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/client/clipboard";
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
  const [copied, setCopied] = useState(false);

  async function onCopy() {
    if (await copyText(text)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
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

          <DeleteItemButton
            itemId={id}
            ariaLabel="Delete note"
            title="Delete this note?"
            description="It disappears for everyone on this network immediately. This can't be undone."
          />
        </div>
      </div>
    </article>
  );
}
