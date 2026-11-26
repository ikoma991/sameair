"use client";

import { useAction } from "convex/react";
import { useCallback, useRef, useState } from "react";

import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { ensurePeer } from "@/lib/client/peer";
import { openCloudCopy, saveBlob } from "@/lib/client/save";
import { getShare } from "@/lib/client/share";
import { receiveFileFromPeer, TransferError } from "@/lib/client/transfer";
import { parseAppError } from "@/lib/shared/errors";
import { useSession } from "./use-session";

/**
 * Downloading one file, with the direct route tried first.
 *
 * The server answers with both routes when both exist; this hook picks. A
 * direct transfer has a five-second connection budget, so a sender that just
 * closed its tab costs a short wait before the cloud copy opens instead of
 * leaving the user staring at a spinner.
 *
 * A file this tab shared is already in memory: downloading it should not ask
 * the signaling server to connect a browser to itself.
 */

export type DownloadPhase =
  "connecting" | "direct" | "cloud" | "done" | "error";

export type DownloadStatus = {
  itemId: string;
  phase: DownloadPhase;
  /** 0–100; only meaningful while `phase === "direct"`. */
  percent: number;
  message: string | null;
};

export type UseDownload = {
  download: (item: { id: string; fileName: string }) => Promise<void>;
  /** The most recent download in this card, if any. */
  status: DownloadStatus | null;
};

export function useDownload(): UseDownload {
  const { token, handleError } = useSession();
  const downloadInfo = useAction(api.files.downloadInfo);

  const [status, setStatus] = useState<DownloadStatus | null>(null);
  const inFlight = useRef(false);

  const download = useCallback(
    async (item: { id: string; fileName: string }) => {
      if (token === null || inFlight.current) {
        return;
      }

      inFlight.current = true;

      const itemId = item.id as Id<"items">;
      const update = (next: Omit<DownloadStatus, "itemId">) => {
        setStatus({ itemId: item.id, ...next });
      };

      update({ phase: "connecting", percent: 0, message: null });

      try {
        // The sender's own copy is the fastest route and never touches WebRTC.
        const mine = getShare(item.id);

        if (mine !== undefined) {
          saveBlob(mine.file, item.fileName);
          update({ phase: "done", percent: 100, message: null });
          return;
        }

        const route = await downloadInfo({ token, itemId });

        if (route.p2p !== undefined) {
          try {
            update({ phase: "direct", percent: 0, message: null });

            const peer = await ensurePeer();
            const received = await receiveFileFromPeer(peer, {
              peerId: route.p2p.peerId,
              itemId: item.id,
              token: route.p2p.token,
              onProgress: (percent) =>
                update({ phase: "direct", percent, message: null }),
            });

            saveBlob(received.blob, item.fileName);
            update({ phase: "done", percent: 100, message: null });
            return;
          } catch (directFailure) {
            // No copy and no direct route means the user has to be told why.
            if (route.cloud === undefined) {
              throw directFailure;
            }
          }
        }

        if (route.cloud !== undefined) {
          update({ phase: "cloud", percent: 0, message: null });
          openCloudCopy(route.cloud.url);
          update({
            phase: "done",
            percent: 100,
            message: "Your browser is downloading the cloud copy.",
          });
          return;
        }

        throw new TransferError(
          "Nobody is serving this file any more. The sender left and no cloud copy was kept.",
        );
      } catch (error) {
        // A rejected session starts a re-derivation; the button can be pressed
        // again once the new token lands.
        if (handleError(error)) {
          return;
        }

        setStatus({
          itemId: item.id,
          phase: "error",
          percent: 0,
          message: describeDownloadError(error),
        });
      } finally {
        inFlight.current = false;
      }
    },
    [token, downloadInfo, handleError],
  );

  return { download, status };
}

function describeDownloadError(error: unknown): string {
  const appError = parseAppError(error);

  if (appError !== null) {
    return appError.message;
  }

  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }

  return "The download failed. Try again.";
}
