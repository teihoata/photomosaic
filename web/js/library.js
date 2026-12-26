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

/**
 * Most pixels of photos held decoded at once while importing: four of a phone's
 * 12 MP photos on a computer, two on a touch device, which has less to spare.
 * A decoded pixel is four bytes, so this is about 200 MB or 100 MB.
 */
export const DECODE_PIXELS = 50_000_000;
export const DECODE_PIXELS_TOUCH = 25_000_000;
/** What a picture is taken to be when its size can't be read from the file. */
const UNKNOWN_PIXELS = 12_200_000;

/** A JPEG's or PNG's size from its header, without decoding it. */
export async function imagePixels(blob) {
  const read = async (at, length) => new DataView(await blob.slice(at, at + length).arrayBuffer());
  try {
    const head = await read(0, 24);
    if (head.getUint32(0) === 0x89504e47) return head.getUint32(16) * head.getUint32(20) || UNKNOWN_PIXELS;
    if (head.getUint16(0) !== 0xffd8) return UNKNOWN_PIXELS;
    // Hop from segment to segment until the one that holds the frame's size.
    for (let at = 2, hops = 0; hops < 100 && at + 9 <= blob.size; hops++) {
      const part = await read(at, 9);
      const marker = part.getUint16(0);
      if (marker >> 8 !== 0xff) break;
      if (marker === 0xffff) {
        at += 1;
        continue;
      }
      // Start of frame: C0 to CF, less the three that are something else.
      if (marker >= 0xffc0 && marker <= 0xffcf && marker !== 0xffc4 && marker !== 0xffc8 && marker !== 0xffcc) {
        return part.getUint16(5) * part.getUint16(7) || UNKNOWN_PIXELS;
      }
      at += 2 + part.getUint16(2);
    }
  } catch {
    /* too short to say */
  }
  return UNKNOWN_PIXELS;
}

/**
 * Let work run while its weights add up to `limit` or less, in the order it
 * asked. Anything heavier than the limit runs on its own.
 */
export function createBudget(limit) {
  let used = 0;
  const waiting = [];
  const admit = () => {
    while (waiting.length && used + waiting[0].weight <= limit) {
      const next = waiting.shift();
      used += next.weight;
      next.go();
    }
  };
  return async (weight, work) => {
    const share = Math.min(limit, Math.max(1, weight));
    await new Promise((go) => {
      waiting.push({ weight: share, go });
      admit();
    });
    try {
      return await work();
    } finally {
      used -= share;
      admit();
    }
  };
}

/** "about 3 min left", from how long the first `done` took. Empty until there is enough to go on. */
export function timeLeft(done, total, elapsedMs) {
  if (done < 20 || elapsedMs < 5000 || done >= total) return "";
  const minutes = ((elapsedMs / done) * (total - done)) / 60_000;
  return minutes < 1 ? "under a minute left" : `about ${Math.round(minutes)} min left`;
}

/** Says which files didn't open, by name, without listing hundreds. */
export function unopenedNote(names) {
  if (!names.length) return "";
  const shown = names.slice(0, 3).join(", ");
  const more = names.length > 3 ? ` and ${(names.length - 3).toLocaleString("en-NZ")} more` : "";
  const [what, why] = names.length === 1
    ? ["1 file couldn't be opened as a photo", "It may be damaged or not really a photo."]
    : [`${names.length.toLocaleString("en-NZ")} files couldn't be opened as photos`, "They may be damaged or not really photos."];
  return `${what}: ${shown}${more}. ${why}`;
}
