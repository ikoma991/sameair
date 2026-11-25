import { describe, expect, it } from "vitest";

import { percentOf } from "../../src/lib/client/upload";

describe("percentOf", () => {
  it("rounds progress to a whole percentage", () => {
    expect(percentOf({ loaded: 1, total: 3 })).toBe(33);
    expect(percentOf({ loaded: 2, total: 3 })).toBe(67);
    expect(percentOf({ loaded: 0, total: 10 })).toBe(0);
    expect(percentOf({ loaded: 10, total: 10 })).toBe(100);
  });

  it("never reports more than a complete upload", () => {
    // Some proxies report a loaded count above the declared size; the bar must
    // not go past 100.
    expect(percentOf({ loaded: 11, total: 10 })).toBe(100);
  });

  it("treats an unknown total as no progress yet", () => {
    expect(percentOf({ loaded: 5, total: 0 })).toBe(0);
  });
});
