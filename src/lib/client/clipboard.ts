/**
 * Copy text with a fallback for insecure origins.
 *
 * `navigator.clipboard` only exists in a secure context. SameAir is routinely
 * opened as `http://192.168.x.x:3000` during development and may be served over
 * plain HTTP on a LAN, where the async API is unavailable — a silent no-op is
 * the worst outcome for a "Copy" button, so fall back to the old selection
 * trick.
 */
export async function copyText(text: string): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard !== undefined &&
    window.isSecureContext
  ) {
    try {
      await navigator.clipboard.writeText(text);

      return true;
    } catch {
      // Permission denied or a clipboard blocked by policy; try the fallback.
    }
  }

  if (typeof document === "undefined") {
    return false;
  }

  try {
    const area = document.createElement("textarea");

    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "0";
    area.style.left = "0";
    area.style.opacity = "0";

    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);

    const copied = document.execCommand("copy");

    area.remove();

    return copied;
  } catch {
    return false;
  }
}
