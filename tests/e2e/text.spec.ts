import { expect, test } from "@playwright/test";

import {
  documentId,
  expectNoPageErrors,
  onlinePill,
  openDevice,
  openTextTab,
  postNote,
  uniqueNetwork,
} from "./support/harness";

/**
 * Text notes: live delivery, cross-device deletion, and the absence of a
 * reload behind either one.
 */

test.describe("text notes", () => {
  test("a note appears on the other device without a reload", async ({
    browser,
  }) => {
    const network = uniqueNetwork("text");

    const laptop = await openDevice(browser, { network });
    const phone = await openDevice(browser, { network });

    await expect(onlinePill(phone.page, 2)).toBeVisible();

    // Reading this before and after proves the update arrived over the live
    // connection rather than by navigating.
    const loadIdBefore = await documentId(phone.page);

    await postNote(laptop, "Ship it before lunch.");

    await openTextTab(phone);
    await expect(
      phone.page.getByText("Ship it before lunch.", { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    expect(await documentId(phone.page)).toBe(loadIdBefore);

    expectNoPageErrors(laptop);
    expectNoPageErrors(phone);
  });

  test("any device can delete a note after confirming", async ({ browser }) => {
    const network = uniqueNetwork("delete");

    const laptop = await openDevice(browser, { network });
    const phone = await openDevice(browser, { network });

    await expect(onlinePill(phone.page, 2)).toBeVisible();

    await postNote(laptop, "delete me from the other device");

    await openTextTab(phone);

    const card = phone.page
      .getByRole("article")
      .filter({ hasText: "delete me from the other device" });

    await expect(card).toBeVisible();

    await card.getByRole("button", { name: "Delete note" }).click();
    await phone.page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete", exact: true })
      .click();

    // The deletion is confirmed on the device that did not create the note,
    // which is the point: there are no owners in a space.
    await expect(card).toHaveCount(0);
    await expect(
      laptop.page.getByText("delete me from the other device", { exact: true }),
    ).toHaveCount(0, { timeout: 15_000 });

    expectNoPageErrors(laptop);
    expectNoPageErrors(phone);
  });
});
