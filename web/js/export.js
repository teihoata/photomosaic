/** Full-size render and the files offered for download. */
import {
  makeCanvas, canvasToBlob, closeIfPossible, yieldToBrowser, drawCover, finishCellData, finishFullFrame,
} from "./imaging.js";
import { cellEdges } from "./print-size.js";
import { tilesIn } from "./tiling.js";
import { setJpegDpi } from "./jpeg-dpi.js";
import { drawCaption, pageLayout, whenFontReady } from "./layout.js";
import { paintShape } from "./shape-paint.js";

const DECODED_MAX = 320;
const BLEND_LEVELS = [0.35, 0.44, 0.52, 0.6];
const BACKDROP = "#141414";

/** The one failure a lower DPI can fix. */
export class CanvasTooLargeError extends Error {
  constructor() {
    super("This browser couldn't make an image that large.");
    this.name = "CanvasTooLargeError";
  }
}

function smoothContext(canvas, options) {
  const ctx = canvas.getContext("2d", options);
  if (!ctx) throw new CanvasTooLargeError();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return ctx;
}

export function release(canvas) {
  canvas.width = 0;
  canvas.height = 0;
}

/** Browsers over their canvas limit draw nothing and raise no error, so check. */
export function makeFullCanvas(width, height, maxPixels = Infinity, options = undefined) {
  if (width * height > maxPixels) throw new CanvasTooLargeError();
  const canvas = makeCanvas(width, height);
  try {
    const ctx = smoothContext(canvas, options);
    ctx.fillStyle = BACKDROP;
    ctx.fillRect(0, 0, width, height);
    if (ctx.getImageData(width - 1, height - 1, 1, 1).data[3] !== 255) throw new CanvasTooLargeError();
    return { canvas, ctx };
  } catch {
    release(canvas);
    throw new CanvasTooLargeError();
  }
}

/** Decodes tiles at full tile size, keeping recently used ones. */
export function createTileDecoder(tiles) {
  const cache = new Map();
  return {
    async load(indices) {
      const missing = [...new Set(indices)].filter((i) => !cache.has(i));
      const decoded = await Promise.all(missing.map((i) => createImageBitmap(tiles[i].blob)));
      missing.forEach((i, n) => cache.set(i, decoded[n]));
    },
    get(index) {
      const bitmap = cache.get(index);
      cache.delete(index);
      cache.set(index, bitmap);
      return bitmap;
    },
    trim(max = DECODED_MAX) {
      for (const [index, bitmap] of cache) {
        if (cache.size <= max) break;
        cache.delete(index);
        closeIfPossible(bitmap);
      }
    },
  };
}

async function scaledJpeg(source, sx, sy, sw, sh, w, h, quality) {
  const canvas = makeCanvas(w, h);
  smoothContext(canvas).drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const blob = await canvasToBlob(canvas, "image/jpeg", quality);
  const dims = `${canvas.width} × ${canvas.height} px`;
  release(canvas);
  return { blob, dims };
}

async function blendStrip(frame, tint, look, step) {
  const panelW = 500;
  const panelH = Math.round((panelW * frame.H) / frame.W);
  const strip = makeCanvas(panelW * BLEND_LEVELS.length, panelH);
  const ctx = smoothContext(strip);
  for (let i = 0; i < BLEND_LEVELS.length; i++) {
    await step("Building the blend comparison…", 90 + i * 2);
    const out = new Uint8ClampedArray(frame.baseClean.data);
    finishFullFrame(out, frame.gradedTargetData.data, frame.W, frame.H, frame.tiling, frame.unitPx, BLEND_LEVELS[i], tint);
    if (look) paintShape(out, look, 0, 0, frame.W, frame.H, frame.W, frame.H);
    const panel = makeCanvas(frame.W, frame.H);
    panel.getContext("2d").putImageData(new ImageData(out, frame.W, frame.H), 0, 0);
    ctx.drawImage(panel, i * panelW, 0, panelW, panelH);
    release(panel);
  }
  const blob = await canvasToBlob(strip, "image/jpeg", 0.92);
  release(strip);
  return blob;
}

/**
 * Render the mosaic at full size, one band of tiles at a time (a band is a row
 * that no tile crosses), so only a single full-size canvas is ever held.
 *
 * @returns {Promise<{kind:string,blob:Blob,filename:string,label:string}[]>}
 */
export async function renderOutputs({ target, crop, tiles, solved, size, border, caption, blend, tint, frame, shape = null, maxCanvasPixels, signal, onProgress }) {
  const step = async (text, pct) => {
    onProgress(text, pct);
    await yieldToBrowser();
    signal.throwIfAborted();
  };
  const { widthPx: pageW, heightPx: pageH } = size;
  const page = pageLayout(size, border);
  // The mosaic fills the page, or the rectangle inside the border.
  const { x: left, y: top, w: W, h: H } = page.inner;
  const { cols, tiling, assigned } = solved;
  const { ucols, urows, band } = tiling;
  // Every tile's edges come from these two lists, so neighbours always meet exactly.
  const xs = cellEdges(W, ucols);
  const ys = cellEdges(H, urows);
  const decoder = createTileDecoder(tiles);
  let full = null;

  try {
    await step("Getting the canvas ready…", 1);
    full = makeFullCanvas(pageW, pageH, maxCanvasPixels);
    if (page.style !== "none") {
      full.ctx.fillStyle = "#ffffff";
      full.ctx.fillRect(0, 0, pageW, pageH);
    }

    for (let r = 0; r < urows; r += band) {
      const end = Math.min(urows, r + band);
      const y = ys[r];
      const h = ys[end] - y;
      const cells = tilesIn(tiling, 0, ucols - 1, r, end - 1);
      await decoder.load(cells.map((i) => assigned[i]));

      const targetRow = makeCanvas(W, h);
      const tctx = smoothContext(targetRow, { willReadFrequently: true });
      drawCover(tctx, target.bitmap, target.width, target.height, 0, -y, W, H, crop);
      const tileRow = makeCanvas(W, h);
      const mctx = smoothContext(tileRow, { willReadFrequently: true });

      for (const i of cells) {
        const s = tiling.sizes[i];
        const x = xs[tiling.xs[i]];
        const w = xs[tiling.xs[i] + s] - x;
        const dy = ys[tiling.ys[i]] - y;
        const tall = ys[tiling.ys[i] + s] - y - dy;
        mctx.drawImage(decoder.get(assigned[i]), x, dy, w, tall);
        const tData = tctx.getImageData(x, dy, w, tall);
        const mData = mctx.getImageData(x, dy, w, tall);
        finishCellData(tData.data, mData.data, w * tall, blend, tint);
        if (shape) paintShape(mData.data, shape, x, y + dy, w, tall, W, H);
        mctx.putImageData(mData, x, dy);
      }
      full.ctx.drawImage(tileRow, left, top + y);
      release(targetRow);
      release(tileRow);
      decoder.trim();
      await step(`Placing tiles… ${Math.round((end / urows) * 100)}%`, 2 + (end / urows) * 68);
    }

    if (page.caption) await whenFontReady();
    drawCaption(full.ctx, page.caption, caption);

    const results = [];
    await step("Saving the full-size JPEG. This can take a few seconds…", 72);
    let main = await canvasToBlob(full.canvas, "image/jpeg", 0.97);
    if (size.dpi) main = await setJpegDpi(main, size.dpi);
    results.push({ kind: "print", blob: main, filename: size.filename, label: size.dpi ? `Print file · ${size.detail}` : `Wallpaper · ${size.detail}` });

    await step("Saving the preview and close-up…", 84);
    const scale = Math.min(1, 1400 / Math.max(pageW, pageH));
    const preview = await scaledJpeg(full.canvas, 0, 0, pageW, pageH, pageW * scale, pageH * scale, 0.92);
    results.push({ kind: "preview", blob: preview.blob, filename: "preview_web.jpg", label: `Small copy for sharing · ${preview.dims}` });

    const side = Math.min(W, H, Math.round((W / cols) * 8));
    // The middle of a shape may be blank, so look at its edge: the point furthest up and left.
    let near = [left + Math.floor((W - side) / 2), top + Math.floor((H - side) * 0.35)];
    if (shape) {
      const points = shape.polys.flatMap((p) => Array.from({ length: p.length / 2 }, (_, i) => [p[i * 2], p[i * 2 + 1]]));
      const [px, py] = points.reduce((a, b) => (b[0] + b[1] < a[0] + a[1] ? b : a));
      const keep = (v, max) => Math.max(0, Math.min(max, Math.round(v)));
      near = [left + keep(px * W - side * 0.25, W - side), top + keep(py * H - side * 0.25, H - side)];
    }
    const closeup = await scaledJpeg(full.canvas, ...near, side, side, side, side, 0.95);
    results.push({ kind: "closeup", blob: closeup.blob, filename: "closeup_1to1.jpg", label: `Close-up at full size · ${closeup.dims}` });

    // Comparing photo blends means nothing where there is no main photo.
    if (frame && (!shape || blend > 0)) {
      results.push({
        kind: "strip",
        blob: await blendStrip(frame, tint, shape, step),
        filename: "blend_comparison_35_44_52_60.jpg",
        label: "Photo blend compared · 35%, 44%, 52%, 60%",
      });
    }
    signal.throwIfAborted();
    return results;
  } finally {
    if (full) release(full.canvas);
    decoder.trim(0);
  }
}
