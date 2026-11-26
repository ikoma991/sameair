import { PeerServer } from "peer";

/**
 * Local PeerJS signaling server for end-to-end tests.
 *
 * PeerJS Cloud is fine for development, but a test suite must not depend on a
 * public service: it rate-limits, it can be down, and a suite that talks to it
 * is testing someone else's uptime. This process only brokers introductions —
 * file bytes still travel over the browser-to-browser data channel, so nothing
 * here sees a file.
 *
 * Run directly with Node's built-in TypeScript support:
 *
 *   node scripts/peer-server.ts
 *   PEER_PORT=9100 node scripts/peer-server.ts
 *
 * The client is pointed at it by `NEXT_PUBLIC_PEERJS_*`, which the Playwright
 * config sets for the web server it starts. Keep the defaults in sync with
 * `PEER_PORT` / `PEER_PATH` there.
 */

const DEFAULT_PORT = 9000;
const DEFAULT_PATH = "/";

function readPort(): number {
  const raw = process.env.PEER_PORT;
  const port = raw === undefined ? DEFAULT_PORT : Number(raw);

  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    console.error(`PEER_PORT must be a TCP port, received: ${String(raw)}`);
    process.exit(1);
  }

  return port;
}

const port = readPort();
const path = process.env.PEER_PATH ?? DEFAULT_PATH;

const server = PeerServer({
  port,
  path,
  // Discovery lets a test enumerate peers; harmless here because the server is
  // bound to the test machine.
  allow_discovery: true,
});

// Express mounts the API under `<path>peerjs`; the bare mount path answers with
// a small JSON description, which Playwright uses as its readiness probe.
console.log(`PeerServer listening on http://localhost:${port}${path}`);
console.log("Signaling only: file bytes never pass through this process.");

server.on("error", (error) => {
  console.error(`PeerServer error: ${error.message}`);
});

function shutdown(): void {
  // Playwright sends SIGTERM when the run ends. The underlying HTTP and
  // WebSocket servers keep the loop alive, and there is no state worth
  // flushing, so an immediate exit is both safe and predictable.
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
