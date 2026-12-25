/**
 * What the browser tests share. Playwright isn't a dependency of the project:
 *   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright npm test
 * BROWSER=firefox runs them in Firefox instead of Chromium.
 */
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
    browser = await browserType.launch();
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
 * Wait until the save in IndexedDB is of this main photo (and, for a pattern,
 * this craft). The page says "Saved on this device" from the first save on, so
 * it can't say when a later change is in. Only call once that has appeared.
 */
export async function waitForSave(page, want) {
  const deadline = Date.now() + LIMIT;
  const isSaved = ({ photo, craft }) =>
    new Promise((resolve, reject) => {
      const open = indexedDB.open("mosaic");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const get = open.result.transaction("project").objectStore("project").get("current");
        get.onsuccess = () => {
          open.result.close();
          const saved = get.result;
          resolve(saved?.target.name === photo && (!craft || saved.settings.build?.choice.craft === craft));
        };
      };
    });
  while (!(await page.evaluate(isSaved, want))) {
    if (Date.now() > deadline) throw new Error(`${JSON.stringify(want)} was never saved`);
    await page.waitForTimeout(250);
  }
}

/**
 * Load (or reload) the studio and make sure its script ran. Chromium drops
 * requests with ERR_NETWORK_CHANGED when the machine's network changes (another
 * program starting a container, say): the page then never starts, and nothing
 * on it answers. That one failure is tried again; any other is reported.
 */
export async function openStudio(page, url) {
  for (let go = 1; ; go++) {
    let dropped = false;
    const watch = (r) => (dropped ||= /ERR_NETWORK_CHANGED/.test(r.failure()?.errorText));
    page.on("requestfailed", watch);
    if (url) await page.goto(url);
    else await page.reload();
    const started = await page.evaluate(() => document.querySelector("#unsupported").hidden);
    page.off("requestfailed", watch);
    if (started) return dropped;
    if (!dropped || go === 3) throw new Error("the studio's script didn't start");
  }
}
