/**
 * Print files for a wall piece, one panel at a time.
 *
 * No canvas ever holds a panel: tiles are drawn a band at a time (two usual
 * tiles high) and the rows go to a worker that writes the JPEG. What is kept is
 * one band, a few hundred small tile photos and the finished files.
 */
import { drawCover, finishCellData, yieldToBrowser } from "./imaging.js";
import { paintShape } from "./shape-paint.js";
import { createTileDecoder, makeFullCanvas, release } from "./export.js";
import { cellEdges } from "./print-size.js";
import { tilesIn } from "./tiling.js";
import { artPdf } from "./print-pdf.js";
import { hangingGuidePdf } from "./wall-guide.js";
import { panelPrintSize, wallNames } from "./wall-piece.js";
import { makeZip } from "./zip-write.js";

/** Longest the page goes without a chance to answer a tap. */
const BUSY_MS = 30;
/** Said in the files themselves, which get passed around: never a photo's name. */
export const WALL_TITLE = "Mosaic wall piece";

/** The JPEG writer in its worker. Each call resolves with the bytes finished so far. */
function startWriter() {
  const worker = new Worker(new URL("./jpeg-worker.js", import.meta.url), { type: "module" });
  let waiting = null;
  let broken = null;
  const settle = (how, value) => {
    const w = waiting;
    waiting = null;
    w?.[how](value);
  };
  worker.onmessage = ({ data }) => (data.error ? settle("reject", new Error(data.error)) : settle("resolve", data.chunks));
  worker.onerror = () => {
    broken = new Error("Saving the picture stopped unexpectedly.");
    settle("reject", broken);
  };
  return {
    ask: (message, transfer = []) =>
      new Promise((resolve, reject) => {
        if (broken) return reject(broken);
        waiting = { resolve, reject };
        worker.postMessage(message, transfer);
      }),
    stop: () => worker.terminate(),
  };
}

/** The first and last unit that show any part of [from, from + length). */
function unitSpan(edges, from, length) {
  let first = 0;
  while (edges[first + 1] <= from) first++;
  let last = first;
  while (last + 1 < edges.length - 1 && edges[last + 1] < from + length) last++;
  return [first, last];
}

/** Draw one panel and save it as a JPEG. */
async function renderPanel(panel, { wall, target, crop, tiles, solved, blend, tint, shape, edges, decoder, writer, breathe, onProgress, maxCanvasPixels }) {
  const { tiling, assigned } = solved;
  const { xs, ys } = edges;
  const [c0, c1] = unitSpan(xs, panel.x, panel.widthPx);
  const [r0, r1] = unitSpan(ys, panel.y, panel.heightPx);
  const chunks = [];
  const collect = async (promise) => {
    for (const c of await promise) chunks.push(c);
  };
  await collect(writer.ask({ type: "start", width: panel.widthPx, height: panel.heightPx, dpi: wall.dpi }));
  let saving = null;

  for (let r = r0 - (r0 % tiling.band); r <= r1; r += tiling.band) {
    const end = Math.min(tiling.urows, r + tiling.band);
    const cells = tilesIn(tiling, c0, c1, r, end - 1);
    await decoder.load(cells.map((i) => assigned[i]));
    // Whole tiles, even where the panel's edge cuts them: a tile's colour is set
    // from all of it, so both halves of one cut by a gap come out the same.
    const left = Math.min(...cells.map((i) => xs[tiling.xs[i]]));
    const right = Math.max(...cells.map((i) => xs[tiling.xs[i] + tiling.sizes[i]]));
    const top = ys[r];
    const height = ys[end] - top;
    const band = () => makeFullCanvas(right - left, height, maxCanvasPixels, { willReadFrequently: true });
    const under = band();
    let row = null;
    try {
      row = band();
      const [tctx, mctx] = [under.ctx, row.ctx];
      drawCover(tctx, target.bitmap, target.width, target.height, -left, -top, wall.widthPx, wall.heightPx, crop);
      for (const i of cells) {
        const s = tiling.sizes[i];
        const x = xs[tiling.xs[i]] - left;
        const y = ys[tiling.ys[i]] - top;
        const w = xs[tiling.xs[i] + s] - left - x;
        const h = ys[tiling.ys[i] + s] - top - y;
        mctx.drawImage(decoder.get(assigned[i]), x, y, w, h);
        const picture = mctx.getImageData(x, y, w, h);
        finishCellData(tctx.getImageData(x, y, w, h).data, picture.data, w * h, blend, tint);
        if (shape) paintShape(picture.data, shape, left + x, top + y, w, h, wall.widthPx, wall.heightPx);
        mctx.putImageData(picture, x, y);
        await breathe();
      }
      const from = Math.max(top, panel.y);
      const to = Math.min(top + height, panel.y + panel.heightPx);
      // One band ahead of the writer at most, so rows can't pile up in memory.
      await saving;
      const { data } = mctx.getImageData(panel.x - left, from - top, panel.widthPx, to - from);
      saving = collect(writer.ask({ type: "rows", rows: data }, [data.buffer]));
      saving.catch(() => {}); // reported where it is awaited
      onProgress((to - panel.y) / panel.heightPx);
    } finally {
      release(under.canvas);
      if (row) release(row.canvas);
    }
    decoder.trim();
    await breathe(true);
  }
  await saving;
  await collect(writer.ask({ type: "finish" }));
  return new Blob(chunks, { type: "image/jpeg" });
}

/**
 * @param {object} o
 * @param {object} o.wall from planWall(), at the DPI to print at
 * @param {"pdf"|"jpeg"|"both"} o.format
 * @param {Blob} o.preview the whole wall as one small JPEG, for the guide
 * @returns {Promise<{zip:{blob:Blob,filename:string}, files:{name:string,blob:Blob,panel?:object}[]}>}
 */
export async function renderWall({ wall, target, crop, tiles, solved, blend, tint, shape = null, format, bleed, preview, maxCanvasPixels, signal, onProgress }) {
  let last = performance.now();
  const breathe = async (always = false) => {
    if (always || performance.now() - last > BUSY_MS) {
      await yieldToBrowser();
      last = performance.now();
    }
    signal.throwIfAborted();
  };
  const step = (text, pct) => {
    onProgress(text, pct);
    return breathe(true);
  };
  const withPdf = format !== "jpeg";
  const names = wallNames(wall, { bleed: withPdf && bleed });
  const edges = { xs: cellEdges(wall.widthPx, solved.tiling.ucols), ys: cellEdges(wall.heightPx, solved.tiling.urows) };
  const decoder = createTileDecoder(tiles);
  const writer = startWriter();
  try {
    await step("Drawing the hanging guide…", 1);
    const files = [{ name: names.guide, blob: await hangingGuidePdf({ wall, preview, title: WALL_TITLE, names, bleed: withPdf && bleed }) }];
    const total = wall.panels.length;
    for (const panel of wall.panels) {
      const say = (share) => onProgress(`Panel ${panel.number} of ${total}… ${Math.round(share * 100)}%`, 2 + ((panel.number - 1 + share) / total) * 92);
      say(0);
      const jpeg = await renderPanel(panel, { wall, target, crop, tiles, solved, blend, tint, shape, edges, decoder, writer, breathe, onProgress: say, maxCanvasPixels });
      if (format !== "pdf") files.push({ name: names.jpeg(panel), blob: jpeg, panel });
      if (withPdf) {
        const title = `${WALL_TITLE}, panel ${panel.number} (row ${panel.row + 1}, column ${panel.col + 1})`;
        files.push({ name: names.pdf(panel), blob: await artPdf({ jpeg, size: panelPrintSize(panel), title, bleed, marks: bleed }), panel });
      }
      await breathe(true);
    }
    const zip = await makeZip(files, {
      onFile: (done, count) => step(`Packing the ZIP: ${done} of ${count} files…`, 94 + (done / count) * 6),
    });
    return { zip: { blob: zip, filename: names.zip }, files };
  } finally {
    writer.stop();
    decoder.trim(0);
  }
}
