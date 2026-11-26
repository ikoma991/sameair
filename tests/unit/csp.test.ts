import { describe, expect, it } from "vitest";

import { contentSecurityPolicy } from "../../src/lib/server/csp";

const PRODUCTION_ENV = {
  NODE_ENV: "production",
  NEXT_PUBLIC_CONVEX_URL: "https://happy-otter-123.convex.cloud",
  NEXT_PUBLIC_CONVEX_SITE_URL: "https://happy-otter-123.convex.site",
  NEXT_PUBLIC_PEERJS_HOST: "0.peerjs.com",
  NEXT_PUBLIC_PEERJS_PORT: "443",
  NEXT_PUBLIC_PEERJS_SECURE: "true",
  B2_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
} as const;

describe("contentSecurityPolicy", () => {
  it("allows the live socket, signaling, and upload origins", () => {
    const csp = contentSecurityPolicy(PRODUCTION_ENV);

    expect(csp).toContain(
      "connect-src 'self' " +
        "https://happy-otter-123.convex.cloud " +
        "wss://happy-otter-123.convex.cloud " +
        "https://happy-otter-123.convex.site " +
        "wss://happy-otter-123.convex.site " +
        "wss://0.peerjs.com:443 " +
        "https://s3.us-west-004.backblazeb2.com",
    );
  });

  it("refuses framing, plugins, and remote scripts", () => {
    const csp = contentSecurityPolicy(PRODUCTION_ENV);

    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).not.toContain("unsafe-eval");
  });

  it("adds HMR and eval only in development", () => {
    const csp = contentSecurityPolicy({
      ...PRODUCTION_ENV,
      NODE_ENV: "development",
    });

    expect(csp).toContain("'unsafe-eval'");
    expect(csp).toContain("ws:");
    expect(csp).toContain("http:");
  });

  it("uses the PeerJS Cloud defaults when no signaling env is set", () => {
    const csp = contentSecurityPolicy({
      NODE_ENV: "production",
      NEXT_PUBLIC_CONVEX_URL: PRODUCTION_ENV.NEXT_PUBLIC_CONVEX_URL,
      NEXT_PUBLIC_CONVEX_SITE_URL: PRODUCTION_ENV.NEXT_PUBLIC_CONVEX_SITE_URL,
      B2_ENDPOINT: PRODUCTION_ENV.B2_ENDPOINT,
    });

    expect(csp).toContain("wss://0.peerjs.com:443");
  });

  it("falls back to the Backblaze wildcard only in development", () => {
    const dev = contentSecurityPolicy({
      ...PRODUCTION_ENV,
      NODE_ENV: "development",
      B2_ENDPOINT: undefined,
    });
    const production = contentSecurityPolicy({
      ...PRODUCTION_ENV,
      B2_ENDPOINT: undefined,
    });

    expect(dev).toContain("https://*.backblazeb2.com");
    expect(production).not.toContain("backblazeb2.com");
  });
});
