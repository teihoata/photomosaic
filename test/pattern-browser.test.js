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
import { skip, LIMIT, waitForSave, withStudio, openStudio } from "./browser.js";

const SHOTS = process.env.SHOTS || "";

test("a pattern is made, changed, packed and brought back in the browser", { skip, timeout: 480_000 }, (t) => withStudio(t, async (browser, origin, step) => {
    for (const [name, width, height] of [["desktop", 1280, 900], ["phone", 390, 844]]) {
      const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, deviceScaleFactor: name === "phone" ? 2 : 1 });
      context.setDefaultTimeout(LIMIT);
      const page = await context.newPage();
      const errors = [];
      const outside = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("request", (r) => !r.url().startsWith(origin) && !/^(blob|data):/.test(r.url()) && outside.push(r.url()));
      step(`${name}: opening the page`);
      if (await openStudio(page, origin)) errors.length = 0;
      const shot = async (label, options) => SHOTS && page.screenshot({ path: path.join(SHOTS, `build-${name}-${label}.png`), ...options });
      const total = () => page.$$eval("#buildList .part-count:not(.part-get)", (all) => all.reduce((n, e) => n + Number(e.textContent.replace(/\D/g, "")), 0));
      const ready = (pieces) => page.waitForFunction((t) => document.querySelector("#buildStatus").textContent.startsWith(`Pattern ready: ${t}`), pieces);

      step(`${name}: the demo pattern`);
      await page.locator("label[for=make-build]").click();
      await shot("start");
      await page.click("#demoBtn");
      await ready("3,072 studs");
      assert.equal(await total(), 3072);
      assert.match(await page.textContent("#buildTotal"), /^38\.4 × 51\.2 cm · 3,072 studs · 12 plates$/);
      await shot("studs", { fullPage: true });

      step(`${name}: merging and locking colours`);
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

      step(`${name}: timing a 96 x 96 build`);
      // 96 x 96, timed from the click to the finished pattern.
      await page.selectOption("#buildBoard", "32");
      await page.fill("#buildDown", "3");
      await page.locator("#buildDown").press("Tab"); // or the count is never taken
      // Timed inside the page, so the test runner's own delays aren't counted. A
      // busy machine can stall any one build, so the best of five must be in time.
      const build = (across, pieces) =>
        page.evaluate(([n, t, limit]) => new Promise((resolve, reject) => {
          const status = document.querySelector("#buildStatus");
          const input = document.querySelector("#buildAcross");
          let started = 0;
          const watch = new MutationObserver(() => {
            if (!status.textContent.startsWith(`Pattern ready: ${t}`)) return;
            watch.disconnect();
            clearTimeout(stuck);
            resolve(performance.now() - started);
          });
          const stuck = setTimeout(() => {
            watch.disconnect();
            reject(new Error(`no "Pattern ready: ${t}" at ${n} across; the page says "${status.textContent}"`));
          }, limit);
          watch.observe(status, { childList: true, characterData: true, subtree: true });
          status.textContent = "";
          input.value = n;
          started = performance.now();
          for (const type of ["input", "change"]) input.dispatchEvent(new Event(type, { bubbles: true }));
        }), [across, pieces, LIMIT]);
      let took = Infinity;
      for (let go = 0; go < 5 && took >= 1500; go++) {
        await build("2", "6,144 studs");
        took = Math.min(took, await build("3", "9,216 studs"));
      }
      took = Math.round(took);
      if (SHOTS) console.log(`${name}: 96 x 96 took ${took} ms`);
      assert.ok(took < 1500, `96 x 96 took ${took} ms`);
      await shot("96");

      step(`${name}: the other crafts`);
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

      step(`${name}: making the instruction pack`);
      // The pack.
      await page.locator("label[for=craft-studs]").click();
      await ready("");
      await page.waitForFunction(() => document.querySelector("#buildStatus").textContent.includes(" studs in "));
      await page.fill("#buildTitle", "Whānau at Ōhope");
      await page.click("#buildMakeBtn");
      await page.waitForSelector("#buildLinks a");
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

      step(`${name}: saving and carrying on`);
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
      await page.waitForFunction(() => /Saved on this device/.test(document.querySelector("#savedText").textContent));
      await page.waitForFunction(() => document.querySelector("#buildStatus").textContent.includes(" beads in "));
      const before = await page.textContent("#buildTotal");
      await waitForSave(page, { photo: "own.png", craft: "beads" }); // the last change is saved a moment later
      if (await openStudio(page)) errors.length = 0;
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
}));

/** Run `work` on a fresh page of the studio, and fail on any error the page reports. */
const onPage = (work) => (t) =>
  withStudio(t, async (browser, origin, step) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(LIMIT);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    step("opening the page");
    if (await openStudio(page, origin)) errors.length = 0;
    await work(page, step);
    assert.deepEqual(errors, []);
  });
const partNames = (page) => page.locator("#buildList .part-name").allTextContents();

test("a replaced main photo is the one saved, even with Shape chosen for the mosaic", { skip, timeout: 240_000 }, onPage(async (page, step) => {
  const add = async (name, left, right) => {
    const png = await page.evaluate(([a, b]) => {
      const c = Object.assign(document.createElement("canvas"), { width: 300, height: 200 });
      const g = c.getContext("2d");
      g.fillStyle = a;
      g.fillRect(0, 0, 150, 200);
      g.fillStyle = b;
      g.fillRect(150, 0, 150, 200);
      return c.toDataURL("image/png").split(",")[1];
    }, [left, right]);
    await page.setInputFiles("#targetInput", { name, mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    await page.waitForFunction((n) => document.querySelector("#targetName").textContent === n && document.querySelector("#buildStatus").textContent.startsWith("Pattern ready") && !document.querySelector("#buildMakeBtn").disabled, name);
  };
  step("first photo");
  await page.locator("label[for=start-shape]").click();
  await page.locator("label[for=make-build]").click();
  await add("a.png", "#b91f2b", "#1f7a55");
  await page.waitForFunction(() => /Saved on this device/.test(document.querySelector("#savedText").textContent));
  await page.waitForTimeout(3000); // well past the save delay
  step("second photo");
  await add("b.png", "#2467b8", "#f2b81f");
  await page.waitForFunction(() => [...document.querySelectorAll("#buildList .part-name")].some((e) => e.textContent.startsWith("Cobalt")));
  const before = await partNames(page);
  await waitForSave(page, { photo: "b.png" });
  step("carrying on");
  await openStudio(page);
  await page.click("#resumeBtn");
  await page.waitForFunction(() => document.querySelector("#buildStatus").textContent.startsWith("Pattern ready"));
  assert.equal(await page.textContent("#targetName"), "b.png");
  assert.deepEqual(await partNames(page), before);
}));

test("Make waits for the newest choices, so the pack always matches the screen", { skip, timeout: 240_000 }, onPage(async (page, step) => {
  await page.locator("label[for=make-build]").click();
  await page.click("#demoBtn");
  await page.locator("label[for=craft-dots]").click();
  await page.fill("#buildAcross", "10");
  await page.fill("#buildDown", "10");
  await page.locator("#buildDown").press("Tab");
  await page.waitForFunction(() => document.querySelector("#buildStatus").textContent.startsWith("Pattern ready: 160,000 dots"), null);
  step("choosing colours then Make");
  // The wait before Make: past the slider's short delay, then inside it.
  for (const wait of [90, 0]) {
    await page.evaluate(async (ms) => {
      const slider = document.querySelector("#buildColours");
      const set = (n) => {
        slider.value = n;
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      };
      set(40);
      await new Promise((r) => setTimeout(r, 90));
      set(8);
      if (ms) await new Promise((r) => setTimeout(r, ms));
      document.querySelector("#buildMakeBtn").click();
    }, wait);
    await page.waitForFunction(() => document.querySelectorAll("#buildList li").length <= 8, null);
    await page.click("#buildMakeBtn");
    await page.waitForSelector("#buildLinks a");
    const csv = await page.evaluate(async () => (await fetch(document.querySelectorAll("#buildLinks a")[1].href)).text());
    const listed = csv.trimEnd().split("\r\n").slice(1, -1).map((l) => l.split(",")[1]);
    assert.deepEqual(listed, await partNames(page), `after waiting ${wait} ms`);
    assert.ok(listed.length <= 8);
  }
}));

test("after a reload the controls show what the page is really set to", { skip, timeout: 240_000 }, onPage(async (page, step) => {
  const shown = () => page.$$eval("input:not([type=file]), select, textarea", (all) => all.map((e) => [e.id, e.type === "radio" || e.type === "checkbox" ? e.checked : e.value]));
  const fresh = await shown();
  await page.locator("label[for=start-shape]").click();
  await page.locator("label[for=kind-wall]").click();
  await page.fill("#shapeText", "77");
  assert.notDeepEqual(await shown(), fresh);
  // Firefox restores form controls on a reload unless told not to.
  await openStudio(page);
  assert.deepEqual(await shown(), fresh);
}));
