/**
 * Drawing a shape mosaic's look onto finished tiles. Pure maths, no DOM: the
 * preview, the exports, the explorable file, the gift page and the command line
 * all use this, so they all cut the same edge.
 *
 * A look is { polys, mode, colours, outside, soft }. `polys` are closed outlines
 * ([x0, y0, x1, y1, …]) in fractions of the mosaic, filled by the nonzero rule.
 */

/** Rows sampled per pixel row; across a row the coverage is exact. */
const SUB = 4;
const GHOST = 0.17;
const TINT = 0.72;

/** Edges of the outlines in pixels of a W by H mosaic, kept for the next tile. */
export function pixelEdges(polys, W, H) {
  const edges = [];
  for (const p of polys) {
    for (let i = 0; i < p.length; i += 2) {
      const j = (i + 2) % p.length;
      const [x0, y0, x1, y1] = [p[i] * W, p[i + 1] * H, p[j] * W, p[j + 1] * H];
      if (y0 === y1) continue;
      edges.push(y0 < y1 ? [x0, y0, x1, y1, 1] : [x1, y1, x0, y0, -1]);
    }
  }
  return edges;
}

/**
 * How much of each pixel of a window is inside, 0..255. The window is w by h
 * pixels at (x0, y0) of the mosaic the edges were made for.
 */
export function coverageWindow(edges, x0, y0, w, h) {
  const out = new Uint8Array(w * h);
  // Each row looks only at the edges that reach it, so a long outline costs what it crosses.
  const starting = Array.from({ length: h }, () => []);
  for (const e of edges) {
    if (e[3] > y0 && e[1] < y0 + h) starting[Math.max(0, Math.floor(e[1] - y0))].push(e);
  }
  let near = [];
  const row = new Float32Array(w + 1);
  const xs = [];
  for (let y = 0; y < h; y++) {
    row.fill(0);
    near = near.filter((e) => e[3] > y0 + y);
    for (const e of starting[y]) near.push(e);
    for (let s = 0; s < SUB; s++) {
      const at = y0 + y + (s + 0.5) / SUB;
      xs.length = 0;
      for (const [ax, ay, bx, by, way] of near) {
        if (at >= ay && at < by) xs.push([ax + ((at - ay) * (bx - ax)) / (by - ay), way]);
      }
      xs.sort((a, b) => a[0] - b[0]);
      let wind = 0;
      let from = 0;
      for (const [x, way] of xs) {
        if (!wind) from = x;
        wind += way;
        if (!wind) addSpan(row, from - x0, x - x0, w);
      }
    }
    for (let x = 0; x < w; x++) out[y * w + x] = Math.min(255, Math.round((row[x] / SUB) * 255));
  }
  return out;
}

function addSpan(row, from, to, w) {
  const a = Math.max(0, from);
  const b = Math.min(w, to);
  if (b <= a) return;
  const first = Math.floor(a);
  const last = Math.floor(b);
  if (first === last) {
    row[first] += b - a;
    return;
  }
  row[first] += first + 1 - a;
  for (let x = first + 1; x < last; x++) row[x] += 1;
  if (last < w) row[last] += b - last;
}

export function hexToRgb(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const cache = new WeakMap();
function prepared(look, W, H) {
  let byLook = cache.get(look.polys);
  if (!byLook) cache.set(look.polys, (byLook = new Map()));
  const key = `${W}x${H}`;
  let found = byLook.get(key);
  if (!found) {
    let left = 1;
    let right = 0;
    for (const p of look.polys) {
      for (let i = 0; i < p.length; i += 2) {
        if (p[i] < left) left = p[i];
        if (p[i] > right) right = p[i];
      }
    }
    found = { edges: pixelEdges(look.polys, W, H), left: left * W, span: Math.max(1, (right - left) * W) };
    if (byLook.size > 8) byLook.clear();
    byLook.set(key, found);
  }
  return found;
}

/** The colour at a share of the way across the shape. */
export function gradientAt(colours, t) {
  const stops = colours.map(hexToRgb);
  const at = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(at));
  const f = at - i;
  return i < 0 ? stops[0] : stops[i].map((c, k) => c + (stops[i + 1][k] - c) * f);
}

/**
 * Colour a window of finished mosaic pixels and cut it to the shape, in place.
 * @param {Uint8ClampedArray|Uint8Array} data RGBA, or RGB with channels = 3
 * @param {number} W the whole mosaic's size in the same pixels as the window
 */
export function paintShape(data, look, x0, y0, w, h, W, H, channels = 4) {
  const { edges, left, span } = prepared(look, W, H);
  const mask = coverageWindow(edges, x0, y0, w, h);
  const coloured = look.mode === "tint" || look.mode === "gradient";
  const ghost = look.outside === "ghost";
  const flat = look.outside === "soft" ? hexToRgb(look.soft) : [255, 255, 255];
  let columns = null;
  if (coloured) {
    columns = new Float32Array(w * 3);
    const one = look.mode === "tint" ? hexToRgb(look.colours[0]) : null;
    for (let x = 0; x < w; x++) columns.set(one ?? gradientAt(look.colours, (x0 + x + 0.5 - left) / span), x * 3);
  }
  const inside = [0, 0, 0];
  for (let y = 0, m = 0; y < h; y++) {
    for (let x = 0; x < w; x++, m++) {
      const a = mask[m] / 255;
      const p = m * channels;
      if (coloured && a > 0) {
        const lum = (0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]) / 255;
        for (let c = 0; c < 3; c++) {
          const k = columns[x * 3 + c];
          // Shadows stay dark and highlights light, so each photo still reads.
          const toned = lum < 0.5 ? k * 2 * lum : k + (255 - k) * (2 * lum - 1);
          inside[c] = data[p + c] + (toned - data[p + c]) * TINT;
        }
      } else {
        for (let c = 0; c < 3; c++) inside[c] = data[p + c];
      }
      for (let c = 0; c < 3; c++) {
        const under = ghost ? 255 + (data[p + c] - 255) * GHOST : flat[c];
        data[p + c] = Math.round(under + (inside[c] - under) * a);
      }
    }
  }
}

/** Which tiles don't show at all: wholly outside, with nothing drawn out there. */
export function hiddenTiles(look, { ucols, urows, count, xs, ys, sizes }) {
  const out = new Uint8Array(count);
  if (look.outside === "ghost") return out;
  const unit = 8;
  const mask = coverageWindow(pixelEdges(look.polys, ucols * unit, urows * unit), 0, 0, ucols * unit, urows * unit);
  for (let i = 0; i < count; i++) {
    let any = false;
    for (let y = ys[i] * unit; y < (ys[i] + sizes[i]) * unit && !any; y++) {
      for (let x = xs[i] * unit; x < (xs[i] + sizes[i]) * unit; x++) {
        if (mask[y * ucols * unit + x]) {
          any = true;
          break;
        }
      }
    }
    out[i] = any ? 0 : 1;
  }
  return out;
}

const HEX = /^#[0-9a-f]{6}$/i;
/**
 * Limits that bound the work of rasterising an outline from somewhere else. The
 * busiest the studio draws (14 letters) has about 21,000 numbers, and edges
 * that add up to 64 times the mosaic's height; the cost grows with both.
 */
const MAX_NUMBERS = 30000;
const MAX_CLIMB = 100;

/** A clean copy of a look from somewhere else (an upload), or null if it isn't one. */
export function checkLook(look) {
  const polys = look?.polys;
  if (!Array.isArray(polys) || !polys.length || polys.length > 500) return null;
  let total = 0;
  let climb = 0;
  for (const p of polys) {
    if (!Array.isArray(p) || p.length < 6 || p.length % 2 || (total += p.length) > MAX_NUMBERS) return null;
    if (!p.every((n) => typeof n === "number" && n >= -0.1 && n <= 1.1)) return null;
    for (let i = 1; i < p.length; i += 2) climb += Math.abs(p[(i + 2) % p.length] - p[i]);
    if (climb > MAX_CLIMB) return null;
  }
  const { mode, outside, colours, soft } = look;
  if (!["natural", "tint", "gradient"].includes(mode) || !["white", "soft", "ghost"].includes(outside)) return null;
  if (!Array.isArray(colours) || !colours.length || colours.length > 3 || !colours.every((c) => HEX.test(c))) return null;
  if (!HEX.test(soft)) return null;
  return { polys: polys.map((p) => [...p]), mode, colours: [...colours], outside, soft };
}
