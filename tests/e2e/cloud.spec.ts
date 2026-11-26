import { expect, test } from "@playwright/test";

import {
  onlinePill,
  openDevice,
  readDownload,
  stageFiles,
  uniqueNetwork,
} from "./support/harness";

/**
 * Files, cloud mode.
 *
 * Opt-in and off by default for a reason: these tests upload to a real bucket
 * and spend real storage, so they are skipped unless `E2E_CLOUD=1` is set and
 * the Convex deployment has a bucket configured. Everything else in this suite
 * runs with no credentials beyond the dev Convex deployment.
 *
 *   E2E_CLOUD=1 pnpm test:e2e
 */

const enabled = process.env.E2E_CLOUD === "1";

const BODY = "kept in the cloud\n".repeat(1_000);

test.describe("cloud copies", () => {
  test.skip(
    !enabled,
    "Set E2E_CLOUD=1 to upload to the bucket configured on the Convex deployment.",
  );

  test("a kept file downloads after the sender closes its tab", async ({
    browser,
  }) => {
    test.slow();

    const network = uniqueNetwork("cloud");

    const sender = await openDevice(browser, { network });
    const receiver = await openDevice(browser, { network });

    await expect(onlinePill(receiver.page, 2)).toBeVisible();

    await stageFiles(sender, [
      { name: "kept.txt", mimeType: "text/plain", body: BODY },
    ]);

    const keep = sender.page.getByRole("checkbox", {
      name: /Keep for 1 hour/,
    });

    await expect(keep).toBeEnabled();
    await keep.check();

    await sender.page.getByRole("button", { name: "Share file" }).click();

    // "Kept" means the object exists in B2 and `expiresAt` is set; only then
    // can the copy outlive the tab that uploaded it.
    await expect(sender.page.getByText("Kept", { exact: true })).toBeVisible({
      timeout: 120_000,
    });

    const remoteCard = receiver.page.getByRole("button", {
      name: "Delete kept.txt",
    });
    await expect(remoteCard).toBeVisible({ timeout: 30_000 });

    await sender.context.close();

    const downloadButton = receiver.page.getByRole("button", {
      name: "Download",
      exact: true,
    });

    await expect(downloadButton).toBeEnabled({ timeout: 60_000 });

    const [download] = await Promise.all([
      receiver.page.waitForEvent("download", { timeout: 45_000 }),
      downloadButton.click(),
    ]);

    expect((await readDownload(download)).toString("utf8")).toBe(BODY);
  });
});
