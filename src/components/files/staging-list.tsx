"use client";

import { FileIcon, Share2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { ActiveUpload, StagedFile } from "@/hooks/use-upload";
import { formatBytes } from "@/lib/shared/format";

export type StagingListProps = {
  staged: StagedFile[];
  sharing: boolean;
  /** The upload currently moving bytes, if any. */
  active: ActiveUpload | null;
  /** False when this deployment has no bucket, which hides the opt-in. */
  cloudAvailable: boolean;
  canShare: boolean;
  onRemove: (key: string) => void;
  onToggleKeep: (key: string) => void;
  onCancel: () => void;
  onShare: () => void;
};

/**
 * Files waiting to be shared.
 *
 * Each row is independent: an oversized or rejected file shows its own message
 * and the others can still go. "Keep for 1 hour" is per file and off by
 * default — a direct share costs no storage and starts instantly, so opting in
 * should be a deliberate click.
 */
export function StagingList({
  staged,
  sharing,
  active,
  cloudAvailable,
  canShare,
  onRemove,
  onToggleKeep,
  onCancel,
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
        {staged.map((entry) => {
          const uploading = active?.key === entry.key;

          return (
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
                  checked={entry.keepInCloud}
                  disabled={sharing || !cloudAvailable}
                  onChange={() => onToggleKeep(entry.key)}
                  className="accent-primary size-3.5"
                />
                Keep for 1 hour
                <span className="text-muted-foreground/70">
                  {cloudAvailable
                    ? "(uploads a private cloud copy)"
                    : "(cloud copies aren't configured on this server)"}
                </span>
              </label>

              {uploading ? (
                <div className="flex items-center gap-2">
                  <progress
                    aria-label={`Uploading ${entry.file.name}`}
                    max={100}
                    value={active.percent}
                    className="accent-primary h-1.5 flex-1"
                  />
                  <span className="text-muted-foreground w-8 text-right text-[11px] tabular-nums">
                    {active.percent}%
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onCancel}
                  >
                    Cancel
                  </Button>
                </div>
              ) : null}

              {entry.error === undefined ? null : (
                <p role="alert" className="text-destructive text-xs">
                  {entry.error}
                </p>
              )}
            </li>
          );
        })}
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
