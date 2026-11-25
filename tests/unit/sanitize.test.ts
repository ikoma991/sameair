import { describe, expect, it } from "vitest";

import {
  DEFAULT_MIME_TYPE,
  MAX_FILE_NAME_LENGTH,
  normalizeMimeType,
  sanitizeFileName,
} from "../../convex/lib/sanitize";

describe("sanitizeFileName", () => {
  it.each([
    ["report.pdf", "report.pdf"],
    ["/tmp/screenshots/shot.png", "shot.png"],
    ["C:\\Users\\me\\notes.txt", "notes.txt"],
    ["../../etc/passwd", "passwd"],
    ["..", "file"],
    ["  ", "file"],
    ["", "file"],
    [".env", ".env"],
  ])("turns %j into %j", (input, expected) => {
    expect(sanitizeFileName(input)).toBe(expected);
  });

  it("strips control characters and replaces characters the OS rejects", () => {
    expect(sanitizeFileName("bad\u0000na\u001bme?.txt")).toBe("badname_.txt");
    expect(sanitizeFileName('a<b>c:d"e|f*g.txt')).toBe("a_b_c_d_e_f_g.txt");
  });

  it("collapses whitespace and drops Windows trailing dots and spaces", () => {
    expect(sanitizeFileName("  two   words.txt  ")).toBe("two words.txt");
    expect(sanitizeFileName("trailing. . ")).toBe("trailing");
  });

  it("keeps the extension when the name is too long", () => {
    const long = `${"a".repeat(200)}.png`;
    const result = sanitizeFileName(long);

    expect([...result].length).toBe(MAX_FILE_NAME_LENGTH);
    expect(result.endsWith(".png")).toBe(true);
  });

  it("never cuts an emoji in half", () => {
    const result = sanitizeFileName("🙂".repeat(200));

    // A lone surrogate is what a naive `slice` produces, and it renders as �.
    const loneSurrogate = [...result].some((character) => {
      const code = character.charCodeAt(0);

      return character.length === 1 && code >= 0xd800 && code <= 0xdfff;
    });

    expect(loneSurrogate).toBe(false);
    expect([...result].length).toBe(MAX_FILE_NAME_LENGTH);
  });

  it("keeps a long suffix when it is not really an extension", () => {
    const result = sanitizeFileName(`${"a".repeat(200)}.verylongextension`);

    expect(result).toHaveLength(MAX_FILE_NAME_LENGTH);
    expect(result).not.toContain("verylongextension");
  });
});

describe("normalizeMimeType", () => {
  it.each([
    ["image/png", "image/png"],
    [" application/pdf ", "application/pdf"],
    [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    ["text/plain; charset=utf-8", DEFAULT_MIME_TYPE],
    ["", DEFAULT_MIME_TYPE],
    ["nonsense", DEFAULT_MIME_TYPE],
    ["image/", DEFAULT_MIME_TYPE],
    ["a".repeat(200), DEFAULT_MIME_TYPE],
  ])("normalizes %j to %j", (input, expected) => {
    expect(normalizeMimeType(input)).toBe(expected);
  });

  it("uses the generic type for an unknown extension", () => {
    expect(normalizeMimeType("")).toBe("application/octet-stream");
  });
});
