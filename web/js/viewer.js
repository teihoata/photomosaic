/**
 * Pure zoom, pan and hit-testing maths for the preview. No DOM.
 *
 * A view is { scale, x, y }: the window on the page that is visible, with x and
 * y its top-left corner as fractions of the page (0..1) and 1/scale its size.
 * `u` and `v` are positions inside the preview box, also 0..1.
 */

export const FIT = Object.freeze({ scale: 1, x: 0, y: 0 });

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

/** Zoom far enough that about three tiles fill the box. */
export function maxScale(cols) {
  return clamp(cols / 3, 4, 24);
}

export function clampView({ scale, x, y }, max) {
  const s = clamp(scale, 1, max);
  const edge = 1 - 1 / s;
  return { scale: s, x: clamp(x, 0, edge), y: clamp(y, 0, edge) };
}

/** Zoom by `factor`, keeping the page point under (u, v) where it is. */
export function zoomAt(view, factor, u, v, max) {
  const scale = clamp(view.scale * factor, 1, max);
  const px = view.x + u / view.scale;
  const py = view.y + v / view.scale;
  return clampView({ scale, x: px - u / scale, y: py - v / scale }, max);
}

/** Drag the picture by (du, dv) box widths and heights. */
export function panBy(view, du, dv, max) {
  return clampView({ scale: view.scale, x: view.x - du / view.scale, y: view.y - dv / view.scale }, max);
}

/** Move the view as little as possible so a rectangle (page fractions) shows. */
export function reveal(view, rect, max) {
  const size = 1 / view.scale;
  const x = Math.max(Math.min(view.x, rect.x), rect.x + rect.w - size);
  const y = Math.max(Math.min(view.y, rect.y), rect.y + rect.h - size);
  return clampView({ scale: view.scale, x, y }, max);
}

export const WHOLE = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });

/** The cell under box position (u, v), or -1. `inner` is where the mosaic sits on the page. */
export function hitCell(view, u, v, cols, rows, inner = WHOLE) {
  const mx = (view.x + u / view.scale - inner.x) / inner.w;
  const my = (view.y + v / view.scale - inner.y) / inner.h;
  if (!(mx >= 0 && mx < 1 && my >= 0 && my < 1)) return -1;
  return Math.floor(my * rows) * cols + Math.floor(mx * cols);
}

/** Where a cell sits on the page, as fractions. */
export function cellRect(index, cols, rows, inner = WHOLE) {
  const w = inner.w / cols;
  const h = inner.h / rows;
  return { x: inner.x + (index % cols) * w, y: inner.y + Math.floor(index / cols) * h, w, h };
}

/** The first and last column and row that the view shows any part of. */
export function visibleCells(view, cols, rows, inner = WHOLE) {
  const size = 1 / view.scale;
  const first = (at, origin, length, count) => clamp(Math.floor(((at - origin) / length) * count), 0, count - 1);
  const last = (at, origin, length, count) => clamp(Math.ceil(((at - origin) / length) * count) - 1, 0, count - 1);
  return {
    c0: first(view.x, inner.x, inner.w, cols),
    c1: last(view.x + size, inner.x, inner.w, cols),
    r0: first(view.y, inner.y, inner.h, rows),
    r1: last(view.y + size, inner.y, inner.h, rows),
  };
}
