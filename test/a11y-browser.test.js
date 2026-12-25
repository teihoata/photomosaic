/**
 * The studio by keyboard: names, where focus goes, what is announced, large
 * text, and what a page that didn't finish loading says. Needs Playwright:
 *   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright npm test
 * BROWSER=firefox runs them in Firefox instead of Chromium.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "../server/src/node.js";

const engine = process.env.BROWSER || "chromium";
async function findBrowser() {
  const at = process.env.PLAYWRIGHT_MODULE;
  try {
    const found = await import(at ? pathToFileURL(path.join(at, "index.mjs")).href : "playwright");
    return found[engine] ?? found.default?.[engine];
  } catch {
    return null;
  }
}
const browserType = await findBrowser();
const skip = !browserType && "Playwright isn't installed";

async function withStudio(work, launch = {}) {
  const server = createServer({ staticDir: "web" });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  let browser;
  try {
    browser = await browserType.launch(launch);
    await work(browser, `http://127.0.0.1:${server.address().port}`);
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

const focused = (page) => page.evaluate(() => document.activeElement.id);
const press = async (page, selector, key = "Enter") => {
  await page.focus(selector);
  await page.keyboard.press(key);
};
const hasFocus = (page, id) => page.waitForFunction((want) => document.activeElement.id === want, id);

test("a script that doesn't arrive is not called an old browser", { skip, timeout: 120_000 }, () =>
  withStudio(async (browser, origin) => {
    const page = await browser.newPage();
    await page.route("**/js/tiling.js", (route) => route.abort());
    await page.goto(origin);
    await page.getByRole("button", { name: "Reload" }).waitFor();
    assert.match(await page.locator("#loadFail").innerText(), /didn't finish loading/);
    assert.equal(await page.locator("#unsupported").isVisible(), false);
    assert.equal(await page.locator("#studio").isVisible(), false);
    await page.unroute("**/js/tiling.js");
    await press(page, "#loadFail button");
    await page.waitForFunction(() => document.getElementById("presetSelect").options.length > 0);
    assert.equal(await page.locator("#loadFail").isVisible(), false);
    assert.equal(await page.locator("#unsupported").isVisible(), false);
  }));

test("a browser that is too old, or has no JavaScript, is still told so", { skip, timeout: 120_000 }, () =>
  withStudio(async (browser, origin) => {
    const old = await browser.newPage();
    await old.addInitScript(() => delete AbortSignal.timeout);
    await old.goto(origin);
    assert.equal(await old.locator("#unsupported").isVisible(), true);
    assert.equal(await old.locator("#loadFail").isVisible(), false);
    const off = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
    await off.goto(origin);
    assert.equal(await off.locator("#unsupported").isVisible(), true);
  }));

test("focus stays put through working, dialogs and lists, and results are said", { skip, timeout: 600_000 }, () =>
  withStudio(async (browser, origin) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(120_000);
    await page.goto(origin);
    // Everything that can take focus has a name.
    const unnamed = () => page.evaluate(() => [...document.querySelectorAll("button,a[href],input:not([type=hidden]),select,textarea,summary,[tabindex]")]
      .filter((el) => el.getClientRects().length && el.tabIndex >= 0)
      .filter((el) => !(el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.labels?.[0]?.textContent || el.textContent).trim())
      .map((el) => el.outerHTML.slice(0, 80)));
    assert.deepEqual(await unnamed(), []);

    await press(page, "#demoBtn");
    await page.waitForFunction(() => !document.getElementById("exportBtn").disabled);
    await hasFocus(page, "demoBtn");
    assert.deepEqual(await unnamed(), []);
    assert.equal(await page.locator("#detailOut").getAttribute("aria-live"), "off");

    await press(page, "#exportBtn");
    await page.waitForFunction(() => !document.getElementById("printShop").hidden);
    await hasFocus(page, "exportBtn");
    assert.match(await page.locator("#previewStatus").textContent(), /ready to download/);

    // A dialog takes focus and hands it back.
    for (const [opener, dialog, close] of [["wallBtn", "wallDialog", "wallCloseBtn"], ["giftBtn", "giftDialog", "giftCloseBtn"], ["revealBtn", "revealDialog", "revealCloseBtn"]]) {
      await press(page, `#${opener}`);
      await hasFocus(page, close);
      assert.equal(await page.locator(`#${dialog}`).evaluate((d) => d.open), true);
      await page.keyboard.press("Escape");
      await hasFocus(page, opener);
    }

    await press(page, "#exploreBtn");
    await page.waitForFunction(() => !document.getElementById("exploreMakeBtn").disabled);
    await press(page, "#exploreMakeBtn");
    await hasFocus(page, "exploreDownload");
    assert.match(await page.locator("#exploreDialog > [role=status]").textContent(), /explorable-mosaic\.html/);
    await press(page, "#exploreAgainBtn");
    await hasFocus(page, "exploreMakeBtn");
    await page.keyboard.press("Escape");

    await press(page, "#giftBtn");
    await press(page, "#giftGrid button");
    await press(page, "#giftPins button");
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector("#giftGrid button")), true);
    await page.keyboard.press("Escape");

    // Zooming out as far as it goes leaves focus on the other zoom button.
    await press(page, "#zoomInBtn");
    await press(page, "#zoomOutBtn");
    await hasFocus(page, "zoomInBtn");

    await press(page, "#make-build", "Space");
    await page.waitForSelector("#buildList button");
    assert.match(await page.locator("#buildList button").first().getAttribute("aria-label"), /, symbol .+ with spare$/);
    await press(page, "#buildCanvas");
    assert.match(await page.locator("#buildStatus").textContent(), /symbol .+ row \d+, column \d+/);
    await press(page, "#buildList button");
    await press(page, "#partMergeBtn");
    await press(page, "#buildUndoBtn");
    assert.equal(await page.evaluate(() => document.activeElement.matches("#buildList button")), true);
    assert.notEqual(await focused(page), "buildUndoBtn");
  }));

// Twice the browser's text size, which is what the em media queries follow.
// Playwright's WebKit has no setting for it, so there the sizes are the usual ones.
const bigText = engine === "firefox" ? { firefoxUserPrefs: { "font.size.variable.x-western": 32 } } : {};

test("nothing scrolls sideways at 320 wide with text twice the size", { skip, timeout: 300_000 }, () =>
  withStudio(async (browser, origin) => {
    const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
    page.setDefaultTimeout(120_000);
    if (engine === "chromium") await (await page.context().newCDPSession(page)).send("Page.setFontSizes", { fontSizes: { standard: 32, fixed: 26 } });
    await page.goto(origin);
    if (engine !== "webkit") assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "32px");
    const spill = () => page.evaluate(() => {
      const box = document.querySelector("dialog[open]") ?? document.documentElement;
      return box.scrollWidth - box.clientWidth;
    });
    assert.equal(await spill(), 0, "start");
    await press(page, "#demoBtn");
    await page.waitForFunction(() => !document.getElementById("revealBtn").disabled);
    await page.waitForFunction(() => /Preview ready/.test(document.getElementById("previewStatus").textContent));
    assert.equal(await spill(), 0, "mosaic");
    await press(page, "#showTargetBtn");
    assert.equal(await spill(), 0, "crop");
    await press(page, "#showTargetBtn");
    await press(page, "#previewCanvas");
    assert.equal(await spill(), 0, "tile card");
    await page.keyboard.press("Escape");
    await press(page, "#giftBtn");
    await press(page, "#giftGrid button");
    assert.equal(await spill(), 0, "gift dialog with a moment");
    await page.keyboard.press("Escape");
    await press(page, "#revealBtn");
    assert.equal(await spill(), 0, "reveal dialog");
    await page.keyboard.press("Escape");
    await press(page, "#make-build", "Space");
    await page.waitForSelector("#buildList button");
    assert.equal(await spill(), 0, "build");
  }, bigText));

test("the saved files keep the keyboard's place, and the gift keeps still when asked", { skip, timeout: 600_000 }, () =>
  withStudio(async (browser, origin) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(120_000);
    await page.goto(origin);
    await press(page, "#demoBtn");
    await page.waitForFunction(() => !document.getElementById("giftBtn").disabled);
    await press(page, "#giftBtn");
    await press(page, "#giftGrid button");
    await press(page, "#giftMakeBtn");
    await hasFocus(page, "giftDownload");
    const html = await page.evaluate(async () => (await fetch(document.getElementById("giftDownload").href)).text());

    const gift = await browser.newPage({ viewport: { width: 320, height: 700 }, reducedMotion: "reduce" });
    await gift.setContent(html);
    await press(gift, "#unwrapBtn");
    await gift.locator("#greeting").waitFor();
    await press(gift, "#goBtn");
    await hasFocus(gift, "momentNext");
    await gift.keyboard.press("Enter"); // no flight: straight to the picture
    await hasFocus(gift, "replayBtn");
    assert.equal(await gift.locator("#findBtn").evaluate((b) => b.scrollWidth <= b.clientWidth), true);
    await press(gift, "#findBtn");
    await hasFocus(gift, "view");
    await press(gift, "#stopBtn");
    await hasFocus(gift, "findBtn");

    // Under reduced motion the clip is recorded without playing on screen.
    await page.keyboard.press("Escape");
    await press(page, "#revealBtn");
    await press(page, "#revealMakeBtn");
    await hasFocus(page, "revealCancelBtn");
    assert.equal(await page.locator("#revealStage").evaluate((c) => getComputedStyle(c).opacity), "0");
    await hasFocus(page, "revealDownload");
    await page.waitForFunction(() => document.getElementById("revealVideo").videoWidth > 0);
  }));
