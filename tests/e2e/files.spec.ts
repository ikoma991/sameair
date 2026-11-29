import { expect, test } from "@playwright/test";

import {
  expectNoPageErrors,
  onlinePill,
  openDevice,
  readDownload,
  stageFiles,
  uniqueNetwork,
} from "./support/harness";

/**
 * Files, direct mode.
 *
 * Every file here keeps "Keep for 1 hour" off, so the suite exercises the
 * default path: a reservation, a PeerJS introduction through the local
 * signaling server, and bytes that never touch a server. Cloud copies have
 * their own opt-in spec because they need a configured bucket.
 */

const TRANSFER_BODY = "direct transfer payload\n".repeat(2_500);

test.describe("direct files", () => {
  test("a file transfers between two devices over WebRTC", async ({
    browser,
  }) => {
    test.slow();

    const network = uniqueNetwork("direct");

    const sender = await openDevice(browser, { network });
    const receiver = await openDevice(browser, { network });

    await expect(onlinePill(receiver.page, 2)).toBeVisible();

    await stageFiles(sender, [
      { name: "notes.txt", mimeType: "text/plain", body: TRANSFER_BODY },
    ]);
    await sender.page.getByRole("button", { name: "Share file" }).click();

    // No checkbox was ticked, so the item must be advertised as direct-only.
    await expect(
      sender.page.getByText("LAN only", { exact: true }),
    ).toBeVisible({
      timeout: 30_000,
    });

    const downloadButton = receiver.page.getByRole("button", {
      name: "Download",
      exact: true,
    });

    await expect(downloadButton).toBeEnabled({ timeout: 30_000 });

    const [download] = await Promise.all([
      receiver.page.waitForEvent("download", { timeout: 45_000 }),
      downloadButton.click(),
    ]);

    expect(download.suggestedFilename()).toBe("notes.txt");
    expect((await readDownload(download)).toString("utf8")).toBe(TRANSFER_BODY);

    expectNoPageErrors(receiver);
  });

  test("a direct-only file disappears when the sender closes its tab", async ({
    browser,
  }) => {
    test.slow();

    const network = uniqueNetwork("vanish");

    const sender = await openDevice(browser, { network });
    const receiver = await openDevice(browser, { network });

    await expect(onlinePill(receiver.page, 2)).toBeVisible();

    await stageFiles(sender, [
      { name: "burst.txt", mimeType: "text/plain", body: "gone with the tab" },
    ]);
    await sender.page.getByRole("button", { name: "Share file" }).click();

    // The delete control lives only on the file card, so this is unambiguous
    // even though the slot tiles also print the file name.
    const remoteCard = receiver.page.getByRole("button", {
      name: "Delete burst.txt",
    });

    await expect(remoteCard).toBeVisible({ timeout: 30_000 });

    await sender.context.close();

    // `pagehide` retires the row immediately when it lands; when it does not,
    // the offline sweep does within the documented window.
    await expect(remoteCard).toHaveCount(0, { timeout: 90_000 });
  });

  test("a sixth file is refused once five slots are used", async ({
    browser,
  }) => {
    test.slow();

    const device = await openDevice(browser, {
      network: uniqueNetwork("slots"),
    });

    const files = Array.from({ length: 5 }, (_, index) => ({
      name: `file-${index + 1}.txt`,
      mimeType: "text/plain",
      body: `file ${index + 1}`,
    }));

    await stageFiles(device, files);

    // A sixth pick is refused whole, not silently trimmed to five, and the
    // message points at the queue rather than the board: nothing is shared yet.
    await stageFiles(device, [
      { name: "sixth.txt", mimeType: "text/plain", body: "one too many" },
    ]);

    await expect(
      device.page.getByText(
        "All 5 slots are filled by the files you already picked. Share or remove one first.",
      ),
    ).toBeVisible();

    await device.page.getByRole("button", { name: "Share 5 files" }).click();

    await expect(device.page.getByText("5 of 5 slots used")).toBeVisible({
      timeout: 90_000,
    });

    // The picker is closed before a sixth reservation can be attempted.
    await expect(
      device.page.getByRole("button", { name: "Choose files" }),
    ).toBeDisabled();
    await expect(
      device.page.getByText(
        "All slots are in use. Delete a file to share another.",
      ),
    ).toBeVisible();

    // A sixth file dropped through the (hidden) input is refused and explained,
    // not silently ignored. The server-side rejection is covered by the
    // `convex-test` suites, which can race reservations directly.
    await stageFiles(device, [
      { name: "sixth.txt", mimeType: "text/plain", body: "one too many" },
    ]);

    await expect(
      device.page.getByText(
        "All 5 slots are taken. Delete a file to make room.",
      ),
    ).toBeVisible();

    expectNoPageErrors(device);
  });

  test("a pick that does not fit the free slots stages nothing", async ({
    browser,
  }) => {
    test.slow();

    const device = await openDevice(browser, {
      network: uniqueNetwork("overflow"),
    });

    const shared = Array.from({ length: 4 }, (_, index) => ({
      name: `shared-${index + 1}.txt`,
      mimeType: "text/plain",
      body: `shared file ${index + 1}`,
    }));

    await stageFiles(device, shared);
    await device.page.getByRole("button", { name: "Share 4 files" }).click();

    await expect(device.page.getByText("4 of 5 slots used")).toBeVisible({
      timeout: 90_000,
    });

    // The queue empties as each share lands; wait for that so the next pick is
    // measured against four shared files, not four plus one still in flight.
    await expect(
      device.page.getByText("Files stay on this network"),
    ).toHaveCount(0);

    // One slot is free, so a two-file pick is refused whole: the person picks
    // which file to keep, and the message names the real number of free slots.
    await stageFiles(device, [
      { name: "first.txt", mimeType: "text/plain", body: "one" },
      { name: "second.txt", mimeType: "text/plain", body: "two" },
    ]);

    await expect(
      device.page.getByText(
        "You picked 2 files, but only 1 slot is free. Pick fewer files.",
      ),
    ).toBeVisible();

    // Nothing was staged, so the queue and its Share button never appear.
    await expect(
      device.page.getByText("Files stay on this network"),
    ).toHaveCount(0);

    expectNoPageErrors(device);
  });
});
