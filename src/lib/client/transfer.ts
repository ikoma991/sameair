import type { DataConnection, Peer } from "peerjs";

import { MAX_FILE_BYTES } from "../shared/limits";

/**
 * The direct-transfer protocol.
 *
 * A receiver opens a data channel, then the first message it sends is the
 * per-item token it got from `files.downloadInfo`. The sender — which holds the
 * same token from `uploads.start` and never sees the server secret — compares
 * the two before sending a byte. The token stops a random PeerJS peer that
 * guessed an id from pulling a file; WebRTC's DTLS is what keeps the bytes
 * private.
 *
 * After the handshake the sender streams fixed-size chunks with backpressure,
 * so a fast disk cannot outrun a slow phone. The receiver caps the total at the
 * size the sender announced *and* at the 100 MiB file limit, so a malicious or
 * buggy sender cannot exhaust its memory.
 */

/** Small enough for every browser's SCTP message ceiling. */
export const CHUNK_BYTES = 64 * 1024;

/** Pause the sender while this much is queued in the data channel. */
const HIGH_WATER_BYTES = 8 * 1024 * 1024;

/** Resume once the queue drains below this. */
const LOW_WATER_BYTES = 1024 * 1024;

/** How long a receiver waits for the data channel to open. */
export const CONNECT_TIMEOUT_MS = 5_000;

/** How long either side waits for the next control message. */
export const HANDSHAKE_TIMEOUT_MS = 10_000;

/** A transfer with no bytes for this long is treated as dead. */
export const IDLE_TIMEOUT_MS = 60_000;

/**
 * Re-ask if no `accept` arrived.
 *
 * The receiver can start sending the moment its channel opens, which is the
 * same instant the sender learns about the connection. A request that lands
 * before the sender attached its listener is silently dropped by the data
 * channel, so asking again shortly after is cheaper than making every user
 * wait for the handshake timeout.
 */
const REQUEST_RETRY_MS = 1_500;

export type TransferRequest = {
  type: "request";
  itemId: string;
  token: string;
};

export type TransferAccept = {
  type: "accept";
  size: number;
  fileName: string;
  mimeType: string;
};

export type TransferReject = {
  type: "reject";
  reason: string;
};

export type TransferDone = { type: "done" };

export type ShareEntry = {
  /** Kept in memory for the life of the share; that is what "direct" means. */
  file: Blob;
  fileName: string;
  mimeType: string;
  /** Minted by `uploads.start`, verified here. */
  token: string;
  /** When this tab started serving it; used to prune without racing `ready`. */
  registeredAt: number;
};

export type ReceivedFile = {
  blob: Blob;
  fileName: string;
  mimeType: string;
  size: number;
};

export class TransferError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransferError";
  }
}

/* -------------------------------------------------------------------------- */
/* Messages                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Compare a presented token with the one this tab was issued.
 *
 * The comparison is length-constant so the loop never reveals where the first
 * difference is. The token is an HMAC value already handed to every device in
 * the network, so this is defence in depth rather than the security boundary.
 */
export function tokensMatch(expected: string, presented: string): boolean {
  if (expected.length !== presented.length) {
    return false;
  }

  let difference = 0;

  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected.charCodeAt(index) ^ presented.charCodeAt(index);
  }

  return difference === 0;
}

export function asTransferRequest(data: unknown): TransferRequest | null {
  if (!isControlObject(data) || data.type !== "request") {
    return null;
  }

  const { itemId, token } = data as Record<string, unknown>;

  if (
    typeof itemId !== "string" ||
    itemId.length === 0 ||
    itemId.length > 64 ||
    typeof token !== "string" ||
    token.length === 0 ||
    token.length > 256
  ) {
    return null;
  }

  return { type: "request", itemId, token };
}

export function asTransferAccept(data: unknown): TransferAccept | null {
  if (!isControlObject(data) || data.type !== "accept") {
    return null;
  }

  const { size, fileName, mimeType } = data as Record<string, unknown>;

  if (
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > MAX_FILE_BYTES ||
    typeof fileName !== "string" ||
    typeof mimeType !== "string"
  ) {
    return null;
  }

  return {
    type: "accept",
    size,
    fileName: fileName.slice(0, 255),
    mimeType: mimeType.slice(0, 255),
  };
}

export function asTransferReject(data: unknown): TransferReject | null {
  if (!isControlObject(data) || data.type !== "reject") {
    return null;
  }

  const { reason } = data as Record<string, unknown>;

  return {
    type: "reject",
    reason: typeof reason === "string" ? reason.slice(0, 200) : "unavailable",
  };
}

export function isTransferDone(data: unknown): boolean {
  return isControlObject(data) && data.type === "done";
}

function isControlObject(
  data: unknown,
): data is Record<string, unknown> & { type: string } {
  return (
    typeof data === "object" &&
    data !== null &&
    !(data instanceof ArrayBuffer) &&
    !ArrayBuffer.isView(data) &&
    !(typeof Blob !== "undefined" && data instanceof Blob) &&
    typeof (data as { type?: unknown }).type === "string"
  );
}

/** Normalize whatever PeerJS hands us into bytes, or `null` for a control. */
async function toBytes(data: unknown): Promise<Uint8Array<ArrayBuffer> | null> {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }

  if (ArrayBuffer.isView(data)) {
    // Copy a view into its own buffer: `BlobPart` cannot accept a view over a
    // possibly shared buffer, and PeerJS normally delivers a plain ArrayBuffer
    // anyway, so this branch is close to free.
    const copy = new Uint8Array(data.byteLength);
    copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));

    return copy;
  }

  if (typeof Blob !== "undefined" && data instanceof Blob) {
    return new Uint8Array(await data.arrayBuffer());
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* Receiver                                                                    */
/* -------------------------------------------------------------------------- */

export type ReceiveInput = {
  itemId: string;
  token: string;
  signal?: AbortSignal;
  /** Whole percentage of the announced size, 0–99 until the last byte. */
  onProgress?: (percent: number) => void;
};

/**
 * Ask a sender for a file over an established data channel.
 *
 * The listener is attached before the request goes out, so an `accept` followed
 * immediately by chunks cannot race it. Unknown control messages are ignored;
 * unexpected binary before an `accept` is an error.
 */
export function receiveOverConnection(
  connection: DataConnection,
  input: ReceiveInput,
): Promise<ReceivedFile> {
  return new Promise<ReceivedFile>((resolve, reject) => {
    let accepted: TransferAccept | null = null;
    let received = 0;
    let settled = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    let queue = Promise.resolve();

    const chunks: Uint8Array<ArrayBuffer>[] = [];

    const cleanup = () => {
      connection.off("data", onData);
      connection.off("close", onClose);
      connection.off("error", onError);

      if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
        idleTimer = undefined;
      }

      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }

      input.signal?.removeEventListener("abort", onAbort);
    };

    const finish = (error: Error | null, file?: ReceivedFile) => {
      if (settled) {
        return;
      }

      settled = true;
      cleanup();

      if (error !== null) {
        reject(error);
        return;
      }

      resolve(file as ReceivedFile);
    };

    const armTimer = (ms: number) => {
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
      }

      idleTimer = setTimeout(() => {
        finish(
          new TransferError(
            "The direct transfer stalled. Try again, or use the cloud copy if one was kept.",
          ),
        );
      }, ms);
    };

    const buildFile = (): ReceivedFile => {
      const accept = accepted as TransferAccept;

      return {
        blob: new Blob(chunks, {
          type: accept.mimeType || "application/octet-stream",
        }),
        fileName: accept.fileName,
        mimeType: accept.mimeType,
        size: received,
      };
    };

    const handle = async (data: unknown) => {
      if (settled) {
        return;
      }

      if (accepted === null) {
        const accept = asTransferAccept(data);

        if (accept !== null) {
          accepted = accept;

          if (retryTimer !== undefined) {
            clearTimeout(retryTimer);
            retryTimer = undefined;
          }

          armTimer(IDLE_TIMEOUT_MS);
          return;
        }

        const refusal = asTransferReject(data);

        if (refusal !== null) {
          finish(refusalError(refusal.reason));
          return;
        }

        finish(new TransferError("The sender didn't answer with a file."));
        return;
      }

      if (isTransferDone(data)) {
        // Every byte the sender promised must be here; a `done` before that
        // means the stream was cut short.
        if (received !== accepted.size) {
          finish(
            new TransferError(
              "The transfer ended before the file was complete.",
            ),
          );
          return;
        }

        input.onProgress?.(100);
        finish(null, buildFile());
        return;
      }

      const bytes = await toBytes(data);

      // A control message we do not know is harmless; a data channel is also
      // allowed to deliver an empty frame.
      if (bytes === null) {
        return;
      }

      if (settled) {
        return;
      }

      received += bytes.byteLength;

      if (received > accepted.size) {
        finish(
          new TransferError("The sender sent more data than it announced."),
        );
        return;
      }

      chunks.push(bytes);
      armTimer(IDLE_TIMEOUT_MS);
      input.onProgress?.(
        Math.min(99, Math.floor((received / accepted.size) * 100)),
      );
    };

    function onData(data: unknown) {
      // Serialize handling: `toBytes` can await a Blob, and two chunks must not
      // be appended out of order.
      queue = queue
        .then(() => handle(data))
        .catch((error: unknown) => {
          finish(
            error instanceof Error
              ? error
              : new TransferError("The direct transfer failed."),
          );
        });
    }

    function onClose() {
      // A `close` right after the last byte can beat a queued chunk and a final
      // `done` through the event loop. Let the queue drain first: if every
      // announced byte really arrived, the transfer did succeed.
      void queue.then(() => {
        if (settled) {
          return;
        }

        if (accepted !== null && received === accepted.size) {
          finish(null, buildFile());
          return;
        }

        finish(
          new TransferError(
            "The sender closed the connection before the file arrived.",
          ),
        );
      });
    }

    function onError() {
      finish(new TransferError("The direct transfer failed."));
    }

    function onAbort() {
      finish(new TransferError("Download canceled."));
    }

    connection.on("data", onData);
    connection.on("close", onClose);
    connection.on("error", onError);

    if (input.signal?.aborted) {
      onAbort();
      return;
    }

    input.signal?.addEventListener("abort", onAbort, { once: true });

    armTimer(HANDSHAKE_TIMEOUT_MS);

    function sendRequest() {
      if (settled) {
        return;
      }

      void Promise.resolve(connection.send(requestOf(input))).catch(
        (error: unknown) => {
          finish(
            error instanceof Error
              ? error
              : new TransferError("The request could not be sent."),
          );
        },
      );

      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
      }

      retryTimer = setTimeout(() => {
        retryTimer = undefined;

        if (settled || accepted !== null || retries >= 3) {
          return;
        }

        retries += 1;
        sendRequest();
      }, REQUEST_RETRY_MS);
    }

    sendRequest();
  });
}

function requestOf(input: ReceiveInput): TransferRequest {
  return { type: "request", itemId: input.itemId, token: input.token };
}

function refusalError(reason: string): TransferError {
  if (reason === "busy") {
    return new TransferError(
      "The sender is already sending another file. Try again in a moment.",
    );
  }

  if (reason === "token") {
    return new TransferError("The sender refused this download.");
  }

  return new TransferError("The sender could not provide this file.");
}

/**
 * Open a channel and receive one file.
 *
 * The connection timeout is deliberately short: when the sender's tab was
 * closed a moment ago the signaling server still knows the id for a while, and
 * the user should not wait for WebRTC to give up before the cloud copy opens.
 */
export async function receiveFileFromPeer(
  peer: Peer,
  input: ReceiveInput & { peerId: string },
): Promise<ReceivedFile> {
  if (receiverBusy) {
    throw new TransferError("Another download is already running.");
  }

  receiverBusy = true;

  const connection = peer.connect(input.peerId, { reliable: true });

  try {
    await waitForOpen(connection, CONNECT_TIMEOUT_MS, input.signal);

    return await receiveOverConnection(connection, input);
  } finally {
    receiverBusy = false;

    if (connection.open) {
      connection.close();
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Sender                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * One transfer per sender at a time.
 *
 * A phone receiving two 100 MiB streams would buffer both and likely be killed
 * by the OS. Refusing with "busy" is kinder than a transfer that dies halfway.
 */
let senderBusy = false;

/** One incoming download at a time, for the same memory reason. */
let receiverBusy = false;

/** Test seam: forget the busy flags between suites. */
export function resetTransferState(): void {
  senderBusy = false;
  receiverBusy = false;
}

/**
 * Serve one incoming connection.
 *
 * The first message is the request; nothing is sent until its token matches the
 * one this tab was issued for that item. After the accept, bytes are streamed
 * with backpressure and the transfer ends with an explicit `done`, so the
 * receiver can distinguish "finished" from "the sender vanished".
 */
export async function serveFile(
  connection: DataConnection,
  lookup: (itemId: string) => ShareEntry | undefined,
): Promise<void> {
  if (senderBusy) {
    void sendControl(connection, {
      type: "reject",
      reason: "busy",
    }).catch(() => undefined);
    closeQuietly(connection);
    return;
  }

  senderBusy = true;

  try {
    await runSender(connection, lookup);
  } catch {
    // The receiver decides what to show; a broken channel has nobody to tell.
  } finally {
    senderBusy = false;
    closeQuietly(connection);
  }
}

/** Drive one sender-side transfer to completion. */
async function runSender(
  connection: DataConnection,
  lookup: (itemId: string) => ShareEntry | undefined,
): Promise<void> {
  if (!connection.open) {
    await waitForOpen(connection, CONNECT_TIMEOUT_MS);
  }

  const request = await readRequest(connection);

  if (request === null) {
    return;
  }

  const entry = lookup(request.itemId);

  if (entry === undefined) {
    await sendControl(connection, {
      type: "reject",
      reason: "unknown",
    });
    return;
  }

  if (!tokensMatch(entry.token, request.token)) {
    await sendControl(connection, { type: "reject", reason: "token" });
    return;
  }

  await sendControl(connection, {
    type: "accept",
    size: entry.file.size,
    fileName: entry.fileName,
    mimeType: entry.mimeType,
  });

  const channel = connection.dataChannel;

  if (channel !== undefined) {
    channel.bufferedAmountLowThreshold = LOW_WATER_BYTES;
  }

  let offset = 0;

  while (offset < entry.file.size) {
    if (!connection.open) {
      return;
    }

    await drain(channel);

    const chunk = await entry.file
      .slice(offset, offset + CHUNK_BYTES)
      .arrayBuffer();

    if (!connection.open) {
      return;
    }

    await Promise.resolve(connection.send(chunk));
    offset += chunk.byteLength;
  }

  await sendControl(connection, { type: "done" });

  // Give the final control message a moment to leave the queue before the
  // channel is torn down; `close({ flush: true })` alone is not reliable on
  // every browser.
  await delay(150);
}

/**
 * Wait for the first `request` message, or give up.
 *
 * The listener is removed as soon as it fires: later messages on this channel
 * are the receiver's business, not another request.
 */
function readRequest(
  connection: DataConnection,
): Promise<TransferRequest | null> {
  return new Promise<TransferRequest | null>((resolve) => {
    let settled = false;

    const settle = (request: TransferRequest | null) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      connection.off("data", onData);
      connection.off("close", onClose);
      connection.off("error", onError);
      resolve(request);
    };

    const timer = setTimeout(() => settle(null), HANDSHAKE_TIMEOUT_MS);

    const onData = (data: unknown) => {
      settle(asTransferRequest(data));
    };

    const onClose = () => settle(null);
    const onError = () => settle(null);

    connection.on("data", onData);
    connection.on("close", onClose);
    connection.on("error", onError);
  });
}

async function sendControl(
  connection: DataConnection,
  message: TransferRequest | TransferAccept | TransferReject | TransferDone,
): Promise<void> {
  await Promise.resolve(connection.send(message));
}

/**
 * Backpressure.
 *
 * `bufferedAmount` is the only signal the data-channel API gives; when it gets
 * large, waiting for `bufferedamountlow` keeps a laptop from pushing 100 MiB
 * into a link that can only carry a few megabytes per second.
 */
async function drain(channel: RTCDataChannel | undefined): Promise<void> {
  if (channel === undefined) {
    return;
  }

  while (channel.bufferedAmount > HIGH_WATER_BYTES) {
    await new Promise<void>((resolve) => {
      let done = false;

      const finish = () => {
        if (done) {
          return;
        }

        done = true;
        channel.removeEventListener("bufferedamountlow", finish);
        clearTimeout(timer);
        resolve();
      };

      // Some engines do not fire the low event on an otherwise idle channel;
      // the timer re-checks rather than stalling forever.
      const timer = setTimeout(finish, 250);

      channel.addEventListener("bufferedamountlow", finish);
    });
  }
}

function waitForOpen(
  connection: DataConnection,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (connection.open) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false;

    const settle = (error?: Error) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      connection.off("open", onOpen);
      connection.off("close", onClose);
      connection.off("error", onError);
      signal?.removeEventListener("abort", onAbort);

      if (error === undefined) {
        resolve();
      } else {
        reject(error);
      }
    };

    const onOpen = () => settle();
    const onClose = () =>
      settle(new TransferError("The sender's connection closed."));
    const onError = () =>
      settle(new TransferError("The direct connection failed."));
    const onAbort = () => settle(new TransferError("Download canceled."));

    const timer = setTimeout(
      () => settle(new TransferError("Could not reach the sender directly.")),
      timeoutMs,
    );

    connection.on("open", onOpen);
    connection.on("close", onClose);
    connection.on("error", onError);

    if (signal?.aborted) {
      onAbort();
      return;
    }

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function closeQuietly(connection: DataConnection): void {
  try {
    connection.close({ flush: true });
  } catch {
    // Already closed.
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
