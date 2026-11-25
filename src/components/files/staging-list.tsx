"use client";

import { FileIcon, Share2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { StagedFile } from "@/hooks/use-upload";
import { formatBytes } from "@/lib/shared/format";

export type StagingListProps = {
  staged: StagedFile[];
  sharing: boolean;
  canShare: boolean;
  onRemove: (key: string) => void;
  onShare: () => void;
};

/**
 * Files waiting to be shared.
 *
 * Each row is independent: an oversized or rejected file shows its own message
 * and the others can still go. The cloud checkbox is rendered but not yet
 * active — the copy next to it says so rather than silently ignoring a click.
 */
export function StagingList({
  staged,
  sharing,
  canShare,
  onRemove,
  onShare,
}: StagingListProps) {
  if (staged.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Files ready to share"
      className="bg-card ring-foreground/10 flex flex-col gap-2 rounded-xl p-3 ring-1"
    >
      <ul className="flex flex-col divide-y">
        {staged.map((entry) => (
          <li
            key={entry.key}
            className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0"
          >
            <div className="flex items-center gap-2">
              <FileIcon
                aria-hidden
                className="text-muted-foreground size-4 shrink-0"
              />

              <div className="min-w-0 flex-1">
                <p
                  className="truncate text-sm font-medium"
                  title={entry.file.name}
                >
                  {entry.file.name}
                </p>
                <p className="text-muted-foreground text-[11px]">
                  {formatBytes(entry.file.size)}
                </p>
              </div>

              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => onRemove(entry.key)}
                disabled={sharing}
                aria-label={`Remove ${entry.file.name} from the queue`}
              >
                <X aria-hidden />
              </Button>
            </div>

            <label className="text-muted-foreground flex w-fit items-center gap-2 text-[11px]">
              <input
                type="checkbox"
                disabled
                className="accent-primary size-3.5"
              />
              Keep for 1 hour
              <span className="text-muted-foreground/70">
                (cloud copies come next)
              </span>
            </label>

            {entry.error === undefined ? null : (
              <p role="alert" className="text-destructive text-xs">
                {entry.error}
              </p>
            )}
          </li>
        ))}
      </ul>

      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground text-[11px]">
          Files stay on this network
        </p>

        <Button
          type="button"
          size="sm"
          disabled={!canShare || sharing}
          onClick={onShare}
        >
          <Share2 aria-hidden data-icon="inline-start" />
          {sharing
            ? "Sharing…"
            : `Share ${staged.length === 1 ? "file" : `${staged.length} files`}`}
        </Button>
      </div>
    </section>
  );
}
