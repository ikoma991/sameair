import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";

import {
  ERROR_CODES,
  ERROR_MESSAGES,
  isAppError,
  isErrorCode,
  isSessionError,
  parseAppError,
  toErrorMessage,
} from "../../src/lib/shared/errors";

describe("error codes", () => {
  it("has user-facing copy for every documented code", () => {
    for (const code of ERROR_CODES) {
      expect(ERROR_MESSAGES[code].length).toBeGreaterThan(0);
    }
  });

  it("accepts only codes from the AGENTS.md contract", () => {
    expect(isErrorCode("GONE")).toBe(true);
    expect(isErrorCode("TOKEN_EXPIRED")).toBe(true);

    for (const value of ["NOPE", "gone", "", null, undefined, 42, {}]) {
      expect(isErrorCode(value)).toBe(false);
    }
  });
});

describe("isSessionError", () => {
  it("treats an expired or invalid session as recoverable", () => {
    expect(
      isSessionError(
        new ConvexError({ code: "TOKEN_EXPIRED", message: "expired" }),
      ),
    ).toBe(true);
    expect(
      isSessionError(new ConvexError({ code: "UNAUTHORIZED", message: "no" })),
    ).toBe(true);
  });

  it("does not swallow a real failure as a session problem", () => {
    expect(
      isSessionError(new ConvexError({ code: "GONE", message: "gone" })),
    ).toBe(false);
    expect(
      isSessionError(
        new ConvexError({ code: "RATE_LIMITED", message: "slow down" }),
      ),
    ).toBe(false);
    expect(isSessionError(new Error("Failed to fetch"))).toBe(false);
    expect(isSessionError(null)).toBe(false);
  });
});

describe("parseAppError", () => {
  it("unwraps the payload Convex attaches to ConvexError", () => {
    const thrown = new ConvexError({
      code: "SPACE_FULL",
      message: "This network already has 5 files.",
    });

    expect(parseAppError(thrown)).toEqual({
      code: "SPACE_FULL",
      message: "This network already has 5 files.",
    });
  });

  it("accepts an already-unwrapped payload", () => {
    expect(isAppError({ code: "VALIDATION", message: "Empty note" })).toBe(
      true,
    );
  });

  it("ignores plain errors, so callers fall back to a generic message", () => {
    const networkError = new Error("Failed to fetch");

    expect(parseAppError(networkError)).toBeNull();
    expect(toErrorMessage(networkError)).toBe(
      "Something went wrong. Try again.",
    );
    expect(toErrorMessage(networkError, "Custom fallback")).toBe(
      "Custom fallback",
    );
  });

  it("rejects malformed payloads", () => {
    expect(parseAppError({ data: { code: "GONE" } })).toBeNull();
    expect(parseAppError({ data: { code: "NOPE", message: "x" } })).toBeNull();
    expect(parseAppError({ data: null })).toBeNull();
    expect(parseAppError(null)).toBeNull();
    expect(parseAppError("GONE")).toBeNull();
  });

  it("prefers the message from the thrown payload over the fallback", () => {
    expect(
      toErrorMessage(
        {
          data: { code: "GONE", message: "That item is no longer available." },
        },
        "fallback",
      ),
    ).toBe("That item is no longer available.");
  });
});
