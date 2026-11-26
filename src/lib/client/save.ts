/**
 * Handing bytes to the browser's download machinery.
 *
 * A direct transfer arrives as a `Blob` we assembled, so it is saved through an
 * object URL. A cloud copy is a presigned URL that already answers with
 * `Content-Disposition: attachment`, so clicking a temporary anchor sends it to
 * the download manager without buffering 100 MiB in JavaScript.
 *
 * Both paths deliberately avoid `window.open`: a popup blocker treats it as an
 * advertisement, and an attachment does not need a new tab anyway.
 */

const OBJECT_URL_LIFETIME_MS = 60_000;

export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");

  anchor.href = url;
  anchor.download = fileName.length > 0 ? fileName : "download";
  anchor.rel = "noopener";

  document.body.append(anchor);
  anchor.click();
  anchor.remove();

  // Revoking immediately can cancel the download in some browsers; a minute is
  // far longer than the handoff needs.
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, OBJECT_URL_LIFETIME_MS);
}

/**
 * Start a cloud download.
 *
 * The `download` attribute cannot cross an origin, so the attachment header on
 * the signed GET is what makes this a download rather than a navigation.
 */
export function openCloudCopy(url: string): void {
  const anchor = document.createElement("a");

  anchor.href = url;
  anchor.rel = "noopener noreferrer";
  anchor.download = "";

  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}
