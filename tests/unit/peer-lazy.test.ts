import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * `peer.ts` is imported by `usePresence`, which every page mounts. A value
 * import of `peerjs` there therefore puts the whole WebRTC client in the first
 * page load, even for a tab that only reads notes. It is ~28 KB gzipped.
 *
 * The library must stay behind `await import("peerjs")` inside `openPeer`.
 * This test fails if someone turns it back into a static import.
 */
describe("peer module", () => {
  const source = readFileSync("src/lib/client/peer.ts", "utf8");

  it("imports peerjs as a type only", () => {
    const valueImport = source.match(
      /^import\s+(?!type\b)[^;]*from\s+["']peerjs["'];?/m,
    );

    expect(valueImport).toBeNull();
    expect(source).toMatch(/^import\s+type\s+Peer\s+from\s+["']peerjs["']/m);
  });

  it("loads peerjs on demand when a direct transfer starts", () => {
    expect(source).toContain('await import("peerjs")');
  });
});
