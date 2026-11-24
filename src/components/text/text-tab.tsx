"use client";

import { useBoard } from "@/hooks/use-board";
import { useNow } from "@/hooks/use-now";
import { useSession } from "@/hooks/use-session";
import { MAX_TEXT_NOTES } from "@/lib/constants";

import { TextCard } from "./text-card";
import { TextComposer } from "./text-composer";

/**
 * The text board.
 *
 * `board.items` already excludes other spaces and carries pending file rows,
 * so this filters to ready text notes and hides expired ones locally: the cron
 * deletes them within a minute, but the countdown must win the race for the
 * person watching it.
 *
 * One `useNow` feeds every card, so ten notes still run one interval, and the
 * timestamps agree to the second.
 */
export function TextTab() {
  const { status, identity } = useSession();
  const { items, devices } = useBoard();
  const now = useNow();

  const labels = new Map(
    (devices?.devices ?? []).map((device) => [device.deviceId, device.label]),
  );

  const notes = (items?.items ?? [])
    .flatMap((item) =>
      item.kind === "text" &&
      typeof item.text === "string" &&
      (item.expiresAt === undefined || item.expiresAt > now)
        ? [{ ...item, text: item.text }]
        : [],
    )
    .reverse();

  return (
    <section aria-labelledby="text-heading" className="flex flex-col gap-4">
      <div className="flex items-baseline justify-between gap-3">
        <h1 id="text-heading" className="text-lg font-semibold tracking-tight">
          Text
        </h1>
        <p className="text-muted-foreground text-xs tabular-nums">
          {notes.length} of {MAX_TEXT_NOTES} notes
        </p>
      </div>

      <TextComposer />

      {status === "ready" && items !== undefined && notes.length === 0 ? (
        <p className="border-border text-muted-foreground rounded-xl border border-dashed px-4 py-8 text-center text-sm">
          No notes yet. Anything shared here expires after an hour.
        </p>
      ) : null}

      {notes.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {notes.map((note) => (
            <li key={note.id}>
              <TextCard
                id={note.id}
                text={note.text}
                author={labels.get(note.deviceId) ?? "Another device"}
                isOwn={note.deviceId === identity?.deviceId}
                createdAt={note.createdAt}
                expiresAt={note.expiresAt}
                now={now}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
