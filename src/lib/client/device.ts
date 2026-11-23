/**
 * Browser identity.
 *
 * `deviceId` is a UUID persisted in `localStorage`, so one browser looks like
 * one device across reloads. `tabId` is generated in memory for every mount
 * and never persisted: a duplicated tab copies `sessionStorage`, and the spec
 * requires each tab to be its own presence row.
 *
 * Neither value authorizes anything — the session token does. They are
 * anti-abuse keys and display labels.
 */

import { isValidDeviceId } from "../shared/ids";

export const DEVICE_ID_STORAGE_KEY = "sameair.device-id";

/**
 * Development-only: a simulated network label forwarded as
 * `x-sameair-dev-network`. The server ignores it unless `DEV_NETWORK_OVERRIDE`
 * is set outside production, so writing this key cannot affect a deployment.
 */
export const DEV_NETWORK_STORAGE_KEY = "sameair.dev-network";

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type DeviceIdentity = {
  deviceId: string;
  tabId: string;
  label: string;
};

export function getLocalStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    // Sandboxed iframes and blocked-cookie modes throw on access.
    return null;
  }
}

export function getSessionStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

const newId = (): string => {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }

  // Insecure contexts and older engines lack `randomUUID`. Build a v4-shaped
  // id rather than returning a constant: two tabs must not collide.
  const bytes = new Uint8Array(16);

  if (
    typeof crypto !== "undefined" &&
    typeof crypto.getRandomValues === "function"
  ) {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }

  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;

  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
};

/**
 * Return the stored device id, creating and persisting one when missing.
 *
 * A corrupt or hand-edited value is replaced rather than trusted: the server
 * validates the shape anyway, and failing validation on every join would leave
 * the device unable to open the board.
 */
export function ensureDeviceId(
  storage: StorageLike | null,
  generate: () => string = newId,
): string {
  try {
    const existing = storage?.getItem(DEVICE_ID_STORAGE_KEY);

    if (existing && isValidDeviceId(existing)) {
      return existing;
    }
  } catch {
    // Fall through and use an unpersisted id.
  }

  const deviceId = generate();

  try {
    storage?.setItem(DEVICE_ID_STORAGE_KEY, deviceId);
  } catch {
    // Private mode: keep the in-memory id for this page load.
  }

  return deviceId;
}

const BROWSERS: ReadonlyArray<{ pattern: RegExp; name: string }> = [
  { pattern: /EdgiOS\//, name: "Edge" },
  { pattern: /CriOS\//, name: "Chrome" },
  { pattern: /FxiOS\//, name: "Firefox" },
  { pattern: /OPiOS\//, name: "Opera" },
  { pattern: /Edg\//, name: "Edge" },
  { pattern: /OPR\//, name: "Opera" },
  { pattern: /SamsungBrowser\//, name: "Samsung Internet" },
  { pattern: /Firefox\//, name: "Firefox" },
  { pattern: /Chrome\//, name: "Chrome" },
  { pattern: /Safari\//, name: "Safari" },
];

function browserName(userAgent: string): string {
  return (
    BROWSERS.find((browser) => browser.pattern.test(userAgent))?.name ??
    "Browser"
  );
}

function operatingSystem(userAgent: string): string | null {
  if (/iPhone|iPad|iPod/.test(userAgent)) return "iOS";
  if (/Android/.test(userAgent)) return "Android";
  if (/CrOS/.test(userAgent)) return "ChromeOS";
  if (/Mac OS X|Macintosh/.test(userAgent)) return "macOS";
  if (/Windows/.test(userAgent)) return "Windows";
  if (/Linux/.test(userAgent)) return "Linux";

  return null;
}

/**
 * Readable device label, e.g. "Chrome · macOS".
 *
 * Only used for display; the server trims it to 64 characters and rejects
 * control characters, so an unrecognized user agent degrades to "Browser".
 */
export function describeDevice(userAgent: string): string {
  const os = operatingSystem(userAgent);
  const label = os
    ? `${browserName(userAgent)} · ${os}`
    : browserName(userAgent);

  return label.slice(0, 64);
}

/** One identity per browser, one tab id per mounted tab. */
export function createIdentity(): DeviceIdentity {
  return {
    deviceId: ensureDeviceId(getLocalStorage()),
    tabId: newId(),
    label: describeDevice(
      typeof navigator === "undefined" ? "" : navigator.userAgent,
    ),
  };
}
