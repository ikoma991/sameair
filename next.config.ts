import { networkInterfaces } from "node:os";
import type { NextConfig } from "next";

/**
 * Development-only dev-origin allowlist.
 *
 * Next blocks its dev-only endpoints (`/_next/hmr`, RSC refreshes) for any
 * hostname it was not started with. Opening the board from a phone over the
 * LAN therefore breaks the client's live channel and leaves it reloading
 * forever on "Connecting…". The addresses are read from the machine instead of
 * hardcoding a DHCP lease, and extra hostnames (tunnels) can be added through
 * `DEV_ALLOWED_ORIGINS`.
 *
 * `allowedDevOrigins` has no effect on a production build.
 */
function devOrigins(): string[] {
  const origins = new Set<string>();

  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === "IPv4" && !address.internal) {
        origins.add(address.address);
      }
    }
  }

  for (const entry of (process.env.DEV_ALLOWED_ORIGINS ?? "").split(",")) {
    const host = entry
      .trim()
      .replace(/^https?:\/\//, "")
      .replace(/:\d+$/, "");

    if (host) {
      origins.add(host);
    }
  }

  return [...origins];
}

/**
 * Baseline hardening applied to every response.
 *
 * The Content-Security-Policy lands later (task 6.4), once the Backblaze and
 * PeerJS origins it has to allow are known — guessing them now would either
 * break the app or ship a policy so loose it is decorative.
 */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    // SameAir needs none of these; clipboard access stays at the browser
    // default because the copy buttons depend on it.
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Dev only: lets a phone on the LAN use the live channel (see `devOrigins`).
  allowedDevOrigins: devOrigins(),
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
  /* config options here */
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
