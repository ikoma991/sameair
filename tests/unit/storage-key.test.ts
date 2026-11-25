import { describe, expect, it } from "vitest";

import {
  contentDisposition,
  objectKey,
  randomKeySuffix,
} from "../../convex/lib/storage/key";

/**
 * Object keys are built server-side for a reason: a client-supplied key could
 * escape the prefix, address another network's file, or overwrite an existing
 * object. These tests pin both the shape and the refusals.
 */

const ITEM_ID = "jd7abc123def456ghi789jkl012mno34";
const SUFFIX = "a".repeat(32);

describe("objectKey", () => {
  it("puts every object under its item's prefix", () => {
    expect(objectKey(ITEM_ID, SUFFIX, "report.pdf")).toBe(
      `items/${ITEM_ID}/${SUFFIX}-report.pdf`,
    );
  });

  it("reduces a hostile name to its last path segment", () => {
    expect(objectKey(ITEM_ID, SUFFIX, "../../etc/passwd")).toBe(
      `items/${ITEM_ID}/${SUFFIX}-passwd`,
    );
  });

  it("refuses an id that is not a Convex id", () => {
    for (const bad of [
      "../../etc",
      "items/other",
      "short",
      " ",
      ITEM_ID.toUpperCase() + "-",
    ]) {
      expect(() => objectKey(bad, SUFFIX, "report.pdf")).toThrow(/item ids/);
    }
  });

  it("refuses a suffix that could escape the name", () => {
    for (const bad of ["../x", "A".repeat(32), "a".repeat(8), ""]) {
      expect(() => objectKey(ITEM_ID, bad, "report.pdf")).toThrow(/hex/);
    }
  });
});

describe("randomKeySuffix", () => {
  it("is lowercase hex long enough to avoid collisions", () => {
    const suffix = randomKeySuffix();

    expect(suffix).toMatch(/^[a-f0-9]{32}$/);
    expect(randomKeySuffix()).not.toBe(suffix);
  });
});

describe("contentDisposition", () => {
  it("saves the file instead of rendering it", () => {
    expect(contentDisposition("report.pdf")).toBe(
      `attachment; filename="report.pdf"; filename*=UTF-8''report.pdf`,
    );
  });

  it("keeps the real name in the RFC 5987 parameter", () => {
    expect(contentDisposition("café (1).pdf")).toBe(
      `attachment; filename="caf_ (1).pdf"; filename*=UTF-8''caf%C3%A9%20%281%29.pdf`,
    );
  });

  it("cannot break out of the quoted string", () => {
    expect(contentDisposition('a"b\\c.txt')).toBe(
      `attachment; filename="a_b_c.txt"; filename*=UTF-8''a%22b%5Cc.txt`,
    );
  });
});
