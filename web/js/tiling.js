/**
 * How the mosaic is cut into tiles. Pure maths, no DOM.
 *
 * Every tile sits on one grid of square "units", so tiles of different sizes
 * share the same edges and can't leave a gap or overlap. An even tiling has one
 * unit per tile. A mixed one has two units to the usual tile's side, and tiles
 * of 1 (small), 2 (usual) or 4 (large) units.
 *
 * A tiling is { cols, rows, per, ucols, urows, band, count, xs, ys, sizes, owner }:
 * cols and rows are the usual grid, `per` the units along a usual tile, `owner`
 * the tile covering each unit, and `band` the height in units of the rows that
 * no tile crosses, so a full-size render can go one band at a time.
 */
import { WHOLE, hitCell } from "./viewer.js";

export const FOCUS_MODES = Object.freeze(["even", "balanced", "faces"]);

/** Smallest tile worth splitting to: below this a photo is just a dot. */
const MIN_SMALL_CM = 0.25;
const MIN_SMALL_PX = 12;

/**
 * splitAt / mergeBelow are scores (see detail-map.js); maxSplit is the largest
 * share of the usual tiles that may be split, best first.
 */
const PLANS = {
  balanced: { splitAt: 0.42, maxSplit: 0.16, mergeBelow: 0.14 },
  faces: { splitAt: 0.3, maxSplit: 0.32, mergeBelow: 0.2 },
};

export function tilingFrom(cols, rows, per, cells) {
  const count = cells.length / 3;
  const ucols = cols * per;
  const urows = rows * per;
  const xs = new Int32Array(count);
  const ys = new Int32Array(count);
  const sizes = new Int32Array(count);
  const owner = new Int32Array(ucols * urows).fill(-1);
  let covered = 0;
  for (let i = 0; i < count; i++) {
    const [x, y, s] = [cells[i * 3], cells[i * 3 + 1], cells[i * 3 + 2]];
    if (!(s >= 1 && x >= 0 && y >= 0 && x + s <= ucols && y + s <= urows)) return null;
    xs[i] = x;
    ys[i] = y;
    sizes[i] = s;
    for (let v = y; v < y + s; v++) {
      for (let u = x; u < x + s; u++) {
        if (owner[v * ucols + u] >= 0) return null;
        owner[v * ucols + u] = i;
        covered++;
      }
    }
  }
  if (covered !== owner.length) return null;
  return { cols, rows, per, ucols, urows, band: per === 1 ? 1 : 4, count, xs, ys, sizes, owner };
}

/** One size of tile, in reading order: the grid as it always was. */
export function evenTiling(cols, rows) {
  const cells = new Int32Array(cols * rows * 3);
  for (let i = 0; i < cols * rows; i++) cells.set([i % cols, Math.floor(i / cols), 1], i * 3);
  return tilingFrom(cols, rows, 1, cells);
}

/**
 * Which size changes are worth making at this print size.
 * @param {number} tilePx the usual tile's side in output pixels
 * @param {number|null} tileCm and in centimetres, for prints
 * @param {number} storedPx side of the stored tile photos
 */
export function allowedSizes(tilePx, tileCm, storedPx) {
  const small = tileCm ? tileCm / 2 >= MIN_SMALL_CM : tilePx / 2 >= MIN_SMALL_PX;
  // A large tile must not blow the stored photo up into mush.
  return { small, large: small && tilePx * 2 <= storedPx * 1.3 };
}

/** The best-scoring tiles to split, without lone specks or pinholes. */
function chooseSplits(cols, rows, scores, { splitAt, maxSplit }) {
  const total = cols * rows;
  const order = Array.from({ length: total }, (_, i) => i)
    .filter((i) => scores[i] >= splitAt)
    .sort((a, b) => scores[b] - scores[a] || a - b)
    .slice(0, Math.floor(total * maxSplit));
  const split = new Uint8Array(total);
  for (const i of order) split[i] = 1;
  const beside = (i) => {
    const c = i % cols;
    return (c > 0 && split[i - 1]) + (c < cols - 1 && split[i + 1]) + (i >= cols && split[i - cols]) + (i + cols < total && split[i + cols]);
  };
  const lone = order.filter((i) => beside(i) === 0);
  for (const i of lone) split[i] = 0;
  const holes = [];
  for (let i = 0; i < total; i++) if (!split[i] && beside(i) === 4) holes.push(i);
  for (const i of holes) split[i] = 1;
  return split;
}

/**
 * Small tiles where the score is high, large ones where a whole block is flat.
 * @param {Float32Array} scores one per usual tile, 0..1
 */
export function mixedTiling(cols, rows, scores, mode, allowed = { small: true, large: true }) {
  const plan = PLANS[mode];
  if (!plan || !allowed.small) return evenTiling(cols, rows);
  const split = chooseSplits(cols, rows, scores, plan);
  const cells = [];
  const usual = (c, r) => {
    if (c >= cols || r >= rows) return;
    const [x, y] = [c * 2, r * 2];
    if (split[r * cols + c]) cells.push(x, y, 1, x + 1, y, 1, x, y + 1, 1, x + 1, y + 1, 1);
    else cells.push(x, y, 2);
  };
  for (let r = 0; r < rows; r += 2) {
    for (let c = 0; c < cols; c += 2) {
      const block = [r * cols + c, r * cols + c + 1, (r + 1) * cols + c, (r + 1) * cols + c + 1];
      const whole = c + 1 < cols && r + 1 < rows;
      if (allowed.large && whole && block.every((i) => !split[i] && scores[i] < plan.mergeBelow)) {
        cells.push(c * 2, r * 2, 4);
      } else {
        for (const [dc, dr] of [[0, 0], [1, 0], [0, 1], [1, 1]]) usual(c + dc, r + dr);
      }
    }
  }
  return tilingFrom(cols, rows, 2, cells);
}

/** The least that has to be saved to get the same tiling back. */
export function packTiling({ per, xs, ys, sizes }) {
  if (per === 1) return null;
  return { per, cells: Array.from(sizes, (s, i) => [xs[i], ys[i], s]).flat() };
}

/** Back from packTiling(), or null if it isn't a complete tiling of this grid. */
export function unpackTiling(cols, rows, packed) {
  if (!packed) return evenTiling(cols, rows);
  if (packed.per !== 2 || !Array.isArray(packed.cells) || packed.cells.length % 3) return null;
  if (packed.cells.some((n) => !Number.isInteger(n))) return null;
  for (let i = 0; i < packed.cells.length; i += 3) {
    const [x, y, s] = packed.cells.slice(i, i + 3);
    // Off its own multiple a tile would cross a render band.
    if (![1, 2, 4].includes(s) || x % s || y % s) return null;
  }
  return tilingFrom(cols, rows, 2, packed.cells);
}

/** The tile under box position (u, v), or -1. */
export function hitTile(tiling, view, u, v, inner = WHOLE) {
  const unit = hitCell(view, u, v, tiling.ucols, tiling.urows, inner);
  return unit < 0 ? -1 : tiling.owner[unit];
}

/** Where a tile sits on the page, as fractions. */
export function tileRect({ ucols, urows, xs, ys, sizes }, i, inner = WHOLE) {
  const w = inner.w / ucols;
  const h = inner.h / urows;
  return { x: inner.x + xs[i] * w, y: inner.y + ys[i] * h, w: sizes[i] * w, h: sizes[i] * h };
}

/** The tile covering a unit, kept on the grid. */
export function tileAtUnit({ ucols, urows, owner }, x, y) {
  const c = Math.min(ucols - 1, Math.max(0, Math.floor(x)));
  const r = Math.min(urows - 1, Math.max(0, Math.floor(y)));
  return owner[r * ucols + c];
}

/** The next tile in a direction, for the arrow keys. The same tile at the edge. */
export function stepTile(tiling, i, dx, dy) {
  const { xs, ys, sizes } = tiling;
  const s = sizes[i];
  const mid = (s - 1) >> 1;
  const x = dx > 0 ? xs[i] + s : dx < 0 ? xs[i] - 1 : xs[i] + mid;
  const y = dy > 0 ? ys[i] + s : dy < 0 ? ys[i] - 1 : ys[i] + mid;
  return tileAtUnit(tiling, x, y);
}

/** The usual-grid cell under a tile's middle, for the parts that only need a place. */
export function usualCell({ cols, per, xs, ys, sizes }, i) {
  const mid = (n) => Math.floor((n + sizes[i] / 2) / per);
  return mid(ys[i]) * cols + mid(xs[i]);
}

/** Tiles that show any part of a range of units, each once, in order. */
export function tilesIn({ ucols, owner }, c0, c1, r0, r1) {
  const found = new Set();
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) found.add(owner[r * ucols + c]);
  return [...found].sort((a, b) => a - b);
}

/** How many of each size, biggest first: [[units, count], ...]. */
export function sizeCounts({ sizes }) {
  const counts = new Map();
  for (const s of sizes) counts.set(s, (counts.get(s) ?? 0) + 1);
  return [...counts].sort((a, b) => b[0] - a[0]);
}

/** A tile that shows, as near as can be to the one given. `hidden` marks those that don't. */
export function nearestShown({ count, xs, ys, sizes }, hidden, i) {
  if (!hidden?.[i]) return i;
  const mid = (j, at) => at[j] + sizes[j] / 2;
  let best = i;
  let near = Infinity;
  for (let j = 0; j < count; j++) {
    if (hidden[j]) continue;
    const d = Math.hypot(mid(j, xs) - mid(i, xs), mid(j, ys) - mid(i, ys));
    if (d < near) [best, near] = [j, d];
  }
  return best;
}
