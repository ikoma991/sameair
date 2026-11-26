"use client";

import { useMutation } from "convex/react";
import { FileIcon, Trash2 } from "lucide-react";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useSession } from "@/hooks/use-session";
import { getShare } from "@/lib/client/share";
import { toErrorMessage } from "@/lib/shared/errors";
import { formatAge, formatBytes, formatCountdown } from "@/lib/shared/format";

import { DownloadButton } from "./download-button";

export type FileCardProps = {
  id: string;
  fileName: string;
  sizeBytes: number;
  storage: "p2p" | "cloud";
  b2State?: "none" | "pending" | "ready" | "failed";
  ready: boolean;
  author: string;
  isOwn: boolean;
  /** True while the sender's peer is live, so a direct fetch is possible. */
  senderOnline: boolean;
  createdAt: number;
  expiresAt?: number;
  /** Shared ticking clock, so every card counts down from one instant. */
  now: number;
};

/**
 * One file on the board.
 *
 * The badge answers "can I get this later?" — a LAN-only file dies with the
 * sender's tab, a kept one survives it for an hour. Pending rows are visible
 * while the slot is reserved, with no download offered yet.
 */
export function FileCard({
  id,
  fileName,
  sizeBytes,
  storage,
  b2State,
  ready,
  author,
  isOwn,
  senderOnline,
  createdAt,
  expiresAt,
  now,
}: FileCardProps) {
  const { token, identity, handleError } = useSession();
  const remove = useMutation(api.items.remove);

  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const badge = describeState({ storage, b2State, ready, senderOnline });

  // This tab may be holding the only copy of a direct file, which is a route
  // even when `board.devices` has not caught up yet. `isOwn` is not enough: a
  // reloaded tab still shares the device id but no longer has the `File`.
  const localShare = getShare(id) !== undefined;

  // A direct file dies with its sender's tab; a kept one survives it. The
  // button is disabled only when neither route exists, rather than letting a
  // click discover it.
  const canDownload =
    ready && (localShare || senderOnline || b2State === "ready");
  const disabledReason = !ready
    ? "This file is still being prepared."
    : "The sender is offline and no cloud copy was kept.";

  async function onDelete() {
    if (token === null || identity === null) {
      return;
    }

    setPending(true);
    setError(null);

    try {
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
      <div className="flex items-start gap-3">
        <FileIcon
          aria-hidden
          className="text-muted-foreground mt-0.5 size-5 shrink-0"
        />

        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={fileName}>
            {fileName}
          </p>

          <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
            <span className="tabular-nums">{formatBytes(sizeBytes)}</span>
            <span aria-hidden>·</span>
            <span className="max-w-40 truncate">
              {author}
              {isOwn ? " (you)" : ""}
            </span>
            <span aria-hidden>·</span>
            <span>{formatAge(now - createdAt)}</span>
          </div>
        </div>

        <Badge variant={badge.variant}>{badge.label}</Badge>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground text-[11px]">
          {badge.detail(now, expiresAt)}
        </span>

        <div className="flex items-center gap-1">
          <DownloadButton
            itemId={id}
            fileName={fileName}
            enabled={canDownload}
            disabledReason={disabledReason}
          />

          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Delete ${fileName}`}
              >
                <Trash2 aria-hidden />
              </Button>
            </AlertDialogTrigger>

            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete this file?</AlertDialogTitle>
                <AlertDialogDescription>
                  It disappears for everyone on this network immediately
                  {storage === "cloud"
                    ? ", and any cloud copy is deleted."
                    : "."}{" "}
                  This can&apos;t be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>

              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  disabled={pending}
                  onClick={(event) => {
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

type BadgeVariant = "default" | "secondary" | "destructive" | "outline";

function describeState(item: {
  storage: "p2p" | "cloud";
  b2State?: "none" | "pending" | "ready" | "failed";
  ready: boolean;
  senderOnline: boolean;
}): {
  label: string;
  variant: BadgeVariant;
  detail: (now: number, expiresAt?: number) => string;
} {
  // A cloud upload in flight may already be serving over the LAN fast path, so
  // the badge describes the copy, not the readiness, whenever one is pending.
  if (item.b2State === "pending") {
    return {
      label: "Uploading",
      variant: "secondary",
      detail: () =>
        item.senderOnline
          ? "LAN fast path while the cloud copy uploads"
          : "Uploading the cloud copy…",
    };
  }

  if (!item.ready) {
    return {
      label: "Preparing",
      variant: "secondary",
      detail: () => "Getting ready to share directly…",
    };
  }

  // A failed copy that kept the transfer is a direct item now: the badge says
  // why it will disappear with the sender's tab.
  if (item.b2State === "failed") {
    return {
      label: "Cloud copy failed",
      variant: "destructive",
      detail: () => "Available while the sender's tab stays open",
    };
  }

  if (item.storage === "p2p") {
    // The sweep removes a dead direct item within a minute; until then, say
    // why it cannot be fetched instead of failing on click.
    if (!item.senderOnline) {
      return {
        label: "Sender offline",
        variant: "destructive",
        detail: () => "No cloud copy was kept",
      };
    }

    return {
      label: "LAN only",
      variant: "outline",
      detail: () => "Available while the sender's tab stays open",
    };
  }

  return {
    label: "Kept",
    variant: "default",
    detail: (now, expiresAt) => {
      const left =
        expiresAt === undefined
          ? "Cloud copy available"
          : `${formatCountdown(expiresAt - now)} left`;

      return item.senderOnline ? `LAN fast path · ${left}` : left;
    },
  };
}
