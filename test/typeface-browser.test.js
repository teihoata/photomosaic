/**
 * The typeface on canvases and in saved files, in a real browser. Skipped
 * without Playwright: see shape-browser.test.js. SHOTS=/some/folder also saves
 * the files made.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "../server/src/node.js";

// chromium unless BROWSER says firefox or webkit.
const BROWSER = process.env.BROWSER || "chromium";

async function findPlaywright() {
  const at = process.env.PLAYWRIGHT_MODULE;
  try {
    const found = await import(at ? pathToFileURL(path.join(at, "index.mjs")).href : "playwright");
    return found[BROWSER] ?? found.default?.[BROWSER];
  } catch {
    return null;
  }
}
const engine = await findPlaywright();
const skip = !engine && "Playwright isn't installed";
const SHOTS = process.env.SHOTS || "";
const CAPTION = "Māori whānau: ĀĒĪŌŪ āēīōū";

/** Notes every word painted on a canvas, and whether its typeface was ready then. */
function watchCanvas() {
  window.painted = [];
  const fill = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
    const family = /Newsreader|Spline Sans Mono/.exec(this.font)?.[0] ?? "";
    const ready = [...document.fonts].some((f) => f.family.replaceAll('"', "") === family && f.status === "loaded");
    window.painted.push({ text, font: this.font, ready });
    return fill.call(this, text, ...rest);
  };
}

async function withStudio(run, { route } = {}) {
  const server = createServer({ staticDir: "web" });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
    await context.addInitScript(watchCanvas);
    if (route) await context.route("**/*.woff2", route);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await run({ page, context, browser });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

const ready = (page) => page.waitForFunction(() => !document.querySelector("#exportBtn").disabled, null, { timeout: 90000 });

async function captionedMosaic(page) {
  await page.click("#demoBtn");
  await ready(page);
  await page.selectOption("#borderSelect", "caption");
  await page.fill("#captionInput", CAPTION);
  await ready(page);
}

const painted = (page, text) => page.evaluate((t) => window.painted.filter((p) => p.text.includes(t)), text);

async function allReady(page, text, family = "Newsreader") {
  const found = await painted(page, text);
  assert.ok(found.length, `${text} was painted`);
  for (const p of found) assert.ok(p.ready && p.font.includes(family), `${text}: ${p.font}, ready ${p.ready}`);
  await page.evaluate(() => (window.painted = []));
}

async function download(page, button, name) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.click(button)]);
  const to = path.join(SHOTS || fs.mkdtempSync("/tmp/typeface-"), name);
  await file.saveAs(to);
  return to;
}

/** Open a saved file from disk and list everything it asks for that isn't inside it. */
async function openSaved(browser, file) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(watchCanvas);
  const outside = [];
  context.on("request", (r) => !/^(data|blob|file):/.test(r.url()) && outside.push(r.url()));
  const page = await context.newPage();
  const refused = [];
  page.on("console", (m) => m.type() === "error" && refused.push(m.text()));
  page.on("pageerror", (e) => refused.push(e.message));
  await page.goto(pathToFileURL(file).href);
  await page.waitForFunction(() => [...document.fonts].some((f) => f.status === "loaded"));
  return { page, context, done: () => assert.deepEqual({ outside, refused }, { outside: [], refused: [] }) };
}

test("canvases and saved files use the studio's typeface", { skip, timeout: 240000 }, () =>
  withStudio(async ({ page, browser }) => {
    await captionedMosaic(page);
    await allReady(page, "whānau");

    // Every macron is in the face itself: the fallback behind it makes no difference.
    const missing = await page.evaluate(async () => {
      await document.fonts.load("32px Newsreader");
      const ctx = document.createElement("canvas").getContext("2d");
      const width = (ch, fallback) => ((ctx.font = `100px Newsreader, ${fallback}`), ctx.measureText(ch.repeat(8)).width);
      return [..."ĀĒĪŌŪāēīōū"].filter((ch) => width(ch, "monospace") !== width(ch, "serif"));
    });
    assert.deepEqual(missing, []);

    await page.click("#wallBtn");
    await page.waitForSelector("#wallDialog[open]");
    await allReady(page, "whānau");
    await page.click("#wallCloseBtn");

    await page.click("#exportBtn");
    await page.waitForSelector("#outputs a.download.primary", { timeout: 120000 });
    await allReady(page, "whānau");

    await page.click("#revealBtn");
    await page.selectOption("#revealLength", { index: 0 });
    await page.click("#revealMakeBtn");
    await page.waitForSelector("#revealDone:not([hidden])", { timeout: 90000 });
    await allReady(page, "mosaic.marcusball.nz", "Spline Sans Mono");
    // The dialog shifts as the clip loads into it, so a click aimed at the button can miss.
    await page.dispatchEvent("#revealCloseBtn", "click");
    await page.waitForSelector("#revealDialog:not([open])", { state: "attached" });

    await page.click("#exploreBtn");
    await page.waitForFunction(() => !document.querySelector("#exploreMakeBtn").disabled);
    const estimate = await page.textContent("#exploreSize");
    await page.click("#exploreMakeBtn");
    await page.waitForSelector("#exploreDone:not([hidden])", { timeout: 60000 });
    const explorable = await download(page, "#exploreDownload", "explorable.html");
    await page.click("#exploreCloseBtn");
    const [, about, unit] = /About ([\d.]+) (KB|MB)/.exec(estimate);
    const promised = about * (unit === "MB" ? 1048576 : 1024);
    assert.ok(fs.statSync(explorable).size <= promised, `${fs.statSync(explorable).size} is within the ${estimate}`);

    await page.click("#giftBtn");
    await page.fill("#giftTo", "Whaea Ānahera");
    await page.click("#giftMakeBtn");
    await page.waitForSelector("#giftDone:not([hidden])", { timeout: 60000 });
    const gift = await download(page, "#giftDownload", "gift.html");

    for (const file of [explorable, gift]) {
      const saved = await openSaved(browser, file);
      const families = await saved.page.evaluate(() => [getComputedStyle(document.body).fontFamily, [...document.fonts].map((f) => `${f.family} ${f.status}`).join()]);
      assert.match(families[0], /^"?Newsreader/);
      assert.match(families[1], /Newsreader"? loaded/);
      if (file === explorable) {
        await saved.page.waitForFunction(() => window.painted.some((p) => p.text.includes("whānau")));
        await allReady(saved.page, "whānau");
      }
      saved.done();
      await saved.context.close();
    }
  }));

test("after a reload, Carry on waits for a slow typeface before it paints the caption", { skip, timeout: 180000 }, () => {
  let delay = 0;
  return withStudio(
    async ({ page }) => {
      await captionedMosaic(page);
      await page.waitForFunction(() => /Saved/i.test(document.querySelector("#savedRow")?.textContent ?? ""), null, { timeout: 30000 });
      delay = 2500;
      await page.reload();
      await page.click("#resumeBtn");
      await ready(page);
      await page.waitForFunction(() => window.painted.some((p) => p.text.includes("whānau")), null, { timeout: 30000 });
      await allReady(page, "whānau");
    },
    {
      route: async (route) => {
        await new Promise((r) => setTimeout(r, delay));
        await route.continue();
      },
    }
  );
});

test("with no typeface to be had, every file is still made", { skip, timeout: 180000 }, () =>
  withStudio(
    async ({ page }) => {
      await captionedMosaic(page);
      await page.click("#exportBtn");
      await page.waitForSelector("#outputs a.download.primary", { timeout: 120000 });
      assert.ok((await painted(page, "whānau")).length, "the caption is painted in a fallback");
      await page.click("#exploreBtn");
      await page.click("#exploreMakeBtn");
      await page.waitForSelector("#exploreDone:not([hidden])", { timeout: 60000 });
      assert.ok(!fs.readFileSync(await download(page, "#exploreDownload", "no-font.html"), "utf8").includes("@font-face{"));
    },
    { route: (route) => route.abort() }
  ));
