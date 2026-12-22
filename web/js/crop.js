/**
 * Where the main photo sits inside the print frame. Pure maths, no DOM.
 *
 * A crop is { cx, cy, zoom }: the centre of the visible window as fractions of
 * the photo, and how far in it is zoomed past just covering the frame.
 */

export const CENTRED = Object.freeze({ cx: 0.5, cy: 0.5, zoom: 1 });
export const MAX_CROP_ZOOM = 4;

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

/** The largest window of this shape that fits in the photo, shrunk by the zoom. */
function windowSize(sw, sh, aspect, zoom) {
  const wide = sw / sh > aspect;
  return { w: (wide ? sh * aspect : sw) / zoom, h: (wide ? sh : sw / aspect) / zoom };
}

/** Keep the window inside the photo, so no empty edge can ever show. */
export function clampCrop(crop, sw, sh, aspect) {
  const zoom = clamp(crop.zoom || 1, 1, MAX_CROP_ZOOM);
  const { w, h } = windowSize(sw, sh, aspect, zoom);
  const half = { x: w / sw / 2, y: h / sh / 2 };
  return { cx: clamp(crop.cx, half.x, 1 - half.x), cy: clamp(crop.cy, half.y, 1 - half.y), zoom };
}

/** The part of the photo to draw, in its own pixels. */
export function cropRect(sw, sh, aspect, crop) {
  const { cx, cy, zoom } = clampCrop(crop, sw, sh, aspect);
  const { w, h } = windowSize(sw, sh, aspect, zoom);
  return { x: clamp(cx * sw - w / 2, 0, sw - w), y: clamp(cy * sh - h / 2, 0, sh - h), w, h };
}

/** Drag the photo by (du, dv) frame widths and heights. */
export function dragCrop(crop, du, dv, sw, sh, aspect) {
  const now = clampCrop(crop, sw, sh, aspect);
  const { w, h } = windowSize(sw, sh, aspect, now.zoom);
  return clampCrop({ cx: now.cx - (du * w) / sw, cy: now.cy - (dv * h) / sh, zoom: now.zoom }, sw, sh, aspect);
}

/** Zoom the photo by `factor`, keeping what is under (u, v) in the frame where it is. */
export function zoomCrop(crop, factor, u, v, sw, sh, aspect) {
  const before = cropRect(sw, sh, aspect, crop);
  const zoom = clamp(clampCrop(crop, sw, sh, aspect).zoom * factor, 1, MAX_CROP_ZOOM);
  const { w, h } = windowSize(sw, sh, aspect, zoom);
  const px = before.x + u * before.w;
  const py = before.y + v * before.h;
  return clampCrop({ cx: (px - u * w + w / 2) / sw, cy: (py - v * h + h / 2) / sh, zoom }, sw, sh, aspect);
}
