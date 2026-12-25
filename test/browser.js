/**
 * What the browser tests share. Playwright isn't a dependency of the project:
 *   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright npm test
 * BROWSER=firefox runs them in Firefox instead of Chromium.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";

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
export const LIMIT = 180_000;

/**
 * Wait until the save in IndexedDB is of this main photo (and, for a pattern,
 * this craft). The page says "Saved on this device" from the first save on, so
 * it can't say when a later change is in. Only call once that has appeared.
 */
export const waitForSave = (page, want) =>
  page.waitForFunction(
    ({ photo, craft }) =>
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
      }),
    want,
    { polling: 250 }
  );
