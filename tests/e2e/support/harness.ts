import {
  expect,
  type Browser,
  type BrowserContext,
  type Download,
  type Page,
} from "@playwright/test";

/**
 * Shared plumbing for the end-to-end suite.
 *
 * Two ideas keep the tests honest:
 *
 * 1. A device is a browser context, so `localStorage` (the device id) and the
 *    simulated network come for free. Two contexts are two distinct devices,
 *    exactly like two browsers on one Wi-Fi.
 * 2. Tests never look at internal state. They type, click, and read the DOM —
 *    the same path a person takes.
 *
 * Every test asks for its own simulated network so parallel tests and leftover
 * rows from an earlier run cannot leak into an assertion.
 */

/** Keep in sync with `APP_PORT` in `playwright.config.ts`. */
export const APP_ORIGIN = "http://localhost:3100";

/** Key the client reads to emit `x-sameair-dev-network` (dev only). */
const DEV_NETWORK_STORAGE_KEY = "sameair.dev-network";

export type Device = {
  context: BrowserContext;
  /** The first tab. Additional tabs are opened with `openTab`. */
  page: Page;
  /** Console errors and uncaught exceptions from every tab of this device. */
  errors: string[];
  /** Same-origin request paths, for "no polling" assertions. */
  requests: string[];
};

export type InMemoryFile = {
  name: string;
  mimeType: string;
  body: string;
};

let networkSequence = 0;

/**
 * A unique simulated network label.
 *
 * The server only honours it in development with `DEV_NETWORK_OVERRIDE=1`, and
 * it must match `[a-z0-9][a-z0-9_-]{0,62}` — hence base-36 suffixes.
 */
export function uniqueNetwork(prefix = "e2e"): string {
  networkSequence += 1;

  return `${prefix}-${Date.now().toString(36)}-${networkSequence.toString(36)}`;
}

/** A fresh browser context that will join `network` instead of its IP space. */
export async function openDevice(
  browser: Browser,
  options: { network: string },
): Promise<Device> {
  const context = await browser.newContext({ acceptDownloads: true });

  await context.addInitScript(
    ({ storageKey, network }) => {
      try {
        window.localStorage.setItem(storageKey, network);
      } catch {
        // localStorage can be unavailable in a locked-down profile; the test
        // would then fall back to the real IP space and fail loudly.
      }

      // A per-document marker, so a test can prove a board update arrived
      // without a reload.
      const scoped = window as Window & { __e2eDocumentId?: string };
      scoped.__e2eDocumentId = Math.random().toString(36).slice(2);
    },
    { storageKey: DEV_NETWORK_STORAGE_KEY, network: options.network },
  );

  const device: Device = {
    context,
    page: await context.newPage(),
    errors: [],
    requests: [],
  };

  watch(device.page, device);
  await loadBoard(device.page);

  return device;
}

/** A second tab of the same browser: same device id, new tab id. */
export async function openTab(device: Device): Promise<Page> {
  const page = await device.context.newPage();

  watch(page, device);
  await loadBoard(page);

  return page;
}

async function loadBoard(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForBoard(page);
}

/** Resolves once the token is joined and the live board has rendered. */
export async function waitForBoard(page: Page): Promise<void> {
  // The tab list is in the static shell, so it proves the document loaded…
  await expect(page.getByRole("tab", { name: "Text" })).toBeVisible({
    timeout: 60_000,
  });

  // …while the presence pill only renders after `session.join` resolves and
  // `board.devices` has produced a snapshot.
  await expect(page.getByLabel(/\d+ devices? online/)).toBeVisible({
    timeout: 30_000,
  });
}

/** The device-count pill, e.g. "2 devices online". */
export function onlinePill(page: Page, count: number) {
  return page.getByLabel(
    `${count} ${count === 1 ? "device" : "devices"} online`,
  );
}

/** Changes whenever the document reloads; used to prove live updates. */
export function documentId(page: Page): Promise<string | undefined> {
  return page.evaluate(
    () => (window as Window & { __e2eDocumentId?: string }).__e2eDocumentId,
  );
}

/** Fail a test when any tab logged an error or threw. */
export function expectNoPageErrors(device: Device): void {
  expect(device.errors, "the page reported errors").toEqual([]);
}

/** Switch to the Text panel. */
export async function openTextTab(device: Device): Promise<void> {
  await device.page.getByRole("tab", { name: "Text" }).click();
}

/** Type a note and share it. */
export async function postNote(device: Device, text: string): Promise<void> {
  await openTextTab(device);

  await device.page.getByLabel("Note text").fill(text);
  await device.page.getByRole("button", { name: "Share", exact: true }).click();
}

/** Stage files through the hidden picker, as the file dialog would. */
export async function stageFiles(
  device: Device,
  files: InMemoryFile[],
): Promise<void> {
  await device.page.locator('input[type="file"]').setInputFiles(
    files.map((file) => ({
      name: file.name,
      mimeType: file.mimeType,
      buffer: Buffer.from(file.body, "utf8"),
    })),
  );
}

/** Read a completed download as a Buffer. */
export async function readDownload(download: Download): Promise<Buffer> {
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];

  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

function watch(page: Page, device: Device): void {
  page.on("console", (message) => {
    if (message.type() === "error") {
      device.errors.push(message.text());
    }
  });

  page.on("pageerror", (error) => {
    device.errors.push(`${error.name}: ${error.message}`);
  });

  page.on("request", (request) => {
    const url = new URL(request.url());

    if (url.origin === APP_ORIGIN) {
      device.requests.push(url.pathname);
    }
  });
}
