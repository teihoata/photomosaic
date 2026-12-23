/** Output sizes: presets, custom sizes, orientation and the tile grid. */

export const PRESETS = Object.freeze([
  { id: "40x50", label: "40 × 50 cm", group: "Print", w: 40, h: 50, unit: "cm", file: "40x50cm" },
  { id: "a4", label: "A4 (21 × 29.7 cm)", group: "Print", w: 21, h: 29.7, unit: "cm", file: "A4" },
  { id: "a3", label: "A3 (29.7 × 42 cm)", group: "Print", w: 29.7, h: 42, unit: "cm", file: "A3" },
  { id: "16x20in", label: "16 × 20 in (40.6 × 50.8 cm)", group: "Print", w: 16, h: 20, unit: "in", file: "16x20in" },
  { id: "30x30", label: "Square 30 × 30 cm", group: "Print", w: 30, h: 30, unit: "cm", file: "30x30cm" },
  { id: "phone", label: "Phone wallpaper (1290 × 2796 px)", group: "Screen", w: 1290, h: 2796, unit: "px", file: "phone" },
  { id: "desktop", label: "Desktop wallpaper (2560 × 1440 px)", group: "Screen", w: 2560, h: 1440, unit: "px", file: "desktop" },
]);

export const DEFAULT_PRESET = "40x50";
export const DEFAULT_DPI = 300;
/** iOS Safari's documented canvas limit. */
export const PHONE_CANVAS_PIXELS = 16_777_216;
export const LIMITS = Object.freeze({ minDpi: 72, maxDpi: 600, minPx: 300, maxSidePx: 16000, maxPixels: 100e6 });

const CM_PER = { cm: 1, in: 2.54, mm: 0.1 };

function trim(n) {
  return String(Math.round(n * 100) / 100);
}

/** Can the person pick an orientation for this choice? */
export function hasOrientation(presetId) {
  const p = PRESETS.find((x) => x.id === presetId);
  return Boolean(p && p.unit !== "px" && p.w !== p.h);
}

/** Landscape only when the photo clearly is; square-ish photos stay portrait. */
export function detectOrientation(photo) {
  return photo && photo.width > photo.height * 1.05 ? "landscape" : "portrait";
}

/**
 * @param {object} choice
 * @param {string} choice.preset preset id or "custom"
 * @param {"auto"|"portrait"|"landscape"} [choice.orientation]
 * @param {{w:number,h:number,unit:string,dpi:number}} [choice.custom] used as typed
 * @param {{width:number,height:number}|null} [photo] the main photo
 * @throws {RangeError} with a message for the person when a custom size can't be made
 */
export function resolveSize({ preset, orientation = "auto", custom }, photo = null) {
  const found = PRESETS.find((p) => p.id === preset);
  let w, h, unit, file, dpi;
  if (found) {
    ({ w, h, unit, file } = found);
    dpi = unit === "px" ? null : DEFAULT_DPI;
    if (hasOrientation(preset)) {
      const facing = orientation === "auto" ? detectOrientation(photo) : orientation;
      if (facing === "landscape") {
        [w, h] = [h, w];
        file += "_landscape";
      }
    }
  } else {
    w = Number(custom && custom.w);
    h = Number(custom && custom.h);
    unit = custom && custom.unit;
    if (!(w > 0) || !(h > 0)) throw new RangeError("Enter a width and a height.");
    if (unit === "px") {
      dpi = null;
      w = Math.round(w);
      h = Math.round(h);
    } else {
      if (!CM_PER[unit]) throw new RangeError("Choose cm, inches or pixels.");
      dpi = Math.round(Number(custom.dpi));
      if (!(dpi >= LIMITS.minDpi && dpi <= LIMITS.maxDpi)) {
        throw new RangeError(`DPI must be between ${LIMITS.minDpi} and ${LIMITS.maxDpi}.`);
      }
    }
    file = `${trim(w)}x${trim(h)}${unit}`;
  }

  const toPx = (v) => (unit === "px" ? v : cmToPx(v * CM_PER[unit], dpi));
  const widthPx = toPx(w);
  const heightPx = toPx(h);
  if (Math.min(widthPx, heightPx) < LIMITS.minPx) {
    throw new RangeError(`That is too small: each side needs at least ${LIMITS.minPx} pixels.`);
  }
  if (Math.max(widthPx, heightPx) > LIMITS.maxSidePx || widthPx * heightPx > LIMITS.maxPixels) {
    throw new RangeError("That is too large to make in a browser. Lower the DPI: 150 looks fine on big prints.");
  }

  const label = unit === "px" ? `${widthPx} × ${heightPx} px` : `${trim(w)} × ${trim(h)} ${unit}`;
  return {
    widthPx,
    heightPx,
    dpi,
    label,
    detail: dpi ? printDetail(label, dpi, widthPx, heightPx) : label,
    filename: `mosaic_${file}${dpi ? `_${dpi}dpi` : unit === "px" && found ? `_${widthPx}x${heightPx}` : ""}.jpg`,
    widthCm: dpi ? w * CM_PER[unit] : null,
    heightCm: dpi ? h * CM_PER[unit] : null,
  };
}

const cmToPx = (cm, dpi) => Math.round((cm / 2.54) * dpi);
const printDetail = (label, dpi, widthPx, heightPx) => `${label} at ${dpi} DPI · ${widthPx} × ${heightPx} px`;

/** The same print, the same centimetres, at another DPI. */
export function atDpi(size, dpi) {
  const widthPx = cmToPx(size.widthCm, dpi);
  const heightPx = cmToPx(size.heightCm, dpi);
  return {
    ...size,
    dpi,
    widthPx,
    heightPx,
    detail: printDetail(size.label, dpi, widthPx, heightPx),
    filename: size.filename.replace(/_\d+dpi\.jpg$/, `_${dpi}dpi.jpg`),
  };
}

/**
 * The print's own DPI if it has at most `maxPixels`, else the largest step of
 * 10 (never below the minimum) that does. Null for pixel sizes, or if none fits.
 */
export function fitDpi(size, maxPixels) {
  if (!size.dpi) return null;
  if (size.widthPx * size.heightPx <= maxPixels) return size.dpi;
  for (let dpi = Math.floor((size.dpi - 1) / 10) * 10; dpi >= LIMITS.minDpi - 9; dpi -= 10) {
    const next = atDpi(size, Math.max(LIMITS.minDpi, dpi));
    if (next.widthPx * next.heightPx <= maxPixels) return next.dpi;
  }
  return null;
}

/** `detail` is the number of tiles along the shorter side, whatever the shape. */
export function gridFor(size, detail) {
  const { widthPx: w, heightPx: h } = size;
  const cols = w <= h ? detail : Math.round((detail * w) / h);
  const rows = Math.max(1, Math.round((cols * h) / w));
  return { cols, rows, total: cols * rows };
}

/** Pixel edges of `count` cells that exactly fill `length`. */
export function cellEdges(length, count) {
  return Array.from({ length: count + 1 }, (_, i) => Math.round((i * length) / count));
}
