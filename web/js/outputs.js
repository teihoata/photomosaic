/** Whether the offered downloads still match what would be exported now. No DOM. */

/** Everything that changes the exported files. Zoom, pan and the tile card do not. */
export function exportKey({ size, sizeOk, crop, detail, focus, blend, tint, fair, borderStyle, borderMm, caption, targetVersion, tileVersion, solvedId, shapeKey = "" }) {
  const border = borderStyle === "none" ? [borderStyle] : [borderStyle, borderMm, borderStyle === "caption" ? caption : ""];
  return JSON.stringify([
    size.widthPx, size.heightPx, size.dpi, size.filename, sizeOk,
    crop.cx, crop.cy, crop.zoom, detail, focus, blend, tint, fair,
    ...border, targetVersion, tileVersion, solvedId, shapeKey,
  ]);
}

/** `madeKey` is the key the files (or the offer to remake them) belong to, or null when there are none. */
export function outputsAreStale(madeKey, inputs) {
  return madeKey !== null && madeKey !== exportKey(inputs);
}
