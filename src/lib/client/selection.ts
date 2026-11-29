import { formatBytes } from "../shared/format";
import { MAX_FILES_PER_SPACE, MAX_FILE_BYTES } from "../shared/limits";

/**
 * Turning a picked file list into a staging queue.
 *
 * The native file dialog has no "maximum files" option — the browser will hand
 * back ten files when the space has room for two — so the only place to say no
 * is here, after the picker closes.
 *
 * The rule is all or nothing. Staging the first few files and dropping the rest
 * would make the app choose which files the person keeps; refusing the whole
 * selection leaves that choice with them. The one exception is a per-file
 * problem (empty, over 100 MB): those files are left out, and the rest of the
 * selection can still go.
 *
 * Pure on purpose: no DOM, no React, so the arithmetic is unit-tested directly.
 */

export type StagingRoom = {
  /** Files already on the board, including pending reservations. */
  filesInUse: number;
  /** Files picked in this tab that do not have a slot yet. */
  queued: number;
};

export type StagingSelection<T> = {
  /** Files that fit, in the order they were picked. Empty when the whole selection was refused. */
  accepted: T[];
  /** One sentence per reason something could not be staged. */
  problems: string[];
};

/**
 * Decide what a pick or drop may stage.
 *
 * `T` only has to expose `size`, which lets the tests use plain objects while
 * the app passes real `File` values through unchanged.
 */
export function selectForStaging<T extends { size: number }>(
  files: readonly T[],
  room: StagingRoom,
): StagingSelection<T> {
  const free = Math.max(0, MAX_FILES_PER_SPACE - room.filesInUse - room.queued);

  const usable: T[] = [];
  const problems: string[] = [];

  let empty = 0;
  let oversized = 0;

  for (const file of files) {
    // A dropped directory arrives as a zero-byte entry; an empty file is
    // rejected by the server too, so both are stopped here.
    if (file.size === 0) {
      empty += 1;
      continue;
    }

    if (file.size > MAX_FILE_BYTES) {
      oversized += 1;
      continue;
    }

    usable.push(file);
  }

  if (empty > 0) {
    problems.push("Empty files and folders can't be shared.");
  }

  if (oversized > 0) {
    problems.push(`Files are limited to ${formatBytes(MAX_FILE_BYTES)} each.`);
  }

  if (usable.length > free) {
    problems.push(overflowMessage(usable.length, free, room.queued));

    return { accepted: [], problems };
  }

  return { accepted: usable, problems };
}

/** Why the whole selection was refused, in the fewest words that still explain it. */
function overflowMessage(picked: number, free: number, queued: number): string {
  if (free === 0) {
    // Files already queued here are not on the board yet, so "delete a file"
    // would point at the wrong control.
    return queued > 0
      ? `All ${MAX_FILES_PER_SPACE} slots are filled by the files you already picked. Share or remove one first.`
      : `All ${MAX_FILES_PER_SPACE} slots are taken. Delete a file to make room.`;
  }

  const slots = free === 1 ? "1 slot is" : `${free} slots are`;

  return `You picked ${picked} ${picked === 1 ? "file" : "files"}, but only ${slots} free. Pick fewer files.`;
}
