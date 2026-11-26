import { beforeEach, describe, expect, it } from "vitest";

import {
  clearShares,
  getShare,
  pruneShares,
  registerShare,
  unregisterShare,
} from "../../src/lib/client/share";
import type { ShareEntry } from "../../src/lib/client/transfer";

/**
 * The sender's share registry.
 *
 * It is the only place a direct file exists while it is being shared, so both
 * its lifetime rules matter: a share must survive until the board catches up,
 * and a share the board no longer lists must not pin a 100 MiB `File` forever.
 */

const MINUTE = 60 * 1000;

function entry(fileName: string, registeredAt: number): ShareEntry {
  return {
    file: new Blob([fileName], { type: "text/plain" }),
    fileName,
    mimeType: "text/plain",
    token: "token",
    registeredAt,
  };
}

describe("share registry", () => {
  beforeEach(() => {
    clearShares();
  });

  it("keeps a file this tab is serving", () => {
    registerShare("item-1", entry("a.txt", Date.now()));

    expect(getShare("item-1")?.fileName).toBe("a.txt");
  });

  it("forgets a share whose board row is gone", () => {
    const now = Date.now();

    registerShare("old", entry("old.txt", now - 2 * MINUTE));

    pruneShares(new Set(), now);

    expect(getShare("old")).toBeUndefined();
  });

  it("spares a share registered moments ago", () => {
    const now = Date.now();

    // The row is reserved but `uploads.ready` has not reached the board yet.
    registerShare("fresh", entry("fresh.txt", now - 5_000));

    pruneShares(new Set(), now);

    expect(getShare("fresh")?.fileName).toBe("fresh.txt");
  });

  it("keeps shares that are still on the board", () => {
    const now = Date.now();

    registerShare("live", entry("live.txt", now - 10 * MINUTE));

    pruneShares(new Set(["live"]), now);

    expect(getShare("live")?.fileName).toBe("live.txt");
  });

  it("drops a share on request", () => {
    registerShare("item-1", entry("a.txt", Date.now()));
    unregisterShare("item-1");

    expect(getShare("item-1")).toBeUndefined();
  });
});
