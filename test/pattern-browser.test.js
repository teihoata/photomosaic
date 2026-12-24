/**
 * A pattern made end to end in a real browser, at desktop and phone widths.
 * Needs Playwright, like shape-browser.test.js, and is skipped without it:
 *   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright npm test
 * SHOTS=/some/folder also saves screenshots and the files made.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "../server/src/node.js";

async function findPlaywright() {
  const at = process.env.PLAYWRIGHT_MODULE;
  try {
    const found = await import(at ? pathToFileURL(path.join(at, "index.mjs")).href : "playwright");
    return found.chromium ?? found.default?.chromium;
  } catch {
    return null;
  }
}
const chromium = await findPlaywright();
const SHOTS = process.env.SHOTS || "";

test("a pattern is made, changed, packed and brought back in the browser", { skip: !chromium && "Playwright isn't installed", timeout: 240000 }, async () => {
  const server = createServer({ staticDir: "web" });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    for (const [name, width, height] of [["desktop", 1280, 900], ["phone", 390, 844]]) {
      const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, deviceScaleFactor: name === "phone" ? 2 : 1 });
      const page = await context.newPage();
      const errors = [];
      const outside = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("request", (r) => !r.url().startsWith(origin) && !/^(blob|data):/.test(r.url()) && outside.push(r.url()));
      await page.goto(origin);
      const shot = async (label, options) => SHOTS && page.screenshot({ path: path.join(SHOTS, `build-${name}-${label}.png`), ...options });
      const total = () => page.$$eval("#buildList .part-count:not(.part-get)", (all) => all.reduce((n, e) => n + Number(e.textContent.replace(/\D/g, "")), 0));
      const ready = (pieces) => page.waitForFunction((t) => document.querySelector("#buildStatus").textContent.startsWith(`Pattern ready: ${t}`), pieces);

      await page.locator("label[for=make-build]").click();
      await shot("start");
      await page.click("#demoBtn");
      await ready("3,072 studs");
      assert.equal(await total(), 3072);
      assert.match(await page.textContent("#buildTotal"), /^38\.4 × 51\.2 cm · 3,072 studs · 12 plates$/);
      await shot("studs", { fullPage: true });

      // Merge a colour: it goes, and the counts still add up.
      const first = await page.textContent("#buildList li:nth-child(3) .part-name");
      const colours = await page.locator("#buildList li").count();
      await page.click("#buildList li:nth-child(3) button.part");
      await shot("picked", { fullPage: true });
      await page.click("#partMergeBtn");
      assert.equal(await page.locator("#buildList li").count(), colours - 1);
      assert.equal(await total(), 3072);
      assert.ok(!(await page.locator("#buildList .part-name").allTextContents()).includes(first));
      // Lock the smallest, then ask for the fewest colours: it stays.
      const last = await page.textContent("#buildList li:last-child .part-name");
      await page.click("#buildList li:last-child button.part");
      await page.check("#partLock");
      await page.fill("#buildColours", "8");
      await page.waitForFunction(() => document.querySelectorAll("#buildList li").length <= 8);
      assert.ok((await page.locator("#buildList .part-name").allTextContents()).some((t) => t.startsWith(last)), `${last} is still there`);
      await page.fill("#buildColours", "24");

      // 96 x 96, timed from the click to the finished pattern.
      await page.selectOption("#buildBoard", "32");
      await page.fill("#buildDown", "3");
      await page.locator("#buildAcross").fill("3");
      await page.evaluate(() => (document.querySelector("#buildStatus").textContent = ""));
      const started = Date.now();
      await page.locator("#buildAcross").press("Tab");
      await ready("9,216 studs");
      const took = Date.now() - started;
      if (SHOTS) console.log(`${name}: 96 x 96 took ${took} ms`);
      assert.ok(took < 1500, `96 x 96 took ${took} ms`);
      await shot("96");

      for (const [craft, pieces] of [["beads", "beads"], ["dots", "dots"], ["stitch", "stitches"]]) {
        await page.locator(`label[for=craft-${craft}]`).click();
        await page.waitForFunction((p) => document.querySelector("#buildStatus").textContent.includes(` ${p} in `), pieces);
        await page.locator("#buildFrame").scrollIntoViewIfNeeded();
        await shot(craft);
        await page.click("#buildZoomInBtn");
        await page.click("#buildZoomInBtn");
        await page.click("#buildZoomInBtn");
        await page.waitForTimeout(150);
        if (SHOTS) await page.locator("#buildFrame").screenshot({ path: path.join(SHOTS, `build-${name}-${craft}-close.png`) });
        await page.click("#buildFitBtn");
      }

      // The pack.
      await page.locator("label[for=craft-studs]").click();
      await ready("");
      await page.waitForFunction(() => document.querySelector("#buildStatus").textContent.includes(" studs in "));
      await page.fill("#buildTitle", "Whānau at Ōhope");
      await page.click("#buildMakeBtn");
      await page.waitForSelector("#buildLinks a", { timeout: 60000 });
      const files = [];
      for (const link of await page.locator("#buildLinks a").all()) {
        const [file] = await Promise.all([page.waitForEvent("download"), link.click()]);
        files.push([file.suggestedFilename(), fs.readFileSync(await file.path())]);
        if (SHOTS) await file.saveAs(path.join(SHOTS, `${name}-${file.suggestedFilename()}`));
      }
      assert.deepEqual(files.map(([n]) => n), ["whanau-at-ohope_stud-pattern.pdf", "whanau-at-ohope_stud-pattern_parts.csv", "whanau-at-ohope_stud-pattern.jpg"]);
      assert.equal(files[0][1].subarray(0, 5).toString(), "%PDF-");
      await shot("pack", { fullPage: true });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "nothing runs off the side");

      // Their own photo is saved with its pattern, and carries on after a reload.
      const png = await page.evaluate(() => {
        const c = Object.assign(document.createElement("canvas"), { width: 300, height: 200 });
        const g = c.getContext("2d");
        g.fillStyle = "#b91f2b";
        g.fillRect(0, 0, 300, 200);
        g.fillStyle = "#1f7a55";
        g.fillRect(150, 0, 150, 200);
        return c.toDataURL("image/png").split(",")[1];
      });
      await page.setInputFiles("#targetInput", { name: "own.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
      await page.locator("label[for=craft-beads]").click();
      await page.waitForFunction(() => /Saved on this device/.test(document.querySelector("#savedText").textContent), null, { timeout: 20000 });
      const before = await page.textContent("#buildTotal");
      await page.waitForTimeout(2500); // the last change is saved a moment later
      await page.reload();
      await page.waitForSelector("#resumeBar:not([hidden])");
      assert.match(await page.textContent("#resumeText"), /your pattern/);
      await page.click("#resumeBtn");
      await page.waitForFunction(() => document.querySelector("#buildStatus").textContent.startsWith("Pattern ready"));
      assert.equal(await page.textContent("#buildTotal"), before);
      assert.equal(await page.isChecked("#craft-beads"), true);

      // Back to the mosaic: its own parts return.
      await page.locator("label[for=make-mosaic]").click();
      assert.equal(await page.isVisible("#step2"), true);
      assert.equal(await page.isVisible("#buildPanel"), false);
      assert.deepEqual(errors, []);
      assert.deepEqual(outside, []);
      await context.close();
    }
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
