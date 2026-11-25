/**
 * The direct-to-storage PUT.
 *
 * Bytes go from the browser straight to Backblaze: no Vercel function and no
 * Convex action ever sees them. The server's only involvement is the presigned
 * URL it hands out, which is why the request is built here rather than in a
 * component — it has to send exactly the headers that were signed, and it has
 * to report progress without buffering the file.
 *
 * `XMLHttpRequest` is deliberate. `fetch` cannot report upload progress, and a
 * 100 MiB upload with no feedback looks like a hang on a phone. It is also the
 * only way to abort a request mid-flight, which is what Cancel does.
 */

export type UploadProgress = {
  /** Bytes the browser has handed to the network stack. */
  loaded: number;
  total: number;
};

export type UploadToStorageInput = {
  url: string;
  method: "PUT";
  /** Headers from `uploads.start`; they are part of the signature. */
  headers: Record<string, string>;
  file: Blob;
  onProgress?: (progress: UploadProgress) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
};

/** A user cancelling is not an error worth reporting as a failure. */
export class UploadCanceledError extends Error {
  constructor() {
    super("Upload canceled.");
    this.name = "UploadCanceledError";
  }
}

/**
 * PUT a file and resolve when storage answers 2xx.
 *
 * Rejects with `UploadCanceledError` when the caller aborts, and with a plain
 * `Error` carrying the HTTP status for any other failure — the caller only
 * needs "it did not land", because the server re-HEADs the object to decide
 * whether the attempt counts.
 */
export function uploadToStorage({
  url,
  method,
  headers,
  file,
  onProgress,
  signal,
  timeoutMs = 15 * 60_000,
}: UploadToStorageInput): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new UploadCanceledError());
      return;
    }

    const request = new XMLHttpRequest();

    request.open(method, url, true);
    request.timeout = timeoutMs;

    // The signed headers must be byte-identical to what the signature covered;
    // the browser sets `Content-Length` itself and refuses to let script set it.
    for (const [name, value] of Object.entries(headers)) {
      request.setRequestHeader(name, value);
    }

    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        onProgress?.({ loaded: event.loaded, total: event.total });
      }
    });

    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) {
        resolve();
        return;
      }

      reject(new Error(`Storage rejected the upload (${request.status}).`));
    });

    request.addEventListener("error", () => {
      reject(new Error("The upload could not reach storage."));
    });

    request.addEventListener("timeout", () => {
      reject(new Error("The upload took too long."));
    });

    // `abort` also fires when we abort below, so the flag decides the outcome
    // rather than the event.
    const onAbort = () => {
      request.abort();
      reject(new UploadCanceledError());
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    const settle = () => signal?.removeEventListener("abort", onAbort);

    request.addEventListener("loadend", settle);

    request.send(file);
  });
}

/** A file's share of an upload, as a whole percentage. */
export function percentOf({ loaded, total }: UploadProgress): number {
  if (total <= 0) {
    return 0;
  }

  return Math.min(100, Math.round((loaded / total) * 100));
}
