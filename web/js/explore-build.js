/**
 * The drawing and reading shared by the files made on this device: the
 * explorable mosaic and the gift. Nothing is uploaded.
 */
import {
  canvasToBlob, closeIfPossible, decodeImage, drawCover, finishCellData, makeCanvas, prepareTileImage, yieldToBrowser,
} from "./imaging.js";
import { drawCaption, whenFontReady } from "./layout.js";
import { paintShape } from "./shape-paint.js";
import { bundleModules } from "./explore-pack.js";

const STILL_LONG_SIDE = 2400;
const TARGET_PX_PER_UNIT = 8;

const release = (canvas) => {
  canvas.width = 0;
  canvas.height = 0;
};

export const dataUri = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Couldn't read a photo."));
    reader.readAsDataURL(blob);
  });

let fontData = null;

/** The typeface the saved files carry, as a data URI; "" if it can't be had, and they use a fallback. */
export function loadFontData() {
  fontData ??= fetch(new URL("../fonts/newsreader.woff2", import.meta.url), { signal: AbortSignal.timeout?.(15000) })
    .then(async (res) => {
      if (!res.ok) throw new Error(`Font: HTTP ${res.status}`);
      return dataUri(new Blob([await res.arrayBuffer()], { type: "font/woff2" }));
    })
    .catch((err) => {
      console.warn("Couldn't load the typeface:", err?.message || err);
      fontData = null; // try again next time
      return "";
    });
  return fontData;
}

export const formatMb = (bytes) => (bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

/** A square JPEG of a stored tile, never enlarged. */
export async function shrink(blob, side, q) {
  const bitmap = await createImageBitmap(blob);
  const n = Math.min(side, bitmap.width);
  const canvas = makeCanvas(n, n);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, n, n);
  closeIfPossible(bitmap);
  const out = await canvasToBlob(canvas, "image/jpeg", q);
  release(canvas);
  return out;
}

/** A larger copy from the original file, cropped the way the tile was. */
export async function largeCopy(tile, side, q) {
  const decoded = await decodeImage(await tile.source());
  try {
    const n = Math.min(side, decoded.width, decoded.height);
    const { blob, thumb } = await prepareTileImage(decoded, n);
    closeIfPossible(thumb);
    return await shrink(blob, n, q);
  } finally {
    decoded.close();
  }
}

/** The finished page as one picture, and the main photo small for the viewer to blend with. */
export async function renderPictures(scene, step) {
  const { page, caption, tiling, assigned, tiles, target, crop, blend, tint, shape } = scene;
  const { ucols, urows, count, xs, ys, sizes } = tiling;
  const scale = STILL_LONG_SIDE / Math.max(page.width, page.height);
  const unit = Math.max(4, Math.floor((page.inner.w * scale) / ucols));

  const photo = makeCanvas(ucols * TARGET_PX_PER_UNIT, urows * TARGET_PX_PER_UNIT);
  const pctx = photo.getContext("2d");
  pctx.imageSmoothingQuality = "high";
  drawCover(pctx, target.bitmap, target.width, target.height, 0, 0, photo.width, photo.height, crop);

  const mosaic = makeCanvas(ucols * unit, urows * unit);
  const mctx = mosaic.getContext("2d", { willReadFrequently: true });
  mctx.imageSmoothingQuality = "high";
  const under = makeCanvas(mosaic.width, mosaic.height);
  const uctx = under.getContext("2d", { willReadFrequently: true });
  uctx.imageSmoothingQuality = "high";
  uctx.drawImage(photo, 0, 0, under.width, under.height);
  for (let i = 0; i < count; i++) {
    const [x, y, side] = [xs[i] * unit, ys[i] * unit, sizes[i] * unit];
    const bitmap = await createImageBitmap(tiles[assigned[i]].blob);
    mctx.drawImage(bitmap, x, y, side, side);
    closeIfPossible(bitmap);
    const cell = mctx.getImageData(x, y, side, side);
    finishCellData(uctx.getImageData(x, y, side, side).data, cell.data, side * side, blend, tint);
      if (shape) paintShape(cell.data, shape, x, y, side, side, mosaic.width, mosaic.height);
    mctx.putImageData(cell, x, y);
    if (i % 100 === 99) await step("Painting the mosaic…", 5 + (i / count) * 30);
  }

  const k = (ucols * unit) / page.inner.w;
  const sheet = makeCanvas(page.width * k, page.height * k);
  const sctx = sheet.getContext("2d");
  sctx.fillStyle = "#ffffff";
  sctx.fillRect(0, 0, sheet.width, sheet.height);
  if (page.caption) await whenFontReady();
  sctx.save();
  sctx.scale(k, k);
  drawCaption(sctx, page.caption, caption);
  sctx.restore();
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(mosaic, page.inner.x * k, page.inner.y * k, page.inner.w * k, page.inner.h * k);

  const still = await dataUri(await canvasToBlob(sheet, "image/jpeg", 0.85));
  const small = await dataUri(await canvasToBlob(photo, "image/jpeg", 0.9));
  for (const c of [photo, mosaic, under, sheet]) release(c);
  return { still, target: small };
}

export async function loadScript(names) {
  const modules = await Promise.all(
    names.map(async (name) => {
      const res = await fetch(new URL(name, import.meta.url));
      if (!res.ok) throw new Error("Couldn't load the viewer. Check your connection and try again.");
      return { name, source: await res.text() };
    })
  );
  return bundleModules(modules);
}
