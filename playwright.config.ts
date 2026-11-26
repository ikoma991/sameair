import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end suite.
 *
 * The browser talks to a real Next.js dev server and a real Convex deployment;
 * nothing is mocked. That is deliberate: the behaviour under test is the
 * interaction between the derived network space, the reactive board, presence,
 * and WebRTC, and a mocked backend would not reproduce it.
 *
 * Two servers are started:
 *
 * - `scripts/peer-server.ts` — local PeerJS signaling, so tests never depend on
 *   PeerJS Cloud.
 * - `next dev` on a dedicated port — dev, not a production build, because the
 *   simulated network header is refused in production.
 *
 * Isolation comes from the dev network override: every test asks for a unique
 * simulated network, so the suite never sees a developer's own board and two
 * parallel tests never see each other. `DEV_NETWORK_OVERRIDE` is set here
 * rather than relying on `.env.local`, and `APP_ORIGIN` is pointed at the test
 * port because `/api/session` rejects a mismatched Origin.
 *
 * Prerequisites: `.env.local` must have `NEXT_PUBLIC_CONVEX_URL`,
 * `NETWORK_SALT`, and a `SESSION_SECRET` matching the Convex deployment.
 * On a fresh clone, run `pnpm test:e2e:install` once to fetch Chromium.
 */

const APP_PORT = 3100;
const APP_URL = `http://localhost:${APP_PORT}`;
const PEER_PORT = 9000;

export default defineConfig({
  testDir: "./tests/e2e",
  // One worker: WebRTC transfers between two contexts are CPU-bound, and a
  // single Next dev process compiles routes on first hit.
  workers: 1,
  fullyParallel: false,
  forbidOnly: process.env.CI === "true",
  retries: process.env.CI === "true" ? 2 : 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter:
    process.env.CI === "true"
      ? [["github"], ["html", { open: "never" }]]
      : [["list"]],
  use: {
    baseURL: APP_URL,
    trace: "retain-on-failure",
    video: "off",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "node scripts/peer-server.ts",
      url: `http://127.0.0.1:${PEER_PORT}`,
      reuseExistingServer: process.env.CI !== "true",
      timeout: 30_000,
      env: { ...process.env, PEER_PORT: String(PEER_PORT) },
    },
    {
      command: `pnpm exec next dev --port ${APP_PORT} --hostname localhost`,
      url: `${APP_URL}/api/health`,
      reuseExistingServer: process.env.CI !== "true",
      timeout: 180_000,
      env: {
        ...process.env,
        // The live board is compiled per request in dev; keep the dev-only
        // overrides explicit so `.env.local` cannot quietly change them.
        APP_ORIGIN: APP_URL,
        DEV_NETWORK_OVERRIDE: "1",
        NEXT_PUBLIC_PEERJS_HOST: "localhost",
        NEXT_PUBLIC_PEERJS_PORT: String(PEER_PORT),
        NEXT_PUBLIC_PEERJS_PATH: "/",
        NEXT_PUBLIC_PEERJS_SECURE: "false",
      },
    },
  ],
});
