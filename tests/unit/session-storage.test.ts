import { describe, expect, it } from "vitest";

import type { StorageLike } from "../../src/lib/client/device";
import {
  clearStoredSession,
  readStoredSession,
  SESSION_STORAGE_KEY,
  STORED_SESSION_MIN_REMAINING_MS,
  writeStoredSession,
} from "../../src/lib/client/session-storage";

const NOW = 1_760_000_000_000;
const HOUR = 60 * 60 * 1000;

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

function store(value: unknown): MemoryStorage {
  const storage = new MemoryStorage();

  storage.setItem(
    SESSION_STORAGE_KEY,
    typeof value === "string" ? value : JSON.stringify(value),
  );

  return storage;
}

describe("readStoredSession", () => {
  it("returns a token with more than a minute left", () => {
    const storage = store({ token: "v1.payload.sig", expiresAt: NOW + HOUR });

    expect(readStoredSession(storage, NOW)).toEqual({
      token: "v1.payload.sig",
      expiresAt: NOW + HOUR,
    });
  });

  it("treats a token within the safety margin as expired", () => {
    expect(
      readStoredSession(
        store({ token: "t", expiresAt: NOW + STORED_SESSION_MIN_REMAINING_MS }),
        NOW,
      ),
    ).toBeNull();
  });

  it("ignores an already expired token", () => {
    expect(
      readStoredSession(store({ token: "t", expiresAt: NOW - 1 }), NOW),
    ).toBeNull();
  });

  it.each([
    ["missing storage", null],
    ["an empty store", new MemoryStorage()],
  ])("returns null for %s", (_name, storage) => {
    expect(readStoredSession(storage, NOW)).toBeNull();
  });

  it.each([
    ["malformed JSON", "{not json"],
    ["an array", "[]"],
    ["a null", "null"],
    ["a missing token", JSON.stringify({ expiresAt: NOW + HOUR })],
    ["an empty token", JSON.stringify({ token: "", expiresAt: NOW + HOUR })],
    ["a string expiry", JSON.stringify({ token: "t", expiresAt: "later" })],
    ["an infinite expiry", JSON.stringify({ token: "t", expiresAt: 1e999 })],
  ])("returns null for %s", (_name, value) => {
    const storage = new MemoryStorage();

    storage.setItem(SESSION_STORAGE_KEY, value);

    expect(readStoredSession(storage, NOW)).toBeNull();
  });

  it("returns null when the store throws", () => {
    const storage: StorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => undefined,
      removeItem: () => undefined,
    };

    expect(readStoredSession(storage, NOW)).toBeNull();
  });
});

describe("writeStoredSession", () => {
  it("round-trips through the store", () => {
    const storage = new MemoryStorage();
    const session = { token: "v1.payload.sig", expiresAt: NOW + HOUR };

    writeStoredSession(storage, session);

    expect(readStoredSession(storage, NOW)).toEqual(session);
  });

  it("ignores a store that refuses writes", () => {
    const storage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => undefined,
    };

    expect(() =>
      writeStoredSession(storage, { token: "t", expiresAt: NOW + HOUR }),
    ).not.toThrow();
  });

  it("does nothing without a store", () => {
    expect(() =>
      writeStoredSession(null, { token: "t", expiresAt: NOW + HOUR }),
    ).not.toThrow();
  });
});

describe("clearStoredSession", () => {
  it("removes the stored token", () => {
    const storage = store({ token: "t", expiresAt: NOW + HOUR });

    clearStoredSession(storage);

    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it("ignores a store that throws", () => {
    const storage: StorageLike = {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };

    expect(() => clearStoredSession(storage)).not.toThrow();
    expect(() => clearStoredSession(null)).not.toThrow();
  });
});
