/**
 * Adding photos as a big library needs it: every EXIF orientation the right way
 * up, only so much decoded at once, bad files skipped and named, and Cancel.
 * Everything here counts work; nothing is timed. Needs Playwright: see browser.js.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { DECODE_PIXELS, DECODE_PIXELS_TOUCH } from "../web/js/library.js";
import { browserType, skip, LIMIT, withStudio, openStudio, watchErrors } from "./browser.js";

/** Counted in the page: full-size photos decoded, and how much is held decoded at once. */
function countDecodes() {
  const seen = (window.__decoded = { calls: 0, open: 0, openPeak: 0, pixels: 0, pixelsPeak: 0 });
  const decode = window.createImageBitmap.bind(window);
  window.createImageBitmap = async (...given) => {
    const bitmap = await decode(...given);
    const pixels = bitmap.width * bitmap.height;
    if (pixels < 1_000_000) return bitmap;
    seen.calls++;
    seen.open++;
    seen.pixels += pixels;
    seen.openPeak = Math.max(seen.openPeak, seen.open);
    seen.pixelsPeak = Math.max(seen.pixelsPeak, seen.pixels);
    const close = bitmap.close.bind(bitmap);
    bitmap.close = () => {
      if (!bitmap.width) return;
      seen.open--;
      seen.pixels -= pixels;
      close();
    };
    return bitmap;
  };
}

/** A JPEG of blobs on a slope, drawn so that EXIF orientation `turn` puts it upright. */
async function drawJpeg(page, { width = 600, height = 400, turn = 1 } = {}) {
  const base64 = await page.evaluate(async ({ width, height, turn }) => {
    const [w, h] = [width, height];
    // The stored picture is the upright one, moved the opposite way.
    const moves = {
      1: [1, 0, 0, 1, 0, 0], 2: [-1, 0, 0, 1, w, 0], 3: [-1, 0, 0, -1, w, h], 4: [1, 0, 0, -1, 0, h],
      5: [0, 1, 1, 0, 0, 0], 6: [0, -1, 1, 0, 0, w], 7: [0, -1, -1, 0, h, w], 8: [0, 1, -1, 0, h, 0],
    };
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = turn > 4 ? [h, w] : [w, h];
    const ctx = canvas.getContext("2d");
    ctx.setTransform(...moves[turn]);
    const slope = ctx.createLinearGradient(0, 0, w, h);
    slope.addColorStop(0, "#102040");
    slope.addColorStop(1, "#f0d080");
    ctx.fillStyle = slope;
    ctx.fillRect(0, 0, w, h);
    for (const [x, y, r, colour] of [[0.25, 0.3, 0.2, "#e03020"], [0.7, 0.25, 0.12, "#20c060"], [0.6, 0.75, 0.25, "#3040e0"], [0.15, 0.8, 0.1, "#fff"]]) {
      ctx.fillStyle = colour;
      ctx.beginPath();
      ctx.arc(x * w, y * h, r * h, 0, 7);
      ctx.fill();
    }
    const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.9));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  }, { width, height, turn });
  const jpeg = Buffer.from(base64, "base64");
  if (turn === 1) return jpeg;
  // A one-entry EXIF block, straight after the start-of-image marker.
  const tiff = Buffer.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0]);
  const exif = Buffer.concat([Buffer.from("Exif\0\0"), tiff]);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif, jpeg.subarray(2)]);
}

const file = (name, buffer) => ({ name, mimeType: name.endsWith(".txt") ? "text/plain" : "image/jpeg", buffer });
const added = (page) => page.waitForFunction(() => document.querySelector("#prepWrap").hidden && !document.querySelector("#libraryStats").hidden);
const stats = (page) => page.textContent("#libraryStats");

async function studio(browser, origin, options = {}) {
  const context = await browser.newContext(options);
  context.setDefaultTimeout(LIMIT);
  await context.addInitScript(countDecodes);
  const page = await context.newPage();
  const errors = watchErrors(page);
  await openStudio(page, origin);
  return { context, page, errors };
}

test("photos are added the right way up, a few at a time, and Cancel stops", { skip, timeout: 600_000 }, (t) =>
  withStudio(t, async (browser, origin, step) => {
    step("every EXIF orientation");
    let { context, page, errors } = await studio(browser, origin);
    const turned = [];
    for (let turn = 1; turn <= 8; turn++) turned.push(file(`turn-${turn}.jpg`, await drawJpeg(page, { turn })));
    await page.setInputFiles("#sourceInput", turned);
    await added(page);
    // Only the same picture the same way up is a duplicate.
    assert.match(await stats(page), /^1 photo ready.*7 duplicates removed/);

    step("big photos take turns");
    const phone = await drawJpeg(page, { width: 4000, height: 3000 });
    const bigger = await drawJpeg(page, { width: 6000, height: 4000 });
    const big = [...Array.from({ length: 10 }, (_, i) => file(`phone-${i}.jpg`, phone)), file("bigger.jpg", bigger)];
    await page.evaluate(() => Object.assign(window.__decoded, { openPeak: 0, pixelsPeak: 0 }));
    await page.setInputFiles("#sourceInput", big);
    await page.waitForFunction(() => window.__decoded.calls >= 11 && document.querySelector("#prepWrap").hidden);
    let seen = await page.evaluate(() => window.__decoded);
    assert.ok(seen.pixelsPeak <= DECODE_PIXELS, `${seen.pixelsPeak} pixels decoded at once`);
    assert.ok(seen.openPeak <= 4, `${seen.openPeak} photos decoded at once`);
    // Some browsers (WebKit) finish one before starting the next, which is within the limit too.
    if (browserType.name() === "chromium") assert.ok(seen.openPeak >= 2, "photos are no longer decoded side by side");
    assert.equal(seen.open, 0, "every decoded photo is given back");

    step("bad files");
    const good = await drawJpeg(page, { width: 300, height: 900 });
    await page.setInputFiles("#sourceInput", [
      file("good.jpg", good), file("empty.jpg", Buffer.alloc(0)), file("cut-short.jpg", good.subarray(0, 100)),
      file("words.jpg", Buffer.from("not a picture")), file("notes.txt", Buffer.from("not a picture")),
    ]);
    await page.waitForFunction(() => /files skipped/.test(document.querySelector("#libraryStats").textContent));
    assert.match(await stats(page), /4 files skipped/);
    const note = await page.textContent("#importNote");
    assert.match(note, /^3 files couldn't be opened as photos: /);
    for (const name of ["empty.jpg", "cut-short.jpg", "words.jpg"]) assert.ok(note.includes(name), `${name} isn't named: ${note}`);
    // The browser reports each one to the console.
    errors.length = 0;
    await context.close();

    step("cancelling part way");
    ({ context, page, errors } = await studio(browser, origin));
    await page.setInputFiles("#sourceInput", Array.from({ length: 40 }, (_, i) => file(`phone-${i}.jpg`, phone)));
    await page.waitForFunction(() => /photo [1-9]\d* of 40/.test(document.querySelector("#prepStatus").textContent));
    await page.click("#cancelPrepBtn");
    await page.waitForFunction(() => document.querySelector("#prepWrap").hidden);
    seen = await page.evaluate(() => window.__decoded);
    assert.ok(seen.calls < 40, `all ${seen.calls} were still decoded`);
    assert.equal(seen.open, 0, "every decoded photo is given back");
    assert.equal(await page.isVisible("#libraryStats"), false, "nothing was added");
    assert.match(await page.textContent("#previewStatus"), /^Stopped\./);
    assert.deepEqual(errors, []);
    await context.close();

    // Only Chromium's touch emulation reports a coarse pointer.
    if (browserType.name() !== "chromium") return;
    step("fewer at once on a touch screen");
    ({ context, page, errors } = await studio(browser, origin, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }));
    await page.setInputFiles("#sourceInput", big.slice(0, 6));
    await added(page);
    seen = await page.evaluate(() => window.__decoded);
    assert.ok(seen.pixelsPeak <= DECODE_PIXELS_TOUCH, `${seen.pixelsPeak} pixels decoded at once`);
    assert.deepEqual(errors, []);
    await context.close();
  }));
