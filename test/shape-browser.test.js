/**
 * A "50" mosaic made end to end in a real browser. Needs Playwright, which the
 * project doesn't depend on: without it the test is skipped. To run it:
 *   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright npm test
 * SHOTS=/some/folder also saves screenshots and the files made.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "../server/src/node.js";
import { browserType, skip, LIMIT } from "./browser.js";

const SHOTS = process.env.SHOTS || "";

test("a 50 mosaic is made end to end in the browser", { skip, timeout: 1_200_000 }, async () => {
  const server = createServer({ staticDir: "web" });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await browserType.launch();
  try {
    for (const [name, width, height] of [["desktop", 1280, 900], ["phone", 390, 844]]) {
      const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true });
      context.setDefaultTimeout(LIMIT);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      const shot = async (label, options) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}-${label}.png`), ...options });
      await shot("start");

      await page.locator("label[for=start-shape]").click();
      await page.fill("#shapeText", "50");
      await page.waitForFunction(() => /Your shape/.test(document.querySelector("#previewCaption").textContent));
      await shot("outline", { fullPage: true });
      await page.click("#demoBtn");
      const ready = () => page.waitForFunction(() => !document.querySelector("#exportBtn").disabled);
      await ready();
      assert.match(await page.textContent("#previewMeta"), /photo tiles/);
      await page.locator("#previewCanvas").scrollIntoViewIfNeeded();
      await shot("fifty", { fullPage: true });

      // The preview is white outside the number and busy inside it.
      const share = await page.evaluate(() => {
        const c = document.querySelector("#previewCanvas");
        const { data } = c.getContext("2d").getImageData(0, 0, c.width, c.height);
        let white = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] > 250 && data[i + 1] > 250 && data[i + 2] > 250) white++;
        return white / (data.length / 4);
      });
      assert.ok(share > 0.35 && share < 0.8, `white share ${share}`);

      if (name === "desktop") {
        await page.click("#exportBtn");
        await page.waitForSelector("#outputs a.download.primary");
        const size = await page.evaluate(async () => {
          const img = new Image();
          img.src = document.querySelector("#outputs a.download.primary").href;
          await img.decode();
          return [img.naturalWidth, img.naturalHeight];
        });
        // "50" is wider than tall, so the 40 × 50 cm print turns to landscape.
        assert.deepEqual(size, [5906, 4724]);
        if (SHOTS) {
          for (const [i, label] of [[0, "print"], [1, "preview"], [2, "closeup"]]) {
            const [file] = await Promise.all([page.waitForEvent("download"), page.locator("#outputs a.download").nth(i).click()]);
            await file.saveAs(path.join(SHOTS, `fifty-${label}.jpg`));
          }
        }
        await page.click("#pdfBtn");
        await page.waitForSelector("#pdfLinks a");
        await page.click("#exploreBtn");
        await page.click("#exploreMakeBtn");
        await page.waitForSelector("#exploreDone:not([hidden])");
        if (SHOTS) {
          const [file] = await Promise.all([page.waitForEvent("download"), page.click("#exploreDownload")]);
          await file.saveAs(path.join(SHOTS, "fifty-explore.html"));
        }
        await page.click("#exploreCloseBtn");
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
