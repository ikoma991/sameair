/**
 * File-name and MIME normalization.
 *
 * Everything here is derived from a client-supplied string, so it must never
 * throw and must always return something a filesystem, an object key, and an
 * HTML attribute can hold. The sanitized name is stored on the item, shown in
 * the UI, and later reused inside the B2 object key.
 */

/** Long enough for real names, short enough for a card and an object key. */
export const MAX_FILE_NAME_LENGTH = 96;

/** Longer than any registered type; anything beyond this is nonsense. */
const MAX_MIME_TYPE_LENGTH = 120;

const DANGEROUS_CHARACTERS = /[<>:"|?*]/g;

/** Control characters render as invisible noise or split log lines. */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;

/** `type/subtype`, optionally with `+suffix`; no parameters, no whitespace. */
const MIME_TYPE_PATTERN = /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/;

export const DEFAULT_MIME_TYPE = "application/octet-stream";

/**
 * Reduce a client-supplied path or name to a single safe segment.
 *
 * Browsers do not send paths in `File.name`, but drag-and-drop from other
 * platforms can, so the last segment is kept and everything that could escape
 * an object key (`/`, `\`) is removed. A name made only of dots (`.`, `..`)
 * becomes `file`. A leading dot is kept otherwise: `.env` and `.gitignore` are
 * real files and stripping the dot would rename them.
 *
 * Windows' trailing dots and spaces are stripped because they silently change
 * the name on disk.
 */
export function sanitizeFileName(input: string): string {
  const lastSegment = input.split(/[\\/]/).pop() ?? "";

  const cleaned = lastSegment
    .replace(CONTROL_CHARACTERS, "")
    .replace(DANGEROUS_CHARACTERS, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");

  const name = cleaned.length === 0 || /^\.+$/.test(cleaned) ? "file" : cleaned;

  return truncatePreservingExtension(name);
}

/**
 * Cut to `MAX_FILE_NAME_LENGTH` without decapitating the extension.
 *
 * "Screenshot 2026-11-24 at 17.42.01.png" should degrade to a shorter stem, not
 * to a name with no `.png`. Code points are counted, not UTF-16 units, so an
 * emoji is never split into half a surrogate pair.
 */
function truncatePreservingExtension(name: string): string {
  const characters = [...name];

  if (characters.length <= MAX_FILE_NAME_LENGTH) {
    return name;
  }

  const dot = name.lastIndexOf(".");

  // A leading dot is not an extension, and a very long suffix is not either.
  if (dot > 0 && name.length - dot <= 17) {
    const extension = name.slice(dot);
    const stem = characters.slice(0, MAX_FILE_NAME_LENGTH - extension.length);

    return `${stem.join("")}${extension}`;
  }

  return characters.slice(0, MAX_FILE_NAME_LENGTH).join("");
}

/**
 * Trust only a plausible MIME type.
 *
 * An empty `File.type` is normal (unknown extensions, some Android pickers) and
 * becomes `application/octet-stream`. Anything with parameters, whitespace, or
 * a suspicious character is replaced rather than escaped, because the value is
 * signed into a presigned PUT and must be predictable.
 */
export function normalizeMimeType(input: string): string {
  const candidate = input.trim();

  if (
    candidate.length === 0 ||
    candidate.length > MAX_MIME_TYPE_LENGTH ||
    !MIME_TYPE_PATTERN.test(candidate)
  ) {
    return DEFAULT_MIME_TYPE;
  }

  return candidate;
}
