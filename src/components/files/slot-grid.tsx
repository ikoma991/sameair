import { cn } from "cn";

import { MAX_FILES_PER_SPACE } from "@/lib/constants";

export type SlotEntry = {
  id: string;
  slot?: number;
  fileName?: string;
  ready: boolean;
};

/**
 * The five file slots, as a row of tiles.
 *
 * They are shown before anything is uploaded so the limit is visible rather
 * than discovered on the sixth file. A pending reservation occupies its tile
 * too: the slot really is taken, and hiding it until the bytes land would make
 * "space full" feel arbitrary.
 */
export function SlotGrid({ files }: { files: SlotEntry[] }) {
  const bySlot = new Map<number, SlotEntry>();

  for (const file of files) {
    if (file.slot !== undefined) {
      bySlot.set(file.slot, file);
    }
  }

  return (
    <ol
      aria-label={`File slots, ${bySlot.size} of ${MAX_FILES_PER_SPACE} used`}
      className="grid grid-cols-5 gap-2"
    >
      {Array.from({ length: MAX_FILES_PER_SPACE }, (_, index) => index + 1).map(
        (slot) => {
          const file = bySlot.get(slot);

          return (
            <li
              key={slot}
              aria-label={
                file
                  ? `Slot ${slot}: ${file.fileName ?? "file"}${
                      file.ready ? "" : ", preparing"
                    }`
                  : `Slot ${slot}: empty`
              }
              className={cn(
                "flex min-h-20 flex-col gap-1 rounded-lg border p-2 text-[11px]",
                file
                  ? "bg-card border-border"
                  : "border-border/70 text-muted-foreground border-dashed",
              )}
            >
              <span className="text-muted-foreground tabular-nums">{slot}</span>

              {file ? (
                <>
                  <span className="line-clamp-2 leading-tight font-medium break-all">
                    {file.fileName ?? "file"}
                  </span>
                  <span
                    aria-hidden
                    className={cn(
                      "mt-auto size-1.5 rounded-full",
                      file.ready
                        ? "bg-primary"
                        : "bg-muted-foreground animate-pulse",
                    )}
                  />
                </>
              ) : (
                <span className="mt-auto" aria-hidden>
                  —
                </span>
              )}
            </li>
          );
        },
      )}
    </ol>
  );
}
