import type { ReactNode } from "react";

import { ReconnectBanner } from "@/components/space/reconnect-banner";
import { NetworkNotice } from "@/components/space/network-notice";
import { SpaceHeader } from "@/components/space/space-header";

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <>
      <a
        href="#main"
        className="focus:bg-primary focus:text-primary-foreground sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      <header className="bg-background/80 sticky top-0 z-40 border-b backdrop-blur">
        <SpaceHeader />
      </header>

      <main
        id="main"
        className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:py-12"
      >
        <NetworkNotice />
        {children}
      </main>

      <footer className="border-t">
        <div className="text-muted-foreground mx-auto w-full max-w-5xl px-4 py-4 text-xs">
          Only devices on this network can see this board.
        </div>
      </footer>

      {/* Outside the blurred header: a filter/backdrop element would become
          the containing block for `fixed` and pin the notices to the header. */}
      <ReconnectBanner />
    </>
  );
}
