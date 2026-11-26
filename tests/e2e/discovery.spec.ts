import { expect, test } from "@playwright/test";

import {
  expectNoPageErrors,
  onlinePill,
  openDevice,
  openTab,
  postNote,
  uniqueNetwork,
} from "./support/harness";

/**
 * Automatic discovery, tab independence, and the "no polling" contract.
 *
 * These are the properties that make SameAir feel like one shared surface
 * rather than a sync tool: opening the site joins the network, tabs do not
 * fight over presence, and an idle board is silent.
 */

test.describe("network discovery", () => {
  test("two devices on the same network share one board", async ({
    browser,
  }) => {
    const network = uniqueNetwork("discover");

    const laptop = await openDevice(browser, { network });
    const phone = await openDevice(browser, { network });

    await expect(onlinePill(laptop.page, 2)).toBeVisible();
    await expect(onlinePill(phone.page, 2)).toBeVisible();

    expectNoPageErrors(laptop);
    expectNoPageErrors(phone);
  });

  test("different networks stay isolated", async ({ browser }) => {
    const laptop = await openDevice(browser, {
      network: uniqueNetwork("left"),
    });
    const phone = await openDevice(browser, {
      network: uniqueNetwork("right"),
    });

    await expect(onlinePill(laptop.page, 1)).toBeVisible();
    await expect(onlinePill(phone.page, 1)).toBeVisible();

    await postNote(laptop, "only for the left network");

    // A note that does arrive would arrive in well under this window, so an
    // absence after the wait is meaningful rather than a race.
    await phone.page.waitForTimeout(3_000);
    await expect(
      phone.page.getByText("only for the left network", { exact: true }),
    ).toHaveCount(0);

    expectNoPageErrors(laptop);
    expectNoPageErrors(phone);
  });

  test("closing one tab keeps the device and its other tab online", async ({
    browser,
  }) => {
    const network = uniqueNetwork("tabs");

    const laptop = await openDevice(browser, { network });
    const secondTab = await openTab(laptop);
    const phone = await openDevice(browser, { network });

    await expect(onlinePill(phone.page, 2)).toBeVisible();

    await secondTab.close();

    // The browser still has a live tab, so the device is online. If `leave`
    // retired the device instead of just that tab, the phone would drop to one
    // within a heartbeat.
    await phone.page.waitForTimeout(3_000);
    await expect(onlinePill(phone.page, 2)).toBeVisible();
    await expect(onlinePill(laptop.page, 2)).toBeVisible();
  });

  test("one session request per load, and no board polling", async ({
    browser,
  }) => {
    const device = await openDevice(browser, {
      network: uniqueNetwork("idle"),
    });

    const sessionCalls = () =>
      device.requests.filter((path) => path === "/api/session").length;

    expect(sessionCalls()).toBe(1);

    // Idle long enough for a polling implementation to have fired several
    // times. The heartbeat is a WebSocket mutation, not an HTTP request.
    await device.page.waitForTimeout(4_000);

    expect(sessionCalls()).toBe(1);
    expect(
      device.requests.filter((path) => path.startsWith("/api/space")),
    ).toEqual([]);
  });
});
