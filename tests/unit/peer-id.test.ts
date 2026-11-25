import { beforeEach, describe, expect, it } from "vitest";

import { getPeerId, resetPeerId } from "../../src/lib/client/peer-id";
import { isValidPeerId } from "../../src/lib/shared/ids";

describe("peer id", () => {
  beforeEach(() => {
    resetPeerId();
  });

  it("is stable for the lifetime of a tab", () => {
    expect(getPeerId()).toBe(getPeerId());
  });

  it("fits the alphabet the server accepts", () => {
    expect(isValidPeerId(getPeerId())).toBe(true);
  });

  it("is long enough that two tabs do not collide", () => {
    const first = getPeerId();

    resetPeerId();

    expect(getPeerId()).not.toBe(first);
    expect(getPeerId()).toHaveLength("sameair".length + 20);
  });
});
