/**
 * What the browser tests share. Playwright isn't a dependency of the project:
 *   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright npm test
 * BROWSER=firefox or webkit runs them in that browser instead of Chromium.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "../server/src/node.js";

async function findBrowser() {
  const at = process.env.PLAYWRIGHT_MODULE;
  try {
    const found = await import(at ? pathToFileURL(path.join(at, "index.mjs")).href : "playwright");
    const engine = process.env.BROWSER || "chromium";
    return found[engine] ?? found.default?.[engine];
  } catch {
    return null;
  }
}
export const browserType = await findBrowser();
export const skip = !browserType && "Playwright isn't installed";

/**
 * How long one step may take before it counts as stuck. Every wait is for the
 * page to reach a state, so this only matters on a very busy machine.
 */
export const LIMIT = 120_000;

/**
 * A browser whose contexts are a normal profile's. Playwright's WebKit makes
 * private-style contexts, which refuse to store Blobs in IndexedDB, so there
 * each context is a persistent one in its own temporary folder, deleted with it.
 */
export async function launchBrowser(launch = {}) {
  if (browserType.name() !== "webkit") return browserType.launch(launch);
  const open = new Set();
  async function newContext(options) {
    const profile = await fs.mkdtemp(path.join(os.tmpdir(), "mosaic-webkit-"));
    const remove = () => fs.rm(profile, { recursive: true, force: true });
    const context = await browserType.launchPersistentContext(profile, { ...launch, ...options }).catch(async (err) => {
      await remove();
      throw err;
    });
    const shut = context.close.bind(context);
    context.close = async () => {
      open.delete(context);
      await shut().finally(remove);
    };
    open.add(context);
    return context;
  }
  return {
    newContext,
    newPage: async (options) => (await newContext(options)).newPage(),
    close: async () => void (await Promise.all([...open].map((context) => context.close()))),
  };
}

/**
 * Run `work(browser, origin, step)` against the studio. `step(name)` says where
 * the test has got to, and a failure or time-out names it. The browser and
 * server are closed however it ends: a timed-out test is not stopped by Node,
 * so closing them is what ends its waits.
 */
export async function withStudio(t, work) {
  const server = createServer({ staticDir: "web" });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  let browser;
  let at = "opening the browser";
  const close = async () => {
    await browser?.close();
    server.closeAllConnections();
    if (server.listening) await new Promise((r) => server.close(r));
  };
  const stuck = () => {
    console.error(`${t.name}: timed out at step "${at}"`);
    close();
  };
  t.signal.addEventListener("abort", stuck);
  try {
    browser = await launchBrowser();
    await work(browser, `http://127.0.0.1:${server.address().port}`, (name) => (at = name));
  } catch (err) {
    err.message = `at step "${at}": ${err.message}`;
    throw err;
  } finally {
    t.signal.removeEventListener("abort", stuck);
    await close();
  }
}

/**
 * Whether the studio offers reveal clips here. Only Playwright's WebKit on Linux
 * may not, having nothing to record video with (Safari itself has), and then the
 * page has to say so. Anywhere else a missing button is a failure.
 */
export async function revealOffered(t, page) {
  if (await page.isVisible("#revealBtn")) return true;
  assert.equal(browserType.name(), "webkit", "no reveal clip button");
  assert.equal(await page.evaluate(() => typeof MediaRecorder), "undefined", "no reveal clip button, though this browser records");
  assert.equal(await page.isVisible("#revealOff"), true);
  t.diagnostic("Reveal clip not tested: this WebKit has no MediaRecorder");
  return false;
}

/**
 * Wait until the save in IndexedDB is of this main photo (and, for a pattern,
 * this craft; for a mosaic, this caption). The page says "Saved on this device" from the first save on, so
 * it can't say when a later change is in. Only call once that has appeared.
 */
export async function waitForSave(page, want) {
  const deadline = Date.now() + LIMIT;
  const isSaved = ({ photo, craft, caption }) =>
    new Promise((resolve, reject) => {
      const open = indexedDB.open("mosaic");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const get = open.result.transaction("project").objectStore("project").get("current");
        get.onsuccess = () => {
          open.result.close();
          const saved = get.result;
          resolve(
            saved?.target.name === photo &&
              (!craft || saved.settings.build?.choice.craft === craft) &&
              (!caption || saved.settings.caption === caption)
          );
        };
      };
    });
  while (!(await page.evaluate(isSaved, want))) {
    if (Date.now() > deadline) throw new Error(`${JSON.stringify(want)} was never saved`);
    await page.waitForTimeout(250);
  }
}

const NETWORK_CHANGED = /ERR_NETWORK_CHANGED/;

/**
 * The page's errors, as they arrive: all but the console's line for a request
 * dropped by a network change (see openStudio), whenever that line turns up.
 */
export function watchErrors(page, forgiven = NETWORK_CHANGED) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !forgiven.test(m.text()) && errors.push(m.text()));
  return errors;
}

/**
 * Load (or reload) the studio and make sure its script ran. Chromium drops
 * requests with ERR_NETWORK_CHANGED when the machine's network changes (another
 * program starting a container, say): the page then never starts, and nothing
 * on it answers. That one failure is tried again; any other is reported.
 * Returns whether any try had a request dropped.
 */
export async function openStudio(page, url, forgiven = NETWORK_CHANGED) {
  let everDropped = false;
  for (let go = 1; ; go++) {
    let dropped = false;
    const watch = (r) => (dropped ||= forgiven.test(r.failure()?.errorText));
    page.on("requestfailed", watch);
    if (url) await page.goto(url);
    else await page.reload();
    // A script that didn't arrive shows #loadFail; a browser that can't run it, #unsupported.
    const started = await page.evaluate(() => [...document.querySelectorAll("#unsupported, #loadFail")].every((el) => el.hidden));
    page.off("requestfailed", watch);
    everDropped ||= dropped;
    if (started) return everDropped;
    if (!dropped || go === 3) throw new Error("the studio's script didn't start");
  }
}
