"use client";

import { Download, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useDownload } from "@/hooks/use-download";

export type DownloadButtonProps = {
  itemId: string;
  fileName: string;
  /**
   * False when there is no route at all: still preparing, or a direct-only
   * file whose sender is offline.
   */
  enabled: boolean;
  disabledReason?: string;
};

/**
 * One file's download control.
 *
 * The label doubles as the progress display: a separate bar would be noise on
 * a card that already has a badge and a countdown. The error stays on the card
 * so a failed attempt explains itself without a toast.
 */
export function DownloadButton({
  itemId,
  fileName,
  enabled,
  disabledReason,
}: DownloadButtonProps) {
  const { download, status } = useDownload();

  const mine = status?.itemId === itemId ? status : null;
  const phase = mine?.phase ?? null;
  const busy =
    phase === "connecting" || phase === "direct" || phase === "cloud";

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        type="button"
        size="sm"
        variant={phase === "error" ? "outline" : "default"}
        disabled={!enabled || busy}
        title={enabled ? undefined : disabledReason}
        onClick={() => {
          void download({ id: itemId, fileName });
        }}
      >
        {busy ? (
          <Loader2 aria-hidden className="animate-spin" />
        ) : (
          <Download aria-hidden />
        )}
        {labelFor(phase, mine?.percent ?? 0)}
      </Button>

      {phase === "direct" ? (
        <span className="text-muted-foreground text-[11px] tabular-nums">
          {mine?.percent ?? 0}%
        </span>
      ) : null}

      {phase === "error" && mine !== null && mine.message !== null ? (
        <p
          role="alert"
          className="text-destructive max-w-48 text-right text-[11px]"
        >
          {mine.message}
        </p>
      ) : null}

      {phase === "done" && mine !== null && mine.message !== null ? (
        <p className="text-muted-foreground max-w-48 text-right text-[11px]">
          {mine.message}
        </p>
      ) : null}
    </div>
  );
}

function labelFor(phase: string | null, percent: number): string {
  switch (phase) {
    case "connecting":
      return "Connecting…";
    case "direct":
      return `Downloading ${percent}%`;
    case "cloud":
      return "Opening copy…";
    case "done":
      return "Download again";
    case "error":
      return "Try again";
    default:
      return "Download";
  }
}
