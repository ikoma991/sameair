import { describe, expect, it } from "vitest";

import {
  describeDevice,
  DEVICE_ID_STORAGE_KEY,
  ensureDeviceId,
  getLocalStorage,
  getSessionStorage,
  type StorageLike,
} from "../../src/lib/client/device";

const DEVICE_ID = "3f2f0f3e-9c1a-4c3e-8f77-2a1b3c4d5e6f";
const OTHER_ID = "8b1c2d3e-4f50-4a6b-9c8d-7e6f5a4b3c2d";

class MemoryStorage implements StorageLike {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  get size(): number {
    return this.values.size;
  }
}

describe("ensureDeviceId", () => {
  it("persists a generated id and reuses it", () => {
    const storage = new MemoryStorage();
    const generated = ensureDeviceId(storage, () => DEVICE_ID);

    expect(generated).toBe(DEVICE_ID);
    expect(storage.getItem(DEVICE_ID_STORAGE_KEY)).toBe(DEVICE_ID);
    expect(ensureDeviceId(storage, () => OTHER_ID)).toBe(DEVICE_ID);
  });

  it("replaces a corrupt stored id", () => {
    const storage = new MemoryStorage();

    storage.setItem(DEVICE_ID_STORAGE_KEY, "laptop");

    expect(ensureDeviceId(storage, () => OTHER_ID)).toBe(OTHER_ID);
    expect(storage.getItem(DEVICE_ID_STORAGE_KEY)).toBe(OTHER_ID);
  });

  it("still returns an id when storage is unavailable", () => {
    expect(ensureDeviceId(null, () => DEVICE_ID)).toBe(DEVICE_ID);
  });

  it("survives a storage that refuses writes", () => {
    const storage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => undefined,
    };

    expect(ensureDeviceId(storage, () => DEVICE_ID)).toBe(DEVICE_ID);
  });

  it("does not throw when storage refuses reads", () => {
    const storage: StorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => undefined,
      removeItem: () => undefined,
    };

    expect(ensureDeviceId(storage, () => DEVICE_ID)).toBe(DEVICE_ID);
  });
});

describe("describeDevice", () => {
  const CHROME_MACOS =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
  const SAFARI_IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 " +
    "(KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
  const CHROME_ANDROID =
    "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36";
  const EDGE_WINDOWS =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0";
  const FIREFOX_LINUX =
    "Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0";

  it.each([
    [CHROME_MACOS, "Chrome · macOS"],
    [SAFARI_IPHONE, "Safari · iOS"],
    [CHROME_ANDROID, "Chrome · Android"],
    [EDGE_WINDOWS, "Edge · Windows"],
    [FIREFOX_LINUX, "Firefox · Linux"],
  ])("labels %s as %s", (userAgent, expected) => {
    expect(describeDevice(userAgent)).toBe(expected);
  });

  it("prefers the iOS browser token over the Safari token", () => {
    const crios =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 " +
      "(KHTML, like Gecko) CriOS/141.0.0.0 Mobile/15E148 Safari/604.1";

    expect(describeDevice(crios)).toBe("Chrome · iOS");
  });

  it("falls back to a generic browser when the agent is unknown", () => {
    expect(describeDevice("curl/8.7.1")).toBe("Browser");
    expect(describeDevice("")).toBe("Browser");
  });

  it("never exceeds the server's 64-character label limit", () => {
    expect(describeDevice("x".repeat(500)).length).toBeLessThanOrEqual(64);
  });
});

describe("storage accessors", () => {
  it("return null outside a browser instead of throwing", () => {
    expect(getLocalStorage()).toBeNull();
    expect(getSessionStorage()).toBeNull();
  });
});
