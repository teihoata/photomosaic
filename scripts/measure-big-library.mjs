#!/usr/bin/env node
/**
 * Puts a big library through the studio in Chromium and writes down what it
 * costs. Make the library with make-test-library.mjs, then, for one run:
 *
 *   PLAYWRIGHT_MODULE=… node scripts/measure-big-library.mjs --library /tmp/library \
 *     --count 800 --as files|zip [--phone] [--web web] [--result out.json]
 *
 * --same stops the page's clock and adds the photo key, bleed and crop marks, so
 * that the fingerprints of every file (result.files, pdfs, explorable, gift) can
 * be compared between two versions.
 *
 * --steps cancel times Cancel part way through an import, in its own run.
 *
 * --phone is 390 × 844 with touch, a 4× slower main thread (workers aren't
 * slowed) and an iPhone's canvas limit: a stand-in, not a phone.
 * --web points at another copy of the studio, to compare two versions.
 *
 * "Tab" memory is the resident size of the page's renderer process, read from
 * /proc (Linux only) ten times a second; a run whose tab passes 4 GB is stopped.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { createServer } from "../server/src/node.js";
import { browserType } from "../test/browser.js";
import { PHONE_CANVAS_PIXELS } from "../web/js/print-size.js";

const { values: args } = parseArgs({
  options: {
    library: { type: "string" }, count: { type: "string", default: "300" }, as: { type: "string", default: "files" },
    phone: { type: "boolean", default: false }, same: { type: "boolean", default: false }, web: { type: "string", default: "web" }, result: { type: "string" },
    steps: { type: "string", default: "import,match,export,pdf,explorable,gift,carry" },
  },
});
const TAB_LIMIT = 4 * 1024 ** 3;
const HOUR = 3_600_000;
const count = Number(args.count);
const steps = new Set(args.steps.split(","));
const available = () => Number(fs.readFileSync("/proc/meminfo", "utf8").match(/MemAvailable:\s+(\d+)/)[1]) * 1024;
if (count >= 300 && available() < 8 * 1024 ** 3) throw new Error(`Only ${(available() / 1024 ** 3).toFixed(1)} GB of memory is available; not starting.`);

const manifest = JSON.parse(fs.readFileSync(path.join(args.library, "manifest.json"), "utf8"));
const picked = manifest.slice(0, count);
const photoPaths = args.as === "zip" ? [path.resolve(args.library, `library-${count}.zip`)] : picked.map((f) => path.resolve(args.library, "files", f.name));
const portrait = path.resolve(args.library, "files", manifest[0].name);

const result = { count, as: args.as, phone: args.phone, web: path.resolve(args.web), loadAtStart: os.loadavg()[0], steps: {} };
const save = () => args.result && fs.writeFileSync(args.result, JSON.stringify(result, null, 2));

/** Counted in the page: the longest the page didn't answer, and full photos held decoded. */
function watchPage() {
  const seen = (window.__watch = { gap: 0, last: performance.now(), held: 0, heldPeak: 0, open: 0, openPeak: 0 });
  setInterval(() => {
    const now = performance.now();
    seen.gap = Math.max(seen.gap, now - seen.last);
    seen.last = now;
  }, 20);
  const decode = window.createImageBitmap.bind(window);
  window.createImageBitmap = async (...given) => {
    const bitmap = await decode(...given);
    const bytes = bitmap.width * bitmap.height * 4;
    if (bytes < 4_000_000) return bitmap;
    seen.held += bytes;
    seen.open++;
    seen.heldPeak = Math.max(seen.heldPeak, seen.held);
    seen.openPeak = Math.max(seen.openPeak, seen.open);
    const close = bitmap.close.bind(bitmap);
    let shut = false;
    bitmap.close = () => {
      if (!shut) {
        seen.held -= bytes;
        seen.open--;
        shut = true;
      }
      close();
    };
    return bitmap;
  };
}

const server = createServer({ staticDir: path.resolve(args.web) });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await browserType.launch();
const session = await browser.newBrowserCDPSession();
const context = await browser.newContext(args.phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } });
context.setDefaultTimeout(HOUR);
await context.addInitScript(watchPage);
if (args.same) {
  // PDFs carry the date and a random ID.
  await context.clock.setFixedTime(new Date("2026-01-01T00:00:00Z"));
  await context.addInitScript(() => (Math.random = () => 0.5));
}
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("dialog", (d) => d.accept());

let pids = [];
let tabPeak = 0;
let allPeak = 0;
const resident = (pid) => {
  try {
    return Number(fs.readFileSync(`/proc/${pid}/status`, "utf8").match(/VmRSS:\s+(\d+)/)?.[1] ?? 0) * 1024;
  } catch {
    return 0;
  }
};
const findProcesses = async () => (pids = (await session.send("SystemInfo.getProcessInfo")).processInfo);
const sampler = setInterval(() => {
  const tab = Math.max(0, ...pids.filter((p) => p.type === "renderer").map((p) => resident(p.id)));
  tabPeak = Math.max(tabPeak, tab);
  allPeak = Math.max(allPeak, pids.reduce((n, p) => n + resident(p.id), 0));
  if (tab > TAB_LIMIT) {
    result.stopped = `The tab passed 4 GB (${(tab / 1024 ** 3).toFixed(1)} GB)`;
    clearInterval(sampler);
    save();
    console.error(result.stopped);
    browser.close();
  }
}, 100);

const mb = (bytes) => Math.round(bytes / 1024 ** 2);
let running = "";

/** Time one step, and note what it cost. */
async function measure(name, work) {
  running = name;
  await findProcesses();
  tabPeak = allPeak = 0;
  await page.evaluate(() => Object.assign(window.__watch, { gap: 0, last: performance.now(), heldPeak: window.__watch.held, openPeak: window.__watch.open }));
  const from = Date.now();
  const extra = (await work()) ?? {};
  const seconds = (Date.now() - from) / 1000;
  const seen = await page.evaluate(() => ({ ...window.__watch }));
  result.steps[name] = {
    seconds: Math.round(seconds * 10) / 10,
    longestStallMs: Math.round(seen.gap),
    tabPeakMb: mb(tabPeak),
    browserPeakMb: mb(allPeak),
    photosDecodedAtOnce: seen.openPeak,
    decodedPeakMb: mb(seen.heldPeak),
    ...extra,
  };
  console.log(name, JSON.stringify(result.steps[name]));
  save();
}

const open = async () => {
  await page.goto(origin);
  await findProcesses();
  if (args.phone) {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.evaluate((max) => (window.MOSAIC_CONFIG = { ...window.MOSAIC_CONFIG, maxCanvasPixels: max }), PHONE_CANVAS_PIXELS);
  }
};
const ready = async () => void (await page.waitForFunction(() => !document.querySelector("#exportBtn").disabled, null, { polling: 100 }));
const imported = () => page.waitForFunction(() => document.querySelector("#prepWrap").hidden && !document.querySelector("#libraryStats").hidden, null, { polling: 100 });
/** Short hashes of the files on offer, to tell whether two versions make the same ones. */
const hashes = (selector) => page.evaluate(async (selector) => {
  const out = {};
  for (const a of document.querySelectorAll(selector)) {
    const bytes = await (await fetch(a.href)).arrayBuffer();
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    out[a.download] = `${[...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("")} ${bytes.byteLength}`;
  }
  return out;
}, selector);

try {
  await open();
  await page.setInputFiles("#targetInput", portrait);
  await page.waitForSelector("#targetThumb:not([hidden])");

  if (steps.has("import")) {
    await measure("import", async () => {
      await page.setInputFiles("#sourceInput", photoPaths);
      // What the person is told on the way, sampled once a second.
      const said = [];
      const listen = setInterval(() => page.textContent("#prepStatus").then((t) => said.at(-1) !== t && said.push(t), () => {}), 1000);
      await imported();
      clearInterval(listen);
      return {
        stats: (await page.textContent("#libraryStats")).trim(),
        note: (await page.textContent("#importNote")).trim(),
        said: [said[0], said[Math.floor(said.length / 2)], said.at(-1)],
      };
    });
  }
  if (steps.has("match")) await measure("match", ready);
  if (steps.has("export")) {
    await measure("export", async () => {
      await page.click("#exportBtn");
      await page.waitForSelector("#outputs a.download.primary, #fitDpiBtn:not([hidden]), #exportError:not([hidden])");
      if (await page.isVisible("#fitDpiBtn")) await page.click("#fitDpiBtn");
      await page.waitForSelector("#outputs a.download.primary");
    });
    result.files = await hashes("#outputs a.download");
    save();
  }
  if (steps.has("pdf")) {
    await measure("pdf", async () => {
      if (args.same) {
        await page.check("#keyCheck");
        await page.check("#bleedCheck");
      }
      await page.click("#pdfBtn");
      await page.waitForSelector("#pdfLinks a");
    });
    result.pdfs = await hashes("#pdfLinks a");
  }
  if (steps.has("explorable")) {
    await measure("explorable", async () => {
      await page.click("#exploreBtn");
      await page.waitForSelector("#exploreMakeBtn:not([disabled])");
      await page.selectOption("#exploreQuality", "best");
      await page.click("#exploreMakeBtn");
      await page.waitForSelector("#exploreDone:not([hidden])");
      const meta = await page.textContent("#exploreMeta");
      result.explorable = await hashes("#exploreDownload");
      await page.click("#exploreCloseBtn");
      return { meta };
    });
  }
  if (steps.has("gift")) {
    await measure("gift", async () => {
      await page.click("#giftBtn");
      await page.click("#giftMakeBtn");
      await page.waitForSelector("#giftDone:not([hidden])");
      result.gift = await hashes("#giftDownload");
      await page.click("#giftCloseBtn");
    });
  }
  if (steps.has("carry")) {
    await measure("save", async () => {
      await page.waitForFunction(() => /Saved on this device|wouldn't save|can't save/.test(document.querySelector("#savedText").textContent), null, { polling: 100 });
      return { said: await page.textContent("#savedText") };
    });
    await open();
    await page.waitForSelector("#resumeBar:not([hidden])");
    await measure("carry on", async () => {
      await page.click("#resumeBtn");
      await ready();
      return { stats: (await page.textContent("#libraryStats")).trim() };
    });
  }
  if (steps.has("cancel")) {
    // Run on its own (--steps cancel): a fresh browser, with nothing saved.
    running = "cancel import";
    await open();
    await page.setInputFiles("#sourceInput", photoPaths);
    await page.waitForFunction((n) => Number(document.querySelector("#prepStatus").textContent.match(/photo ([\d,]+) of/)?.[1].replace(/,/g, "")) >= n,
      Math.ceil(count / 10), { polling: 100, timeout: 300_000 });
    await measure("cancel import", async () => {
      await page.click("#cancelPrepBtn", { timeout: 60_000 });
      await page.waitForFunction(() => document.querySelector("#prepWrap").hidden, null, { polling: 20, timeout: 60_000 });
    });
  }
} catch (err) {
  result.failed = `${running}: ${err.message.split("\n")[0]}`;
  console.error(result.failed);
  process.exitCode = 1;
} finally {
  clearInterval(sampler);
  result.errors = errors.slice(0, 10);
  result.loadAtEnd = os.loadavg()[0];
  save();
  await browser.close();
  server.closeAllConnections();
  server.close();
}
