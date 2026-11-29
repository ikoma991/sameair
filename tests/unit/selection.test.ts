import { describe, expect, it } from "vitest";

import { selectForStaging } from "../../src/lib/client/selection";

const MB = 1024 * 1024;

/** Only `size` matters to the rule, so the tests pass readable stand-ins. */
type Picked = { name: string; size: number };

function picked(name: string, size = 1 * MB): Picked {
  return { name, size };
}

describe("selectForStaging", () => {
  it("stages a selection that fits, in the order it was picked", () => {
    const result = selectForStaging(
      [picked("photo.jpg", 2 * MB), picked("notes.pdf", 1 * MB)],
      { filesInUse: 0, queued: 0 },
    );

    expect(result.problems).toEqual([]);
    expect(result.accepted.map((file) => file.name)).toEqual([
      "photo.jpg",
      "notes.pdf",
    ]);
  });

  it("refuses the whole selection when the files do not all fit", () => {
    const result = selectForStaging(
      [picked("first.bin"), picked("second.bin")],
      { filesInUse: 4, queued: 0 },
    );

    expect(result.accepted).toEqual([]);
    expect(result.problems).toEqual([
      "You picked 2 files, but only 1 slot is free. Pick fewer files.",
    ]);
  });

  it("counts files still waiting for a slot", () => {
    const result = selectForStaging([picked("extra.txt")], {
      filesInUse: 4,
      queued: 1,
    });

    expect(result.accepted).toEqual([]);
    expect(result.problems).toEqual([
      "All 5 slots are filled by the files you already picked. Share or remove one first.",
    ]);
  });

  it("points at the right fix when every slot is taken by shared files", () => {
    const result = selectForStaging([picked("sixth.txt")], {
      filesInUse: 5,
      queued: 0,
    });

    expect(result.accepted).toEqual([]);
    expect(result.problems).toEqual([
      "All 5 slots are taken. Delete a file to make room.",
    ]);
  });

  it("accepts exactly as many files as there are free slots", () => {
    const result = selectForStaging(
      [picked("a.txt"), picked("b.txt"), picked("c.txt")],
      { filesInUse: 1, queued: 1 },
    );

    expect(result.accepted).toHaveLength(3);
    expect(result.problems).toEqual([]);
  });

  it("leaves out empty and oversized files but stages the rest", () => {
    const result = selectForStaging(
      [picked("folder", 0), picked("huge.iso", 200 * MB), picked("fine.txt")],
      { filesInUse: 0, queued: 0 },
    );

    expect(result.accepted.map((file) => file.name)).toEqual(["fine.txt"]);
    expect(result.problems).toEqual([
      "Empty files and folders can't be shared.",
      "Files are limited to 100 MB each.",
    ]);
  });

  it("still refuses when the files that would fit are too many", () => {
    const result = selectForStaging(
      [
        picked("one.txt"),
        picked("two.txt"),
        picked("three.txt"),
        picked("huge.iso", 200 * MB),
      ],
      { filesInUse: 3, queued: 0 },
    );

    expect(result.accepted).toEqual([]);
    expect(result.problems).toEqual([
      "Files are limited to 100 MB each.",
      "You picked 3 files, but only 2 slots are free. Pick fewer files.",
    ]);
  });

  it("says nothing when the picker was closed without a file", () => {
    const result = selectForStaging([], { filesInUse: 0, queued: 0 });

    expect(result.accepted).toEqual([]);
    expect(result.problems).toEqual([]);
  });
});
