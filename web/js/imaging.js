/**
 * Browser-side image preparation, colour finishing and canvas helpers.
 */
import { rgb3x3ToLabVector } from "./color.js";
import { cropRect } from "./crop.js";

export const IMAGE_EXTS = new Set([
  "jpg", "jpeg", "png", "webp", "gif", "bmp", "avif",
  "heic", "heif", "tif", "tiff",
]);

export function makeCanvas(width, height) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(width));
  c.height = Math.max(1, Math.round(height));
  return c;
}

export function canvasToBlob(canvas, type = "image/jpeg", quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("The browser could not encode the image."))),
      type,
      quality
    );
  });
}

export function closeIfPossible(obj) {
  if (obj && typeof obj.close === "function") {
    try {
      obj.close();
    } catch {
      /* ignore */
    }
  }
}

export function yieldToBrowser() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Decode an image File/Blob with EXIF auto-rotation when the browser supports it.
 * Returns a drawable source plus a close() method.
 */
export async function decodeImage(blob) {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
      if (bmp.width && bmp.height) {
        return {
          drawable: bmp,
          width: bmp.width,
          height: bmp.height,
          close() {
            closeIfPossible(bmp);
          },
        };
      }
      closeIfPossible(bmp);
    } catch {
      /* try fallback */
    }
    try {
      const bmp = await createImageBitmap(blob);
      if (bmp.width && bmp.height) {
        return {
          drawable: bmp,
          width: bmp.width,
          height: bmp.height,
          close() {
            closeIfPossible(bmp);
          },
        };
      }
      closeIfPossible(bmp);
    } catch {
      /* fall through to <img> */
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    if (img.decode) {
      await img.decode();
    } else {
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error("Could not decode image."));
      });
    }
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) throw new Error("Image has no dimensions.");
    return {
      drawable: img,
      width,
      height,
      close() {
        URL.revokeObjectURL(url);
      },
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

/**
 * Cover-crop into a destination rectangle. Framing is a crop {cx, cy, zoom}
 * (see crop.js), or "start" (top or left), "center" or "end".
 */
export function drawCover(ctx, drawable, sw, sh, dx, dy, dw, dh, framing = "center") {
  const srcAspect = sw / sh;
  const dstAspect = dw / dh;
  if (typeof framing === "object") {
    const r = cropRect(sw, sh, dstAspect, framing);
    ctx.drawImage(drawable, r.x, r.y, r.w, r.h, dx, dy, dw, dh);
    return;
  }
  let cw = sw;
  let ch = sh;
  let cx = 0;
  let cy = 0;
  if (srcAspect > dstAspect) {
    cw = sh * dstAspect;
    cx = (sw - cw) / 2;
    if (framing === "start") cx = 0;
    else if (framing === "end") cx = sw - cw;
  } else {
    ch = sw / dstAspect;
    cy = (sh - ch) / 2;
    if (framing === "start") cy = 0;
    else if (framing === "end") cy = sh - ch;
  }
  ctx.drawImage(drawable, cx, cy, cw, ch, dx, dy, dw, dh);
}

function popcount32(x) {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function hammingDistance64(a, b) {
  return popcount32((a.lo ^ b.lo) >>> 0) + popcount32((a.hi ^ b.hi) >>> 0);
}

function dHashFromCanvas(tileCanvas) {
  const c = makeCanvas(9, 8);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(tileCanvas, 0, 0, 9, 8);
  const data = ctx.getImageData(0, 0, 9, 8).data;
  let lo = 0;
  let hi = 0;
  let bit = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const i = (y * 9 + x) * 4;
      const j = i + 4;
      const left = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      const right = 0.2126 * data[j] + 0.7152 * data[j + 1] + 0.0722 * data[j + 2];
      if (left > right) {
        if (bit < 32) lo = (lo | (1 << bit)) >>> 0;
        else hi = (hi | (1 << (bit - 32))) >>> 0;
      }
      bit++;
    }
  }
  return { lo: lo >>> 0, hi: hi >>> 0 };
}

function labFromCanvas(tileCanvas) {
  const c = makeCanvas(3, 3);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(tileCanvas, 0, 0, 3, 3);
  const d = ctx.getImageData(0, 0, 3, 3).data;
  const raw = new Array(27);
  for (let i = 0; i < 9; i++) {
    raw[i * 3] = d[i * 4];
    raw[i * 3 + 1] = d[i * 4 + 1];
    raw[i * 3 + 2] = d[i * 4 + 2];
  }
  return rgb3x3ToLabVector(raw);
}

/** The small copy of a tile that the preview is drawn from. */
export async function makeThumb(source) {
  const canvas = makeCanvas(48, 48);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "medium";
  ctx.drawImage(source, 0, 0, 48, 48);
  try {
    return await createImageBitmap(canvas);
  } catch {
    return canvas;
  }
}

/**
 * Crop a decoded photo to a square tile (portrait biased 15% from top,
 * landscape centre), encode a compact JPEG blob, and compute dHash, LAB
 * signature and a small preview thumbnail.
 */
export async function prepareTileImage(decoded, tilePx = 200) {
  const w = decoded.width;
  const h = decoded.height;
  const side = Math.min(w, h);
  const sx = h > w ? 0 : Math.round((w - side) / 2);
  const sy = h > w ? Math.round((h - side) * 0.15) : 0;

  const tileCanvas = makeCanvas(tilePx, tilePx);
  const ctx = tileCanvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, tilePx, tilePx);
  ctx.drawImage(decoded.drawable, sx, sy, side, side, 0, 0, tilePx, tilePx);

  const blob = await canvasToBlob(tileCanvas, "image/jpeg", 0.92);
  const dhash = dHashFromCanvas(tileCanvas);
  const lab = labFromCanvas(tileCanvas);

  const thumb = await makeThumb(tileCanvas);

  return { blob, thumb, dhashLo: dhash.lo, dhashHi: dhash.hi, lab };
}

export function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/** Grade target pixels like the CLI: linear(1.12,-12), saturation 1.08. */
function gradeTargetPixel(targetData, j) {
  let r = targetData[j] * 1.12 - 12;
  let g = targetData[j + 1] * 1.12 - 12;
  let b = targetData[j + 2] * 1.12 - 12;
  r = clampByte(r);
  g = clampByte(g);
  b = clampByte(b);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  r = lum + (r - lum) * 1.08;
  g = lum + (g - lum) * 1.08;
  b = lum + (b - lum) * 1.08;
  targetData[j] = Math.round(clampByte(r));
  targetData[j + 1] = Math.round(clampByte(g));
  targetData[j + 2] = Math.round(clampByte(b));
}

/** Grade a full RGBA ImageData array in place. */
export function gradeTargetImageData(targetData) {
  const len = targetData.length;
  for (let j = 0; j < len; j += 4) gradeTargetPixel(targetData, j);
}

/**
 * Finish one cell in place: grade target, apply per-tile mean colour tint to
 * the mosaic pixels, then blend with the CLI's Soft Light + linear formula.
 * Arrays must be RGBA (length = area * 4). Only the mosaic array is kept by
 * the caller; targetData is also updated in place as a side effect.
 */
export function finishCellData(targetData, mosaicData, area, blend, tint) {
  for (let i = 0; i < area; i++) {
    const j = i * 4;
    gradeTargetPixel(targetData, j);
  }

  if (tint > 0) {
    let smR = 0, smG = 0, smB = 0;
    let stR = 0, stG = 0, stB = 0;
    for (let i = 0; i < area; i++) {
      const j = i * 4;
      smR += mosaicData[j];
      smG += mosaicData[j + 1];
      smB += mosaicData[j + 2];
      stR += targetData[j];
      stG += targetData[j + 1];
      stB += targetData[j + 2];
    }
    const f = tint / area;
    const dR = (stR - smR) * f;
    const dG = (stG - smG) * f;
    const dB = (stB - smB) * f;
    for (let i = 0; i < area; i++) {
      const j = i * 4;
      mosaicData[j] = Math.round(clampByte(mosaicData[j] + dR));
      mosaicData[j + 1] = Math.round(clampByte(mosaicData[j + 1] + dG));
      mosaicData[j + 2] = Math.round(clampByte(mosaicData[j + 2] + dB));
    }
  }

  if (blend > 0) {
    const inv = 1 - blend;
    const linearShare = 0.45;
    const softShare = 1 - linearShare;
    for (let i = 0; i < area; i++) {
      const j = i * 4;
      for (let c = 0; c < 3; c++) {
        const m = mosaicData[j + c] / 255;
        const t = targetData[j + c] / 255;
        const softLight =
          t < 0.5
            ? 2 * m * t + m * m * (1 - 2 * t)
            : 2 * m * (1 - t) + Math.sqrt(m) * (2 * t - 1);
        const linear = m * inv + t * blend;
        const combined = (m * inv + softLight * blend) * softShare + linear * linearShare;
        mosaicData[j + c] = Math.round(clampByte(combined * 255));
      }
    }
  }
}

/**
 * Finish a preview-sized frame entirely in memory. `mosaic` is a fresh copy
 * of the clean base mosaic RGBA array (mutated in place); `target` is already
 * graded. Tile cells are tilePx x tilePx in a W x H grid with W = cols*tilePx.
 */
export function finishFullFrame(mosaic, target, W, H, cols, rows, tilePx, blend, tint) {
  if (tint > 0) {
    const f = tint / (tilePx * tilePx);
    for (let r = 0; r < rows; r++) {
      const y0 = r * tilePx;
      for (let c = 0; c < cols; c++) {
        const x0 = c * tilePx;
        let smR = 0, smG = 0, smB = 0;
        let stR = 0, stG = 0, stB = 0;
        for (let y = y0; y < y0 + tilePx; y++) {
          let idx = (y * W + x0) * 4;
          for (let x = 0; x < tilePx; x++) {
            smR += mosaic[idx];
            smG += mosaic[idx + 1];
            smB += mosaic[idx + 2];
            stR += target[idx];
            stG += target[idx + 1];
            stB += target[idx + 2];
            idx += 4;
          }
        }
        const dR = (stR - smR) * f;
        const dG = (stG - smG) * f;
        const dB = (stB - smB) * f;
        for (let y = y0; y < y0 + tilePx; y++) {
          let idx = (y * W + x0) * 4;
          for (let x = 0; x < tilePx; x++) {
            mosaic[idx] = Math.round(clampByte(mosaic[idx] + dR));
            mosaic[idx + 1] = Math.round(clampByte(mosaic[idx + 1] + dG));
            mosaic[idx + 2] = Math.round(clampByte(mosaic[idx + 2] + dB));
            idx += 4;
          }
        }
      }
    }
  }

  if (blend > 0) {
    const inv = 1 - blend;
    const linearShare = 0.45;
    const softShare = 1 - linearShare;
    const len = W * H * 4;
    for (let idx = 0; idx < len; idx += 4) {
      for (let c = 0; c < 3; c++) {
        const m = mosaic[idx + c] / 255;
        const t = target[idx + c] / 255;
        const softLight =
          t < 0.5
            ? 2 * m * t + m * m * (1 - 2 * t)
            : 2 * m * (1 - t) + Math.sqrt(m) * (2 * t - 1);
        const linear = m * inv + t * blend;
        const combined = (m * inv + softLight * blend) * softShare + linear * linearShare;
        mosaic[idx + c] = Math.round(clampByte(combined * 255));
      }
    }
  }
}
