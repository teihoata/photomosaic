/**
 * Draws a pattern so it looks like the real thing: studs with a raised middle,
 * beads with a hole, faceted dots, crossed threads. Plain pixels, no canvas, so
 * the preview, the PDF's cover and the command line all show the same picture.
 */
import { PALETTES } from "./pattern-palettes.js";

/** What shows between the pieces. */
const GROUND = { studs: [38, 41, 45], beads: [232, 230, 224], dots: [226, 222, 212], stitch: [241, 236, 224] };
const PAPER = [246, 241, 231];

/** Lighter above 0, darker below. Black pieces still catch the light. */
const lit = (rgb, s) => rgb.map((c) => (s > 0 ? c + (255 - c) * s : c * (1 + s)));
/** How much a slope facing (x, y) looks towards the light, top left. */
const facing = (x, y) => {
  const d = Math.hypot(x, y) || 1;
  return -(x + y) / d / Math.SQRT2;
};

function stud(rgb, x, y, square) {
  const d = Math.hypot(x, y);
  const edge = square ? Math.max(Math.abs(x), Math.abs(y)) : d;
  if (edge > 0.485) return lit(GROUND.studs, -0.25);
  if (d < 0.3) return d > 0.25 ? lit(rgb, facing(x, y) * 0.34) : lit(rgb, 0.07);
  if (edge > 0.43) {
    const side = square ? (Math.abs(x) > Math.abs(y) ? facing(x, 0) : facing(0, y)) : facing(x, y);
    return lit(rgb, side * 0.3);
  }
  // The stud's own shadow falls down and to the right.
  return Math.hypot(x - 0.05, y - 0.05) < 0.33 ? lit(rgb, -0.24) : rgb;
}

function bead(rgb, x, y) {
  const d = Math.hypot(x, y);
  if (d > 0.485) return GROUND.beads;
  if (d < 0.17) return d < 0.1 ? lit(GROUND.beads, -0.12) : lit(GROUND.beads, -0.42);
  const across = (d - 0.17) / 0.315; // 0 at the hole, 1 at the rim
  const shine = Math.max(0, 1 - Math.hypot(x + 0.23, y + 0.23) / 0.12);
  return lit(rgb, facing(x, y) * (across - 0.45) * 0.55 + shine * 0.5);
}

function dot(rgb, x, y, square) {
  const d = square ? Math.max(Math.abs(x), Math.abs(y)) : Math.hypot(x, y);
  if (d > 0.475) return lit(GROUND.dots, -0.2);
  if (d < 0.25) return lit(rgb, x + y < 0 ? 0.24 : 0.06);
  if (square) return lit(rgb, Math.abs(x) > Math.abs(y) ? (x < 0 ? 0.13 : -0.14) : y < 0 ? 0.32 : -0.28);
  const facet = (Math.floor((Math.atan2(y, x) / Math.PI) * 6 + 12) + 0.5) * (Math.PI / 6);
  return lit(rgb, facing(Math.cos(facet), Math.sin(facet)) * 0.32);
}

function stitch(rgb, x, y) {
  const along = [(x - y) / Math.SQRT2, (x + y) / Math.SQRT2];
  const thread = (off, run, shade) => {
    if (Math.abs(off) > 0.19 || Math.abs(run) > 0.64) return null;
    const round = 1 - (off / 0.19) ** 2;
    const strand = Math.abs(off) < 0.022 ? -0.16 : 0;
    return lit(rgb, shade + round * 0.2 - 0.13 + strand);
  };
  // Top thread runs from bottom left to top right, over the other one.
  const top = thread(along[1], along[0], 0.06);
  if (top) return top;
  const under = thread(along[0], along[1], Math.abs(along[1]) < 0.25 ? -0.28 : -0.08);
  if (under) return under;
  const hole = Math.hypot(Math.abs(x) - 0.5, Math.abs(y) - 0.5);
  return hole < 0.09 ? lit(GROUND.stitch, -0.3) : lit(GROUND.stitch, (Math.floor((x + 0.5) * 6) + Math.floor((y + 0.5) * 6)) % 2 ? -0.03 : 0.03);
}

const PIECES = {
  studs: (rgb, x, y, shape) => stud(rgb, x, y, shape === "square"),
  beads: bead,
  dots: (rgb, x, y, shape) => dot(rgb, x, y, shape === "square"),
  stitch,
};

/** One piece, px by px, as packed RGBA. */
function sprite(craft, shape, rgb, px, faded) {
  const out = new Uint8ClampedArray(px * px * 4);
  const fine = px > 24 ? 2 : 4;
  const draw = PIECES[craft];
  for (let y = 0; y < px; y++) {
    for (let x = 0; x < px; x++) {
      const sum = [0, 0, 0];
      for (let j = 0; j < fine; j++) {
        for (let i = 0; i < fine; i++) {
          const c = draw(rgb, (x + (i + 0.5) / fine) / px - 0.5, (y + (j + 0.5) / fine) / px - 0.5, shape);
          for (let ch = 0; ch < 3; ch++) sum[ch] += c[ch];
        }
      }
      const p = (y * px + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const v = sum[ch] / (fine * fine);
        out[p + ch] = faded ? v * 0.16 + PAPER[ch] * 0.84 : v;
      }
      out[p + 3] = 255;
    }
  }
  return new Uint32Array(out.buffer);
}

const cache = new Map();
function cachedSprite(craft, shape, k, px, faded) {
  const key = `${craft}|${shape}|${k}|${px}|${faded}`;
  let made = cache.get(key);
  if (!made) {
    if (cache.size > 600) cache.clear();
    cache.set(key, (made = sprite(craft, shape, PALETTES[craft][k].rgb, px, faded)));
  }
  return made;
}

/**
 * @param {{craft,shape,cols,rows,cells}} pattern
 * @param {number} px along each piece, a whole number
 * @param {{c0:number,c1:number,r0:number,r1:number}} [part] the pieces to draw, ends included
 * @param {number} [only] a palette index to pick out; the rest fade
 * @returns {{data:Uint8ClampedArray, width:number, height:number}}
 */
export function paintPattern({ craft, shape, cols, rows, cells }, px, part = { c0: 0, c1: cols - 1, r0: 0, r1: rows - 1 }, only = -1) {
  const wide = part.c1 - part.c0 + 1;
  const width = wide * px;
  const height = (part.r1 - part.r0 + 1) * px;
  const out = new Uint32Array(width * height);
  for (let r = part.r0; r <= part.r1; r++) {
    const top = (r - part.r0) * px * width;
    for (let n = 0; n < wide; n++) {
      const k = cells[r * cols + part.c0 + n];
      const from = cachedSprite(craft, shape, k, px, only >= 0 && k !== only);
      for (let y = 0; y < px; y++) out.set(from.subarray(y * px, (y + 1) * px), top + y * width + n * px);
    }
  }
  return { data: new Uint8ClampedArray(out.buffer), width, height };
}

/** Pixels along each piece for a picture about `longSide` pixels long. */
export const pieceSize = ({ cols, rows }, longSide, least = 4) => Math.max(least, Math.round(longSide / Math.max(cols, rows)));
