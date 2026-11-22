import { describe, expect, it } from "vitest";

import { base64UrlToBytes, bytesToBase64Url } from "../../src/lib/shared/bytes";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const encode = (text: string) => bytesToBase64Url(encoder.encode(text));
const decode = (value: string) => {
  const bytes = base64UrlToBytes(value);

  return bytes ? decoder.decode(bytes) : null;
};

describe("base64url", () => {
  it.each([
    ["", ""],
    ["f", "Zg"],
    ["fo", "Zm8"],
    ["foo", "Zm9v"],
    ["foob", "Zm9vYg"],
    ["fooba", "Zm9vYmE"],
    ["foobar", "Zm9vYmFy"],
    // Uses `-` and `_` instead of `+` and `/`, with no padding.
    ["\u00fb\u00ff", "w7vDvw"],
  ])("encodes %j", (text, expected) => {
    expect(encode(text)).toBe(expected);
    expect(decode(expected)).toBe(text);
  });

  it("round-trips arbitrary bytes", () => {
    const bytes = new Uint8Array(256).map((_, index) => index);

    expect(base64UrlToBytes(bytesToBase64Url(bytes))).toEqual(bytes);
  });

  it("produces URL-safe output", () => {
    const value = bytesToBase64Url(new Uint8Array([251, 255, 190]));

    expect(value).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it.each(["Zg=", "Zm9v+", "Zm9v/", "Z", "Zm9v$"])(
    "returns null for malformed input %j",
    (value) => {
      expect(base64UrlToBytes(value)).toBeNull();
    },
  );
});
