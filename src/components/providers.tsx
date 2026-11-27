"use client";

import { ConvexProvider, ConvexReactClient } from "convex/react";
import { ThemeProvider } from "next-themes";
import { useState, type ReactNode } from "react";

import { SessionErrorBoundary } from "@/components/session-error-boundary";
import { SessionProvider } from "@/hooks/use-session";

function createConvexClient() {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;

  if (!url) {
    throw new Error(
      "NEXT_PUBLIC_CONVEX_URL is not set. Run `npx convex dev` to configure a deployment.",
    );
  }

  return new ConvexReactClient(url);
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(createConvexClient);

  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="dark"
      enableSystem={false}
      disableTransitionOnChange
    >
      <ConvexProvider client={client}>
        <SessionProvider>
          <SessionErrorBoundary>{children}</SessionErrorBoundary>
        </SessionProvider>
      </ConvexProvider>
    </ThemeProvider>
  );
}
