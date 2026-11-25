"use client";

import { useAction, useMutation } from "convex/react";
import { useCallback, useRef, useState } from "react";

import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { getPeerId } from "@/lib/client/peer-id";
import {
  UploadCanceledError,
  percentOf,
  uploadToStorage,
} from "@/lib/client/upload";
import { MAX_FILES_PER_SPACE, MAX_FILE_BYTES } from "@/lib/constants";
import { parseAppError, toErrorMessage } from "@/lib/shared/errors";
import { formatBytes } from "@/lib/shared/format";
import { useSession } from "./use-session";

/**
 * Staging and sharing files.
 *
 * A file is staged locally first: nothing is reserved until Share is pressed,
 * so a mistaken drop costs nothing. Sharing then reserves a slot server-side,
 * which is where the five-file and 100 MB limits are actually enforced.
 *
 * Files are shared one at a time. A space holds five, so the queue is tiny and
 * a per-file error can be shown next to the file instead of failing the batch.
 * A cloud copy is the slow part — the browser PUTs the bytes itself and reports
 * progress, and only after storage confirms the object does the item become
 * downloadable.
 */

export type StagedFile = {
  /** Local identity for React keys; not sent anywhere. */
  key: string;
  file: File;
  /** Off by default: a direct share costs no storage and no upload time. */
  keepInCloud: boolean;
  /** Why this file did not share, if it did not. */
  error?: string;
};

/** The upload currently moving bytes, for a progress row. */
export type ActiveUpload = {
  key: string;
  /** 0–100. */
  percent: number;
};

export type UseUpload = {
  staged: StagedFile[];
  addFiles: (files: File[]) => void;
  removeStaged: (key: string) => void;
  toggleKeepInCloud: (key: string) => void;
  shareAll: () => Promise<void>;
  /** Abort the in-flight cloud upload and drop its reservation. */
  cancelUpload: () => void;
  sharing: boolean;
  active: ActiveUpload | null;
  /** Why some files were not staged, or a share-level problem. */
  notice: string | null;
};

export function useUpload(filesInUse: number): UseUpload {
  const { status, token, identity, handleError } = useSession();
  const start = useAction(api.uploads.start);
  const complete = useAction(api.uploads.complete);
  const ready = useMutation(api.uploads.ready);
  const fail = useMutation(api.uploads.fail);
  const remove = useMutation(api.items.remove);

  const [staged, setStaged] = useState<StagedFile[]>([]);
  const [sharing, setSharing] = useState(false);
  const [active, setActive] = useState<ActiveUpload | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The in-flight request, so Cancel can reach it from outside the loop.
  const abortRef = useRef<AbortController | null>(null);
  const cancelledRef = useRef(false);

  const freeSlots = Math.max(0, MAX_FILES_PER_SPACE - filesInUse);

  const addFiles = useCallback(
    (files: File[]) => {
      const room = Math.max(0, freeSlots - staged.length);
      const accepted: StagedFile[] = [];
      const problems: string[] = [];

      let empty = 0;
      let oversized = 0;
      let overflow = 0;

      for (const file of files) {
        // A dropped directory arrives as a zero-byte entry; an empty file is
        // rejected by the server too, so both are stopped here.
        if (file.size === 0) {
          empty += 1;
          continue;
        }

        if (file.size > MAX_FILE_BYTES) {
          oversized += 1;
          continue;
        }

        if (accepted.length >= room) {
          overflow += 1;
          continue;
        }

        accepted.push({ key: newKey(), file, keepInCloud: false });
      }

      if (accepted.length > 0) {
        setStaged((current) => [...current, ...accepted]);
      }

      if (empty > 0) {
        problems.push("Empty files and folders can't be shared.");
      }

      if (oversized > 0) {
        problems.push(
          `Files are limited to ${formatBytes(MAX_FILE_BYTES)} each.`,
        );
      }

      if (overflow > 0) {
        problems.push(
          room === 0
            ? `All ${MAX_FILES_PER_SPACE} slots are taken. Delete a file to make room.`
            : `Only ${room} more ${room === 1 ? "file fits" : "files fit"} right now.`,
        );
      }

      setNotice(problems.length > 0 ? problems.join(" ") : null);
    },
    [freeSlots, staged.length],
  );

  const removeStaged = useCallback((key: string) => {
    setStaged((current) => current.filter((entry) => entry.key !== key));
    setNotice(null);
  }, []);

  const toggleKeepInCloud = useCallback((key: string) => {
    setStaged((current) =>
      current.map((entry) =>
        entry.key === key
          ? { ...entry, keepInCloud: !entry.keepInCloud, error: undefined }
          : entry,
      ),
    );
  }, []);

  const cancelUpload = useCallback(() => {
    cancelledRef.current = true;
    abortRef.current?.abort();
  }, []);

  const shareAll = useCallback(async () => {
    if (
      status !== "ready" ||
      token === null ||
      identity === null ||
      sharing ||
      staged.length === 0
    ) {
      return;
    }

    const peerId = getPeerId();
    const batch = staged;

    cancelledRef.current = false;
    setSharing(true);
    setNotice(null);

    for (const entry of batch) {
      if (cancelledRef.current) {
        break;
      }

      let itemId: Id<"items"> | null = null;

      try {
        const reservation = await start({
          token,
          deviceId: identity.deviceId,
          peerId,
          fileName: entry.file.name,
          mimeType: entry.file.type,
          size: entry.file.size,
          keepInCloud: entry.keepInCloud,
        });

        itemId = reservation.itemId;

        if (reservation.mode === "p2p") {
          // The listener is registered as soon as the reservation comes back;
          // until then other devices see the row with Download disabled.
          await ready({ token, itemId: reservation.itemId });
        } else {
          if (reservation.upload === undefined) {
            throw new Error("The cloud copy couldn't be prepared.");
          }

          const controller = new AbortController();
          abortRef.current = controller;

          setActive({ key: entry.key, percent: 0 });

          await uploadToStorage({
            url: reservation.upload.url,
            method: reservation.upload.method,
            headers: reservation.upload.headers,
            file: entry.file,
            signal: controller.signal,
            onProgress: (progress) =>
              setActive({ key: entry.key, percent: percentOf(progress) }),
          });

          abortRef.current = null;

          const verified = await complete({
            token,
            itemId: reservation.itemId,
          });

          if (!verified.ok) {
            throw new Error(verified.warning ?? "The cloud copy failed.");
          }
        }

        setStaged((current) => current.filter((row) => row.key !== entry.key));
      } catch (error) {
        // A rejected token starts a re-derivation; keep the rest staged so the
        // user can press Share again once the session recovers.
        if (handleError(error)) {
          break;
        }

        if (error instanceof UploadCanceledError) {
          // Cancel means "stop and clean up": the reservation must not hold a
          // slot or a share of the cloud ledger.
          if (itemId !== null) {
            await remove({ token, itemId }).catch(() => undefined);
          }

          setStaged((current) =>
            current.map((row) =>
              row.key === entry.key
                ? { ...row, error: "Upload canceled." }
                : row,
            ),
          );

          break;
        }

        // A failed cloud copy may survive as a direct item when the sender is
        // still serving it; `fail` decides and answers with what happened.
        if (itemId !== null && entry.keepInCloud) {
          try {
            const settled = await fail({ token, itemId });

            if (settled.kept) {
              setStaged((current) =>
                current.filter((row) => row.key !== entry.key),
              );
              setNotice(
                "Cloud copy failed — the file is still available while this tab stays open.",
              );
              continue;
            }
          } catch {
            // A failed cleanup is the sweep's problem; report the upload error.
          }
        }

        const message = describeFailure(error);

        setStaged((current) =>
          current.map((row) =>
            row.key === entry.key ? { ...row, error: message } : row,
          ),
        );
      } finally {
        abortRef.current = null;
        setActive(null);
      }
    }

    setSharing(false);
  }, [
    status,
    token,
    identity,
    sharing,
    staged,
    start,
    ready,
    complete,
    fail,
    remove,
    handleError,
  ]);

  return {
    staged,
    addFiles,
    removeStaged,
    toggleKeepInCloud,
    shareAll,
    cancelUpload,
    sharing,
    active,
    notice,
  };
}

/**
 * A message that helps, whichever layer failed.
 *
 * A Convex rejection carries a structured `code`/`message`; a storage failure is
 * a plain `Error` raised by the XHR wrapper, whose message ("Storage rejected the
 * upload (403)") is the only explanation the user will get. Prefer both over the
 * generic fallback.
 */
function describeFailure(error: unknown): string {
  const app = parseAppError(error);

  if (app !== null) {
    return app.message;
  }

  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }

  return toErrorMessage(error);
}

function newKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
