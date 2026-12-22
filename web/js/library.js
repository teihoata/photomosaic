/** Photo-library helpers with no DOM: file kinds, grouping, dedupe, work pool. */
import { IMAGE_EXTS, hammingDistance64 } from "./imaging.js";

export const DEDUPE_THRESHOLD = 5;
export const DEFAULT_GROUP = "default";

export function basename(path) {
  const p = String(path || "").replace(/\\/g, "/");
  return p.split("/").filter(Boolean).pop() || "photo.jpg";
}

export function extOf(path) {
  const b = basename(path);
  const i = b.lastIndexOf(".");
  return i >= 0 ? b.slice(i + 1).toLowerCase() : "";
}

export function isZipItem(item) {
  return extOf(item.path || item.file.name) === "zip" || /zip/i.test(item.file.type || "");
}

export function isImageItem(item) {
  return IMAGE_EXTS.has(extOf(item.path || item.file.name)) || (item.file.type || "").startsWith("image/");
}

export function isHeic(path) {
  return /^hei[cf]$/.test(extOf(path));
}

/** First folder below a shared root names the group; an item's own group wins. */
export function findGroupNames(items) {
  const dirs = items.map((it) => {
    const parts = String(it.path || "").replace(/\\/g, "/").split("/");
    parts.pop();
    return parts.filter(Boolean);
  });
  const root = dirs.length > 0 && dirs[0].length > 0 ? dirs[0][0] : null;
  const shared = root !== null && dirs.every((d) => d[0] === root);
  return items.map((it, i) => it.group || (shared ? dirs[i][1] : dirs[i][0]) || DEFAULT_GROUP);
}

/** Split prepared tiles into new ones and near-copies of known or earlier tiles. */
export function dedupeTiles(prepared, existing, threshold = DEDUPE_THRESHOLD) {
  const seen = existing.map((t) => ({ lo: t.dhashLo, hi: t.dhashHi }));
  const accepted = [];
  const duplicates = [];
  for (const tile of prepared) {
    const hash = { lo: tile.dhashLo, hi: tile.dhashHi };
    if (seen.some((s) => hammingDistance64(hash, s) <= threshold)) {
      duplicates.push(tile);
    } else {
      seen.push(hash);
      accepted.push(tile);
    }
  }
  return { accepted, duplicates };
}

/**
 * Run `work(item, index)` over items, a few at a time. Results keep the input
 * order; a failed item becomes null and is passed to onError.
 */
export async function runPool(items, concurrency, work, { signal, onDone, onError } = {}) {
  const results = new Array(items.length).fill(null);
  let cursor = 0;
  let done = 0;
  const worker = async () => {
    while (cursor < items.length && !(signal && signal.aborted)) {
      const i = cursor++;
      try {
        results[i] = await work(items[i], i);
      } catch (err) {
        if (signal && signal.aborted) return;
        if (onError) onError(err, items[i]);
      }
      done++;
      if (onDone) onDone(done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}
