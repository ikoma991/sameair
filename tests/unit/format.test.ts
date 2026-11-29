import { describe, expect, it } from "vitest";

import {
  formatAge,
  formatBytes,
  formatCount,
  formatCountdown,
} from "../../src/lib/shared/format";

const KB = 1024;
const MB = 1024 * 1024;

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [1, "1 B"],
    [1023, "1023 B"],
    [1 * KB, "1 KB"],
    [1.5 * KB, "1.5 KB"],
    [50 * KB, "50 KB"],
    [1 * MB, "1 MB"],
    [12.5 * MB, "12.5 MB"],
    [72 * MB, "72 MB"],
    [100 * MB, "100 MB"],
  ])("renders %d bytes as %s", (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected);
  });

  it("keeps one decimal and drops a trailing zero", () => {
    expect(formatBytes(10.4 * MB)).toBe("10.4 MB");
    expect(formatBytes(72 * MB)).toBe("72 MB");
  });

  it("falls back to zero for nonsense input", () => {
    expect(formatBytes(-1)).toBe("0 B");
    expect(formatBytes(Number.NaN)).toBe("0 B");
  });
});

describe("formatCount", () => {
  it.each([
    [0, "0"],
    [7, "7"],
    [999, "999"],
    [1_000, "1,000"],
    [17_000, "17,000"],
    [50_000, "50,000"],
    [1_234_567, "1,234,567"],
  ])("renders %d as %s", (value, expected) => {
    expect(formatCount(value)).toBe(expected);
  });

  it("rounds and clamps nonsense input", () => {
    expect(formatCount(12.4)).toBe("12");
    expect(formatCount(-5)).toBe("0");
    expect(formatCount(Number.NaN)).toBe("0");
  });
});

describe("formatAge", () => {
  it.each([
    [0, "just now"],
    [9_999, "just now"],
    [10_000, "10s ago"],
    [59_999, "59s ago"],
    [60_000, "1m ago"],
    [59 * 60_000, "59m ago"],
    [60 * 60_000, "1h ago"],
    [3 * 60 * 60_000, "3h ago"],
  ])("renders %d ms as %s", (ageMs, expected) => {
    expect(formatAge(ageMs)).toBe(expected);
  });

  it("clamps a future timestamp to just now", () => {
    expect(formatAge(-5_000)).toBe("just now");
  });
});

describe("formatCountdown", () => {
  it.each([
    [0, "expired"],
    [-1_000, "expired"],
    [1, "1s"],
    [59_000, "59s"],
    [59_500, "1m"],
    [60_000, "1m"],
    [58 * 60_000, "58m"],
    [60 * 60_000, "1h"],
    [65 * 60_000, "1h 5m"],
  ])("renders %d ms as %s", (remainingMs, expected) => {
    expect(formatCountdown(remainingMs)).toBe(expected);
  });
});
