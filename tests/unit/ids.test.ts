import { describe, expect, it } from "vitest";

import {
  isValidDeviceId,
  isValidTabId,
  MAX_LABEL_LENGTH,
  normalizeLabel,
} from "../../src/lib/shared/ids";
import { sessionRequestSchema } from "../../src/lib/shared/schemas";

const DEVICE_ID = "3f2f0f3e-9c1a-4c3e-8f77-2a1b3c4d5e6f";

describe("isValidDeviceId", () => {
  it("accepts a randomUUID-shaped value in any case", () => {
    expect(isValidDeviceId(DEVICE_ID)).toBe(true);
    expect(isValidDeviceId(DEVICE_ID.toUpperCase())).toBe(true);
  });

  it.each([
    "",
    "laptop",
    "3f2f0f3e9c1a4c3e8f772a1b3c4d5e6f",
    "3f2f0f3e-9c1a-4c3e-8f77-2a1b3c4d5e6",
    "3f2f0f3e-9c1a-4c3e-8f77-2a1b3c4d5e6f-extra",
    "zf2f0f3e-9c1a-4c3e-8f77-2a1b3c4d5e6f",
    " 3f2f0f3e-9c1a-4c3e-8f77-2a1b3c4d5e6f",
  ])("rejects %j", (value) => {
    expect(isValidDeviceId(value)).toBe(false);
  });
});

describe("isValidTabId", () => {
  it.each(["a", "tab-one", "A_1-b", "x".repeat(64), DEVICE_ID])(
    "accepts %j",
    (value) => {
      expect(isValidTabId(value)).toBe(true);
    },
  );

  it.each(["", "tab one", "tab/one", "x".repeat(65), "tab.one", "tab\n1"])(
    "rejects %j",
    (value) => {
      expect(isValidTabId(value)).toBe(false);
    },
  );
});

describe("normalizeLabel", () => {
  it("trims surrounding whitespace", () => {
    expect(normalizeLabel("  Chrome on macOS  ")).toBe("Chrome on macOS");
  });

  it("keeps a single printable character and a maximum-length label", () => {
    expect(normalizeLabel("a")).toBe("a");
    expect(normalizeLabel("x".repeat(MAX_LABEL_LENGTH))).toBe(
      "x".repeat(MAX_LABEL_LENGTH),
    );
  });

  it.each([
    "",
    "   ",
    "x".repeat(MAX_LABEL_LENGTH + 1),
    "Chrome\u0000",
    "Chrome\nSafari",
    "Chrome\tSafari",
    "Chrome\u007f",
  ])("rejects %j", (value) => {
    expect(normalizeLabel(value)).toBeNull();
  });
});

describe("sessionRequestSchema", () => {
  it("accepts a valid body and normalizes the label", () => {
    const parsed = sessionRequestSchema.parse({
      deviceId: DEVICE_ID,
      label: "  Chrome on macOS  ",
    });

    expect(parsed).toEqual({ deviceId: DEVICE_ID, label: "Chrome on macOS" });
  });

  it.each([
    ["a missing deviceId", { label: "Chrome" }],
    ["a non-UUID deviceId", { deviceId: "laptop", label: "Chrome" }],
    ["an empty label", { deviceId: DEVICE_ID, label: "  " }],
    [
      "an overlong label",
      { deviceId: DEVICE_ID, label: "x".repeat(MAX_LABEL_LENGTH + 1) },
    ],
    ["a control character", { deviceId: DEVICE_ID, label: "Chrome\u0000" }],
  ])("rejects %s", (_name, body) => {
    expect(sessionRequestSchema.safeParse(body).success).toBe(false);
  });
});
