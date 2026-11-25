"use client";

import { cn } from "cn";
import { useState } from "react";

import { FilesTab } from "@/components/files/files-tab";
import { TextTab } from "@/components/text/text-tab";

const TABS = [
  { id: "files", label: "Files" },
  { id: "text", label: "Text" },
] as const;

type TabId = (typeof TABS)[number]["id"];

/**
 * Files / Text switch.
 *
 * Both panels stay mounted and the inactive one is hidden, so staging a file
 * and peeking at the notes does not lose the queue. It also means the switch
 * is instant: the board query is shared, and no panel refetches on open.
 */
export function BoardTabs() {
  const [active, setActive] = useState<TabId>("files");

  function move(direction: 1 | -1) {
    const index = TABS.findIndex((tab) => tab.id === active);
    const next = TABS[(index + direction + TABS.length) % TABS.length]!;

    setActive(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  }

  return (
    <div className="flex flex-col gap-6">
      <div
        role="tablist"
        aria-label="Board sections"
        className="bg-muted/60 ring-foreground/10 inline-flex w-fit rounded-lg p-1 ring-1"
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") {
            event.preventDefault();
            move(1);
          } else if (event.key === "ArrowLeft") {
            event.preventDefault();
            move(-1);
          }
        }}
      >
        {TABS.map((tab) => (
          <button
            key={tab.id}
            id={`tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={active === tab.id}
            aria-controls={`panel-${tab.id}`}
            tabIndex={active === tab.id ? 0 : -1}
            onClick={() => setActive(tab.id)}
            className={cn(
              "focus-visible:ring-ring/50 rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:ring-3 focus-visible:outline-none",
              active === tab.id
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {TABS.map((tab) => (
        <div
          key={tab.id}
          id={`panel-${tab.id}`}
          role="tabpanel"
          aria-labelledby={`tab-${tab.id}`}
          hidden={active !== tab.id}
        >
          {tab.id === "files" ? <FilesTab /> : <TextTab />}
        </div>
      ))}
    </div>
  );
}
