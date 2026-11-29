"use client";

import { cn } from "cn";
import { useQuery } from "convex/react";
import { Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { api } from "../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import { useBoard } from "@/hooks/use-board";
import { useNow } from "@/hooks/use-now";
import { useSession } from "@/hooks/use-session";
import { useUpload } from "@/hooks/use-upload";
import { pruneShares } from "@/lib/client/share";
import { MAX_FILES_PER_SPACE, MAX_FILE_BYTES } from "@/lib/constants";
import { formatBytes } from "@/lib/shared/format";

import { FileCard } from "./file-card";
import { StagingList } from "./staging-list";

/**
 * The files board.
 *
 * Staging is local until Share is pressed, so a mistaken drop costs no
 * server-side slot. A selection that does not fit the free slots is refused
 * whole and explained, instead of quietly keeping the first few files: the
 * person decides which files to keep, not the app.
 */
export function FilesTab() {
  const { status, identity } = useSession();
  const { items, devices } = useBoard();
  const now = useNow();

  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  // A direct-only deployment (no bucket configured) must not offer the
  // checkbox; the server would reject every checked file.
  const cloud = useQuery(api.uploads.cloudStatus, {});
  const cloudAvailable = cloud?.available === true;

  const labels = new Map(
    (devices?.devices ?? []).map((device) => [device.deviceId, device.label]),
  );

  // Only online peers are returned, so a missing id means "nobody to connect
  // to" — the same answer as an explicitly offline peer.
  const onlinePeers = new Set(
    (devices?.peers ?? []).map((peer) => peer.peerId),
  );

  // Expired cloud copies are hidden the moment their countdown ends; the cron
  // removes the row within a minute and frees the slot.
  const files = (items?.items ?? [])
    .flatMap((item) =>
      item.kind === "file" &&
      (item.expiresAt === undefined || item.expiresAt > now)
        ? [item]
        : [],
    )
    .reverse();

  // Every file this tab shared is held in memory so it can be served. Once a
  // row leaves the board — deleted, expired, or removed by another device —
  // its `File` should stop occupying memory. A joined key keeps this effect
  // from running on every render.
  const liveIds = files.map((file) => file.id).join(",");

  useEffect(() => {
    pruneShares(new Set(liveIds.length === 0 ? [] : liveIds.split(",")));
  }, [liveIds]);

  const {
    staged,
    addFiles,
    removeStaged,
    toggleKeepInCloud,
    shareAll,
    cancelUpload,
    sharing,
    active,
    notice,
    dismissNotice,
  } = useUpload(files.length);

  const full = files.length >= MAX_FILES_PER_SPACE;

  function onDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);

    if (full) {
      return;
    }

    // A dropped folder arrives as a zero-byte entry. Ignore entries the
    // browser identifies as directories; anything it cannot identify falls
    // through to the zero-byte check in the hook.
    const dropped = [...event.dataTransfer.files].filter((_file, index) => {
      const entry = readEntry(event.dataTransfer.items[index]);

      return entry === null || !entry.isDirectory;
    });

    addFiles(dropped);
  }

  return (
    <section aria-labelledby="files-heading" className="flex flex-col gap-4">
      <div className="flex items-baseline justify-between gap-3">
        <h1 id="files-heading" className="text-lg font-semibold tracking-tight">
          Files
        </h1>
        <p className="text-muted-foreground text-xs tabular-nums">
          {files.length} of {MAX_FILES_PER_SPACE} slots used
        </p>
      </div>

      <div
        onDragOver={(event) => {
          event.preventDefault();

          if (!full) {
            setDragging(true);
          }
        }}
        onDragLeave={(event) => {
          if (
            !event.currentTarget.contains(event.relatedTarget as Node | null)
          ) {
            setDragging(false);
          }
        }}
        onDrop={onDrop}
        aria-disabled={full}
        className={cn(
          "flex flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-6 text-center transition-colors",
          dragging && "border-primary bg-primary/5",
          full && "opacity-60",
        )}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          tabIndex={-1}
          className="sr-only"
          onChange={(event) => {
            addFiles([...(event.target.files ?? [])]);
            // Allow picking the same file again after removing it.
            event.target.value = "";
          }}
        />

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={full}
          onClick={() => inputRef.current?.click()}
        >
          <Upload aria-hidden data-icon="inline-start" />
          Choose files
        </Button>

        <p className="text-muted-foreground text-xs">
          {full
            ? "All slots are in use. Delete a file to share another."
            : `or drop them here · ${formatBytes(MAX_FILE_BYTES)} each, ${MAX_FILES_PER_SPACE} max`}
        </p>
      </div>

      <div aria-live="polite" className="flex flex-col gap-2">
        {notice ? (
          <div className="text-destructive flex w-fit max-w-full items-center gap-2 text-xs">
            <p>{notice}</p>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground shrink-0"
              onClick={dismissNotice}
              aria-label="Dismiss message"
            >
              <X aria-hidden />
            </Button>
          </div>
        ) : null}

        <StagingList
          staged={staged}
          sharing={sharing}
          active={active}
          cloudAvailable={cloudAvailable}
          canShare={status === "ready" && identity !== null}
          onRemove={removeStaged}
          onToggleKeep={toggleKeepInCloud}
          onCancel={cancelUpload}
          onShare={() => void shareAll()}
        />
      </div>

      <h2 className="mt-2 text-sm font-medium">Shared</h2>

      {status === "ready" && items !== undefined && files.length === 0 ? (
        <p className="border-border text-muted-foreground rounded-xl border border-dashed px-4 py-8 text-center text-sm">
          No files yet. Open SameAir on another device connected to this Wi-Fi.
        </p>
      ) : null}

      {files.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {files.map((file) => (
            <li key={file.id}>
              <FileCard
                id={file.id}
                fileName={file.fileName ?? "file"}
                sizeBytes={file.sizeBytes ?? 0}
                storage={file.storage === "cloud" ? "cloud" : "p2p"}
                b2State={file.b2State}
                ready={file.ready}
                author={labels.get(file.deviceId) ?? "Another device"}
                isOwn={file.deviceId === identity?.deviceId}
                senderOnline={
                  file.peerId !== undefined && onlinePeers.has(file.peerId)
                }
                createdAt={file.createdAt}
                expiresAt={file.expiresAt}
                now={now}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** Minimal shape of `DataTransferItem.webkitGetAsEntry`, which lib.dom omits. */
type DirectoryEntry = { isDirectory: boolean };

function readEntry(item: DataTransferItem | undefined): DirectoryEntry | null {
  if (item === undefined) {
    return null;
  }

  const getter = (
    item as DataTransferItem & {
      webkitGetAsEntry?: () => DirectoryEntry | null;
    }
  ).webkitGetAsEntry;

  if (typeof getter !== "function") {
    return null;
  }

  try {
    return getter.call(item);
  } catch {
    // Sandboxed or cross-origin drag: fall back to the size check.
    return null;
  }
}
