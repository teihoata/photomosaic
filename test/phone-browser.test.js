/**
 * The main path at phone size, by touch: the demo, a tile's card, swap and drop,
 * caption, export, print PDF, explorable and gift files, and Carry on. Needs
 * Playwright: see shape-browser.test.js. SHOTS=/some/folder saves screenshots.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PHONE_CANVAS_PIXELS } from "../web/js/print-size.js";
import { browserType, skip, LIMIT, revealOffered, waitForSave, withStudio, openStudio, watchErrors } from "./browser.js";

const SHOTS = process.env.SHOTS || "";
const CAPTION = "Māori whānau at Ōhope";

test("the main path works at phone size, by touch", { skip, timeout: 600_000 }, (t) => withStudio(t, async (browser, origin, step) => {
  const phone = {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    acceptDownloads: true,
    // Firefox has no mobile mode.
    ...(browserType.name() === "firefox" ? {} : { isMobile: true }),
  };
  const context = await browser.newContext(phone);
  context.setDefaultTimeout(LIMIT);
  const page = await context.newPage();
  const errors = watchErrors(page);
  const outside = [];
  page.on("request", (r) => !r.url().startsWith(origin) && !/^(blob|data):/.test(r.url()) && outside.push(r.url()));

  let shots = 0;
  const shot = async (label, on = page) => SHOTS && on.screenshot({ path: path.join(SHOTS, `phone-${String(++shots).padStart(2, "0")}-${label}.png`) });
  /** Nothing runs off the side, and an open dialog is all on the screen. */
  const fits = async (where, on = page) => {
    const found = await on.evaluate(() => {
      const box = document.querySelector("dialog[open]")?.getBoundingClientRect();
      return { wide: document.documentElement.scrollWidth, screen: innerWidth, dialog: box && [box.left, box.top, box.right, box.bottom].map(Math.round) };
    });
    assert.ok(found.screen === 390 && found.wide <= 390, `${where}: ${found.wide} px wide on a ${found.screen} px screen`);
    if (found.dialog) {
      const [left, top, right, bottom] = found.dialog;
      assert.ok(left >= 0 && top >= 0 && right <= 390 && bottom <= 844, `${where}: the dialog is at ${found.dialog}`);
    }
  };
  const tap = (selector, on = page) => on.locator(selector).tap();
  const ready = () => page.waitForFunction(() => !document.querySelector("#exportBtn").disabled);
  const save = async (button, on = page) => {
    const [file] = await Promise.all([on.waitForEvent("download"), tap(button, on)]);
    const to = path.join(SHOTS || fs.mkdtempSync("/tmp/phone-"), `phone-${file.suggestedFilename()}`);
    await file.saveAs(to);
    return to;
  };

  step("opening the page");
  await openStudio(page, origin);
  await shot("start");
  await fits("start");

  step("the demo");
  await tap("#demoBtn");
  await ready();
  await page.locator("#previewCanvas").scrollIntoViewIfNeeded();
  await shot("mosaic");
  await fits("mosaic");

  step("tapping a tile");
  await tap("#previewCanvas");
  await page.waitForSelector("#tileCard[open]");
  await shot("tile-card");
  await fits("tile card");

  step("swapping it");
  const before = await page.textContent("#tileName");
  await tap("#swapTileBtn");
  await page.waitForFunction((name) => document.querySelector("#tileName").textContent !== name, before);
  assert.equal(await page.isVisible("#tileCard"), true);
  await shot("swapped");

  step("dropping a photo");
  const dropped = await page.textContent("#tileName");
  const photos = () => page.textContent("#libraryStats");
  const had = await photos();
  await tap("#removeTileBtn");
  await page.waitForSelector("#tileCard:not([open])", { state: "attached" });
  await page.waitForFunction((text) => document.querySelector("#libraryStats").textContent !== text, had);
  await ready();
  await tap("#previewCanvas");
  await page.waitForSelector("#tileCard[open]");
  assert.notEqual(await page.textContent("#tileName"), dropped);
  await tap("#closeCardBtn");

  step("moving the crop");
  await tap("#showTargetBtn");
  await tap("#zoomInBtn");
  await page.waitForSelector("#cropResetBtn:not([hidden])");
  await shot("crop");
  await tap("#showTargetBtn");
  await ready();

  step("a border and a caption");
  await page.selectOption("#borderSelect", "caption");
  await page.fill("#captionInput", CAPTION);
  await ready();
  await page.locator("#previewCanvas").scrollIntoViewIfNeeded();
  await shot("caption");
  await fits("caption");

  step("a reveal clip");
  if (await revealOffered(t, page)) {
    await tap("#revealBtn");
    await tap("#revealMakeBtn");
    await page.waitForSelector("#revealDone:not([hidden])");
    await shot("reveal");
    await fits("reveal");
    await tap("#revealCloseBtn");
  }

  step("exporting");
  await tap("#exportBtn");
  await page.waitForSelector("#outputs a.download.primary");
  await page.locator("#outputs").scrollIntoViewIfNeeded();
  await shot("export");
  await fits("export");
  assert.equal((await fs.promises.readFile(await save("#outputs a.download.primary"))).subarray(0, 2).toString("hex"), "ffd8");

  step("the print PDF");
  await tap("#pdfBtn");
  await page.waitForSelector("#pdfLinks a");
  await page.locator("#pdfLinks").scrollIntoViewIfNeeded();
  await shot("pdf");
  await fits("print PDF");
  assert.equal((await fs.promises.readFile(await save("#pdfLinks a >> nth=0"))).subarray(0, 5).toString(), "%PDF-");

  step("exporting within an iPhone's canvas limit");
  assert.deepEqual(errors, []);
  await page.evaluate((max) => (window.MOSAIC_CONFIG = { ...window.MOSAIC_CONFIG, maxCanvasPixels: max }), PHONE_CANVAS_PIXELS);
  await page.fill("#captionInput", `${CAPTION}!`); // the old files no longer match
  await ready();
  await tap("#exportBtn");
  await page.waitForSelector("#fitDpiBtn:not([hidden])");
  await page.locator("#fitDpiBtn").scrollIntoViewIfNeeded();
  await shot("lower-dpi-offer");
  await tap("#fitDpiBtn");
  await page.waitForSelector("#outputs a.download.primary");
  await fits("lower DPI");
  // The refused size is reported to the console, once. Firefox says only "Error".
  const refused = errors.splice(0);
  assert.equal(refused.length, 1, refused.join("\n"));
  assert.match(refused[0], /^Error$|CanvasTooLargeError|an image that large/);

  step("the explorable file");
  await tap("#exploreBtn");
  await fits("explorable set-up");
  await tap("#exploreMakeBtn");
  await page.waitForSelector("#exploreDone:not([hidden])");
  await shot("explorable-made");
  await fits("explorable made");
  const explorable = await save("#exploreDownload");
  await tap("#exploreCloseBtn");

  step("the gift file");
  await tap("#giftBtn");
  await page.fill("#giftTo", "Nan");
  await page.fill("#giftMessage", "Seventy years of us.");
  await fits("gift set-up");
  await tap("#giftMakeBtn");
  await page.waitForSelector("#giftDone:not([hidden])");
  await shot("gift-made");
  await fits("gift made");
  const gift = await save("#giftDownload");
  await tap("#giftCloseBtn");

  step("saving and carrying on");
  const name = await page.textContent("#targetName");
  await waitForSave(page, { photo: name, caption: `${CAPTION}!` });
  await openStudio(page);
  await page.waitForSelector("#resumeBar:not([hidden])");
  await shot("carry-on");
  await fits("carry on");
  await tap("#resumeBtn");
  await ready();
  assert.equal(await page.inputValue("#captionInput"), `${CAPTION}!`);
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  await context.close();

  /** Open a saved file on the phone, with nothing from the internet. */
  const openSaved = async (file) => {
    const saved = await browser.newContext(phone);
    saved.setDefaultTimeout(LIMIT);
    const on = await saved.newPage();
    const faults = [];
    saved.on("request", (r) => !/^(blob|data|file):/.test(r.url()) && faults.push(r.url()));
    on.on("pageerror", (e) => faults.push(e.message));
    on.on("console", (m) => m.type() === "error" && faults.push(m.text()));
    await on.goto(pathToFileURL(file).href);
    return { on, done: async () => (assert.deepEqual(faults, []), saved.close()) };
  };

  step("opening the explorable file");
  const explore = await openSaved(explorable);
  await explore.on.waitForSelector("#view", { state: "visible" });
  await shot("explorable-open", explore.on);
  await fits("explorable open", explore.on);
  // Photos this small are zoomed to first; the next tap opens one.
  await tap("#view", explore.on);
  await shot("explorable-zoomed", explore.on);
  await tap("#view", explore.on);
  await explore.on.waitForSelector("#card[open]");
  await shot("explorable-photo", explore.on);
  await fits("explorable photo", explore.on);
  await tap("#closeBtn", explore.on);
  await explore.done();

  step("opening the gift file");
  const present = await openSaved(gift);
  await shot("gift-wrapped", present.on);
  await fits("gift wrapped", present.on);
  await tap("#unwrapBtn", present.on);
  await present.on.waitForSelector("#greeting", { state: "visible" });
  await shot("gift-greeting", present.on);
  await fits("gift greeting", present.on);
  await tap("#goBtn", present.on);
  if (await present.on.locator("#momentSkip").isVisible()) await tap("#momentSkip", present.on);
  await present.on.waitForSelector("#flight", { state: "visible" });
  await present.on.waitForTimeout(500);
  if (await present.on.locator("#skipBtn").isVisible()) await tap("#skipBtn", present.on);
  await present.on.waitForSelector("#gift", { state: "hidden" }); // it fades out over the picture
  await shot("gift-picture", present.on);
  await fits("gift picture", present.on);
  await present.done();
}));
