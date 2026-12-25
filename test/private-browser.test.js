/**
 * Saving and Carry on in a private-style window, which Playwright's WebKit makes
 * unless given a profile: like Safari's private browsing, it won't keep Blobs in
 * IndexedDB. Needs Playwright: see shape-browser.test.js.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { browserType, skip, LIMIT, waitForSave, withStudio, openStudio, watchErrors } from "./browser.js";

const SHOTS = process.env.SHOTS || "";

test("a mosaic is saved and carried on in a private window", { skip, timeout: 300_000 }, (t) => withStudio(t, async (_, origin, step) => {
  const browser = await browserType.launch(); // not the helper's: no profile
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(LIMIT);
    // The refusal itself is the console's to report, not a fault.
    const errors = watchErrors(page);
    const ready = () => page.waitForFunction(() => !document.querySelector("#exportBtn").disabled);

    step("saving the demo");
    await openStudio(page, origin);
    await page.click("#demoBtn");
    await ready();
    await page.waitForFunction(() => /Saved on this device|wouldn't save/.test(document.querySelector("#savedText").textContent));
    assert.match(await page.textContent("#savedText"), /^Saved on this device/);
    const name = await page.textContent("#targetName");
    await page.selectOption("#borderSelect", "caption");
    await page.fill("#captionInput", "Kept in private");
    await ready();
    await waitForSave(page, { photo: name, caption: "Kept in private" });

    step("carrying on");
    await openStudio(page);
    await page.waitForSelector("#resumeBar:not([hidden])");
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "private-carry-on.png") });
    await page.click("#resumeBtn");
    await ready();
    assert.equal(await page.inputValue("#captionInput"), "Kept in private");
    await page.locator("#previewCanvas").scrollIntoViewIfNeeded();
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "private-carried-on.png") });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}));
