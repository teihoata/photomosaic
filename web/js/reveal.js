/**
 * The reveal clip's camera and file format: pure maths, no DOM.
 *
 * A view is { cx, cy, w }: the centre of what the video shows and how wide it
 * is, in page pixels. Its height follows from the video's shape.
 */

export const FPS = 30;
export const LENGTHS = Object.freeze([6, 7, 8]);
export const SHAPES = Object.freeze({
  portrait: Object.freeze({ width: 1080, height: 1350 }),
  square: Object.freeze({ width: 1080, height: 1080 }),
  story: Object.freeze({ width: 1080, height: 1920 }),
});
/** The side of a stored tile: the closest the clip starts, so nothing is blown up. */
export const STORED_PX = 200;
/** Video pixels kept clear under the mosaic for the site's name. */
export const MARK_STRIP = 60;
const START_HOLD_S = 0.5;
export const END_HOLD_S = 1;

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

export const frameCount = (seconds) => Math.round(seconds * FPS);

/** Near where a portrait's face usually is: centred, a little above the middle. */
export function defaultCell(cols, rows) {
  return Math.floor(rows * 0.42) * cols + Math.floor(cols / 2);
}

/** The whole page, border and caption included, with `reserve` video pixels free below. */
export function endView(page, shape, reserve = 0) {
  const w = Math.max(page.width, (page.height * shape.width) / (shape.height - reserve));
  return { cx: page.width / 2, cy: page.height / 2 + (reserve * w) / shape.width / 2, w };
}

/** A handful of tiles around `cell`, each at its stored size, kept on the mosaic. */
export function startView(page, cols, rows, cell, shape) {
  const { inner } = page;
  const cellW = inner.w / cols;
  const cellH = inner.h / rows;
  const w = Math.min((cellW * shape.width) / STORED_PX, inner.w);
  const h = (w * shape.height) / shape.width;
  const within = (at, origin, length, size) =>
    size >= length ? origin + length / 2 : clamp(at, origin + size / 2, origin + length - size / 2);
  return {
    cx: within(inner.x + ((cell % cols) + 0.5) * cellW, inner.x, inner.w, w),
    cy: within(inner.y + (Math.floor(cell / cols) + 0.5) * cellH, inner.y, inner.h, h),
    w,
  };
}

/**
 * The view at a width on the way out. The centre moves in step with the width,
 * so the pull-back zooms about one fixed point and never swoops.
 */
export function viewAtWidth(w, start, end) {
  const u = end.w === start.w ? 1 : (w - start.w) / (end.w - start.w);
  return { cx: start.cx + (end.cx - start.cx) * u, cy: start.cy + (end.cy - start.cy) * u, w };
}

/** How far along the pull-back frame `i` of `total` is, eased, 0..1. */
export function progressAt(i, total) {
  const lead = START_HOLD_S * FPS;
  const t = clamp((i - lead) / (total - END_HOLD_S * FPS - lead), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Timed by frame number, never the clock. */
export function cameraAt(i, total, start, end) {
  const e = progressAt(i, total);
  if (e >= 1) return { ...end };
  // Equal ratios each step, so the zoom looks like one steady pull.
  return viewAtWidth(start.w * (end.w / start.w) ** e, start, end);
}

/** A view as a rectangle in page pixels. */
export function viewRect({ cx, cy, w }, shape) {
  const h = (w * shape.height) / shape.width;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/** Sharper copies of the tiles, and the on-screen tile size each takes over at. */
export const LEVELS = Object.freeze([
  Object.freeze({ px: STORED_PX, above: 100 }),
  Object.freeze({ px: 96, above: 50 }),
  Object.freeze({ px: 48, above: 28 }),
]);

/** The copy to draw when a tile is `cellPx` wide, or null for the whole-mosaic picture. */
export function levelFor(cellPx) {
  return LEVELS.find((level) => cellPx > level.above) || null;
}

/**
 * Which tiles each copy has to hold: those in the widest view that uses it.
 * Views only grow, so that one holds every earlier one.
 */
export function levelPlan(page, cols, rows, start, end, shape) {
  const { inner } = page;
  const cellW = inner.w / cols;
  const cellH = inner.h / rows;
  return LEVELS.flatMap(({ px, above }) => {
    const widest = Math.min(end.w, (cellW * shape.width) / above);
    if (widest < start.w) return [];
    const r = viewRect(viewAtWidth(widest, start, end), shape);
    const span = (from, to, origin, size, count) => [
      clamp(Math.floor((from - origin) / size), 0, count - 1),
      clamp(Math.ceil((to - origin) / size) - 1, 0, count - 1),
    ];
    const [c0, c1] = span(r.x, r.x + r.w, inner.x, cellW, cols);
    const [r0, r1] = span(r.y, r.y + r.h, inner.y, cellH, rows);
    return [{ px, c0, c1, r0, r1 }];
  });
}

/** H.264 in MP4 plays everywhere it can be shared to, so it is asked for first. */
const TYPES = [
  "video/mp4;codecs=avc1.640028",
  "video/mp4;codecs=avc1.4d0028",
  "video/mp4;codecs=avc1.42E028",
  "video/mp4;codecs=avc1",
  "video/mp4",
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
];

/** @returns {{mimeType:string, ext:"mp4"|"webm"}|null} */
/** A 4K frame needs a higher H.264 level than the usual names allow. */
const BIG_TYPES = ["video/mp4;codecs=avc1.640034", "video/mp4;codecs=avc1.640033", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];

export function chooseClipType(isSupported, big = false) {
  const mimeType = typeof isSupported === "function" && (big ? BIG_TYPES : TYPES).find((type) => isSupported(type));
  return mimeType ? { mimeType, ext: mimeType.startsWith("video/mp4") ? "mp4" : "webm" } : null;
}
