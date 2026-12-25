/**
 * The browser tests' own way of loading the studio: a load whose scripts are
 * dropped is tried again, and nothing but that drop is forgiven. Chromium only,
 * as the fault it is for is.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { browserType, skip, withStudio, openStudio, watchErrors } from "./browser.js";

// Playwright can't fake ERR_NETWORK_CHANGED, so this stands in for it.
const DROP = /ERR_INTERNET_DISCONNECTED/;
const chromiumOnly = skip || (browserType.name() !== "chromium" && "Chromium only");

/** A page whose first request for one of the studio's scripts is dropped. */
async function droppingOnce(browser) {
  const page = await browser.newPage();
  let drops = 0;
  await page.route("**/js/jpeg-dpi.js", (route) => (drops++ ? route.continue() : route.abort("internetdisconnected")));
  return page;
}

test("a dropped load is tried again and reported, and real errors are still caught", { skip: chromiumOnly, timeout: 240_000 }, (t) =>
  withStudio(t, async (browser, origin, step) => {
    step("dropping the first load");
    const page = await droppingOnce(browser);
    const errors = watchErrors(page, DROP);
    assert.equal(await openStudio(page, origin, DROP), true);
    assert.equal(await page.isVisible("#unsupported"), false);
    assert.deepEqual(errors, []);

    step("real errors afterwards");
    await page.evaluate(() => {
      console.error("Failed to load resource: net::ERR_CONNECTION_REFUSED");
      setTimeout(() => {
        throw new Error("a real fault");
      });
    });
    await page.waitForTimeout(200);
    assert.deepEqual(errors, ["Failed to load resource: net::ERR_CONNECTION_REFUSED", "a real fault"]);

    step("a clean load");
    assert.equal(await openStudio(page, origin, DROP), false);

    step("any other failure");
    await assert.rejects(openStudio(await droppingOnce(browser), origin), /didn't start/);
  }));
