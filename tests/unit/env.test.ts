import { describe, expect, it, vi } from "vitest";

// `env.ts` starts with `import "server-only"`, which throws outside a React
// Server Component. The module under test is the parser, not that guard.
vi.mock("server-only", () => ({}));

import { parseEnv } from "../../src/lib/server/env";

const VALID = {
  NETWORK_SALT: "n".repeat(32),
  SESSION_SECRET: "s".repeat(32),
  APP_ORIGIN: "https://sameair.example.com",
  NEXT_PUBLIC_CONVEX_URL: "https://example.convex.cloud",
  NEXT_PUBLIC_CONVEX_SITE_URL: "https://example.convex.site",
} satisfies Record<string, string>;

const parseWith = (overrides: Record<string, string | undefined> = {}) =>
  parseEnv({ ...VALID, ...overrides });

describe("environment validation", () => {
  it("applies PeerJS defaults and keeps the dev override off", () => {
    const env = parseWith();

    expect(env.NEXT_PUBLIC_PEERJS_HOST).toBe("0.peerjs.com");
    expect(env.NEXT_PUBLIC_PEERJS_PORT).toBe(443);
    expect(env.NEXT_PUBLIC_PEERJS_PATH).toBe("/");
    expect(env.NEXT_PUBLIC_PEERJS_SECURE).toBe(true);
    expect(env.DEV_NETWORK_OVERRIDE).toBe(false);
  });

  it("parses explicit PeerJS settings and the dev override", () => {
    const env = parseWith({
      NEXT_PUBLIC_PEERJS_HOST: "localhost",
      NEXT_PUBLIC_PEERJS_PORT: "9000",
      NEXT_PUBLIC_PEERJS_PATH: "/peerjs",
      NEXT_PUBLIC_PEERJS_SECURE: "false",
      DEV_NETWORK_OVERRIDE: "1",
    });

    expect(env.NEXT_PUBLIC_PEERJS_HOST).toBe("localhost");
    expect(env.NEXT_PUBLIC_PEERJS_PORT).toBe(9000);
    expect(env.NEXT_PUBLIC_PEERJS_PATH).toBe("/peerjs");
    expect(env.NEXT_PUBLIC_PEERJS_SECURE).toBe(false);
    expect(env.DEV_NETWORK_OVERRIDE).toBe(true);
  });

  it("strips unknown keys so Convex CLI variables never enter the result", () => {
    const env = parseWith({ CONVEX_DEPLOYMENT: "dev:example" });

    expect(Object.keys(env)).not.toContain("CONVEX_DEPLOYMENT");
  });

  it.each(["NETWORK_SALT", "SESSION_SECRET"] as const)(
    "requires %s",
    (name) => {
      const source: Record<string, string> = { ...VALID };
      delete source[name];

      expect(() => parseEnv(source)).toThrow(name);
    },
  );

  it("rejects a short secret without echoing its value", () => {
    const short = "too-short-to-be-safe";

    let message = "";

    try {
      parseWith({ SESSION_SECRET: short });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain("at least 32 characters");
    expect(message).not.toContain(short);
  });

  it("rejects non-HTTP URLs", () => {
    expect(() => parseWith({ APP_ORIGIN: "javascript:alert(1)" })).toThrow(
      "APP_ORIGIN",
    );
    expect(() =>
      parseWith({ NEXT_PUBLIC_CONVEX_URL: "ftp://example.com" }),
    ).toThrow("NEXT_PUBLIC_CONVEX_URL");
  });

  it.each([
    "https://sameair.example.com/",
    "https://sameair.example.com/app",
    "https://sameair.example.com?x=1",
    "https://sameair.example.com#top",
  ])("rejects a non-bare APP_ORIGIN: %s", (origin) => {
    expect(() => parseWith({ APP_ORIGIN: origin })).toThrow("APP_ORIGIN");
  });

  it("accepts a localhost origin with a port", () => {
    expect(parseWith({ APP_ORIGIN: "http://localhost:3000" }).APP_ORIGIN).toBe(
      "http://localhost:3000",
    );
  });

  it("rejects an out-of-range PeerJS port", () => {
    expect(() => parseWith({ NEXT_PUBLIC_PEERJS_PORT: "70000" })).toThrow(
      "NEXT_PUBLIC_PEERJS_PORT",
    );
    expect(() => parseWith({ NEXT_PUBLIC_PEERJS_PORT: "not-a-port" })).toThrow(
      "NEXT_PUBLIC_PEERJS_PORT",
    );
  });
});
