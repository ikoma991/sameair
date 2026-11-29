"use client";

import { useAction, useMutation } from "convex/react";
import { useCallback, useRef, useState } from "react";

import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { ensurePeer } from "@/lib/client/peer";
import { registerShare, unregisterShare } from "@/lib/client/share";
import { selectForStaging } from "@/lib/client/selection";
import {
  UploadCanceledError,
  percentOf,
  uploadToStorage,
} from "@/lib/client/upload";
import { parseAppError, toErrorMessage } from "@/lib/shared/errors";
import { useSession } from "./use-session";

/**
 * Staging and sharing files.
 *
 * A file is staged locally first: nothing is reserved until Share is pressed,
 * so a mistaken drop costs nothing. Sharing then reserves a slot server-side,
 * which is where the five-file and 100 MB limits are actually enforced.
 *
 * A pick or drop is all or nothing: a selection that does not fit the free
 * slots is refused whole, so the person chooses which files to keep rather than
 * the app choosing the first few. See `lib/client/selection.ts`.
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
  /**
   * True once the server holds a reservation for this file.
   *
   * From that moment the board already counts it against the five slots, so the
   * queue must stop counting it too. Without this, a slow cloud upload would
   * occupy two slots: one for its pending row and one for its staging entry.
   */
  reserved: boolean;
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
  /** Hide the current notice without touching the queue. */
  dismissNotice: () => void;
};

export function useUpload(filesInUse: number): UseUpload {
  const { status, token, identity, handleError } = useSession();
  const start = useAction(api.uploads.start);
  const complete = useAction(api.uploads.complete);
  const ready = useMutation(api.uploads.ready);
  const fail = useMutation(api.uploads.fail);
  const remove = useMutation(api.items.remove);
  const heartbeat = useMutation(api.presence.heartbeat);

  const [staged, setStaged] = useState<StagedFile[]>([]);
  const [sharing, setSharing] = useState(false);
  const [active, setActive] = useState<ActiveUpload | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The in-flight request, so Cancel can reach it from outside the loop.
  const abortRef = useRef<AbortController | null>(null);
  const cancelledRef = useRef(false);

  // Entries still waiting for a slot. A reserved entry is already on the board,
  // so counting it here as well would make one file use two of the five slots.
  const queued = staged.filter((entry) => !entry.reserved).length;

  const addFiles = useCallback(
    (files: File[]) => {
      const { accepted, problems } = selectForStaging(files, {
        filesInUse,
        queued,
      });

      if (accepted.length > 0) {
        setStaged((current) => [
          ...current,
          ...accepted.map((file) => ({
            key: newKey(),
            file,
            keepInCloud: false,
            reserved: false,
          })),
        ]);
      }

      setNotice(problems.length > 0 ? problems.join(" ") : null);
    },
    [filesInUse, queued],
  );

  const removeStaged = useCallback((key: string) => {
    setStaged((current) => current.filter((entry) => entry.key !== key));
    setNotice(null);
  }, []);

  const dismissNotice = useCallback(() => setNotice(null), []);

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

    // A direct share is served by this tab, so the signaling socket must be
    // open before the reservation exists: a row that nothing can connect to
    // would sit on the board as "LAN only" until the sweep deleted it.
    let peerId: string | null = null;

    try {
      peerId = (await ensurePeer()).id;

      // Register the peer before the row: `downloadInfo` only offers the direct
      // route once this tab's presence row carries the id, so a reservation
      // made first would look offline to every other device until the next beat.
      // Failure here is not fatal — the reservation still makes sense once the
      // heartbeat lands — so a transient error is ignored.
      await heartbeat({
        token,
        deviceId: identity.deviceId,
        tabId: identity.tabId,
        peerId,
      }).catch(() => undefined);
    } catch {
      peerId = null;
    }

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
        if (!entry.keepInCloud && peerId === null) {
          throw new Error(
            "Direct sharing isn't available right now. Try again, or keep a cloud copy.",
          );
        }

        const reservation = await start({
          token,
          deviceId: identity.deviceId,
          ...(peerId === null ? {} : { peerId }),
          fileName: entry.file.name,
          mimeType: entry.file.type,
          size: entry.file.size,
          keepInCloud: entry.keepInCloud,
        });

        itemId = reservation.itemId;

        // The reservation is on the board now, so this entry stops counting
        // against the free slots; the board counts it from here on.
        setStaged((current) =>
          current.map((row) =>
            row.key === entry.key ? { ...row, reserved: true } : row,
          ),
        );

        // The sender keeps the only copy of a direct file; registering it is
        // what makes the reservation real. Until `ready` lands, other devices
        // see the row with Download disabled.
        if (reservation.p2pToken !== undefined) {
          registerShare(itemId, {
            file: entry.file,
            fileName: entry.file.name,
            mimeType: entry.file.type || "application/octet-stream",
            token: reservation.p2pToken,
            registeredAt: Date.now(),
          });
        }

        // A cloud copy can already be fetched over the LAN while its upload
        // runs, so readiness does not wait for the bucket.
        await ready({ token, deviceId: identity.deviceId, itemId });

        if (reservation.mode === "cloud") {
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

          const verified = await complete({ token, itemId });

          if (!verified.ok) {
            // The row was deleted (by this user, another device, or the sweep)
            // while the bytes were in flight; nothing is left to show.
            if (verified.code === "GONE") {
              unregisterShare(itemId);
              setStaged((current) =>
                current.filter((row) => row.key !== entry.key),
              );
              continue;
            }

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
            unregisterShare(itemId);
            await remove({ token, deviceId: identity.deviceId, itemId }).catch(
              () => undefined,
            );
          }

          setStaged((current) =>
            current.map((row) =>
              row.key === entry.key
                ? { ...row, reserved: false, error: "Upload canceled." }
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

        // A direct item has nothing to fall back to, so a failure after the
        // reservation removes it instead of leaving a dead slot until timeout.
        if (itemId !== null) {
          unregisterShare(itemId);

          if (!entry.keepInCloud) {
            await remove({ token, deviceId: identity.deviceId, itemId }).catch(
              () => undefined,
            );
          }
        }

        const message = describeFailure(error);

        setStaged((current) =>
          current.map((row) =>
            row.key === entry.key
              ? { ...row, reserved: false, error: message }
              : row,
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
    heartbeat,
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
    dismissNotice,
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
