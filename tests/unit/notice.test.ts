import { describe, expect, it } from "vitest";

import type { StorageLike } from "../../src/lib/client/device";
import {
  dismissNetworkNotice,
  isNetworkNoticeDismissed,
  NETWORK_NOTICE_STORAGE_KEY,
} from "../../src/lib/client/notice";

class MemoryStorage implements StorageLike {
  readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

describe("network notice dismissal", () => {
  it("is not dismissed before the visitor acts", () => {
    expect(isNetworkNoticeDismissed(new MemoryStorage())).toBe(false);
  });

  it("remembers a dismissal", () => {
    const storage = new MemoryStorage();

    dismissNetworkNotice(storage);

    expect(storage.getItem(NETWORK_NOTICE_STORAGE_KEY)).toBe("1");
    expect(isNetworkNoticeDismissed(storage)).toBe(true);
  });

  it.each([
    ["missing storage", null],
    [
      "a store that refuses writes",
      {
        getItem: () => null,
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
        removeItem: () => undefined,
      } satisfies StorageLike,
    ],
  ])("keeps showing the notice with %s", (_name, storage) => {
    expect(() => dismissNetworkNotice(storage)).not.toThrow();
    expect(isNetworkNoticeDismissed(storage)).toBe(false);
  });

  it("treats an unreadable store as not dismissed", () => {
    const storage: StorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => undefined,
      removeItem: () => undefined,
    };

    expect(isNetworkNoticeDismissed(storage)).toBe(false);
  });
});
