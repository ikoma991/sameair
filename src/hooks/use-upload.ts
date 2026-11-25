"use client";

import { useAction, useMutation } from "convex/react";
import { useCallback, useState } from "react";

import { api } from "../../convex/_generated/api";
import { getPeerId } from "@/lib/client/peer-id";
import { MAX_FILES_PER_SPACE, MAX_FILE_BYTES } from "@/lib/constants";
import { toErrorMessage } from "@/lib/shared/errors";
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
 * Cloud uploads will move to two concurrent XHR requests in the next phase;
 * this path never uploads bytes at all.
 */

export type StagedFile = {
  /** Local identity for React keys; not sent anywhere. */
  key: string;
  file: File;
  /** Why this file did not share, if it did not. */
  error?: string;
};

export type UseUpload = {
  staged: StagedFile[];
  addFiles: (files: File[]) => void;
  removeStaged: (key: string) => void;
  shareAll: () => Promise<void>;
  sharing: boolean;
  /** Why some files were not staged, or a share-level problem. */
  notice: string | null;
};

export function useUpload(filesInUse: number): UseUpload {
  const { status, token, identity, handleError } = useSession();
  const start = useAction(api.uploads.start);
  const ready = useMutation(api.uploads.ready);

  const [staged, setStaged] = useState<StagedFile[]>([]);
  const [sharing, setSharing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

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

        accepted.push({ key: newKey(), file });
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

    setSharing(true);
    setNotice(null);

    for (const entry of batch) {
      try {
        const { itemId } = await start({
          token,
          deviceId: identity.deviceId,
          peerId,
          fileName: entry.file.name,
          mimeType: entry.file.type,
          size: entry.file.size,
          keepInCloud: false,
        });

        // The listener is registered as soon as the reservation comes back;
        // until then other devices see the row with Download disabled.
        await ready({ token, itemId });

        setStaged((current) => current.filter((row) => row.key !== entry.key));
      } catch (error) {
        // A rejected token starts a re-derivation; keep the rest staged so the
        // user can press Share again once the session recovers.
        if (handleError(error)) {
          break;
        }

        const message = toErrorMessage(error);

        setStaged((current) =>
          current.map((row) =>
            row.key === entry.key ? { ...row, error: message } : row,
          ),
        );
      }
    }

    setSharing(false);
  }, [status, token, identity, sharing, staged, start, ready, handleError]);

  return { staged, addFiles, removeStaged, shareAll, sharing, notice };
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
