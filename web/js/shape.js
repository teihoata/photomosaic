/**
 * Shape mosaics: the outlines (a number, a word or a picture) and how the tiles
 * are laid out to follow them. Pure maths, no DOM, used by the studio and the
 * command line alike.
 */
import { tilingFrom } from "./tiling.js";
import { coverageWindow, hiddenTiles, pixelEdges } from "./shape-paint.js";

export const MAX_TEXT = 14;
export const FONTS = Object.freeze([
  { id: "anton", label: "Anton (tall and bold)" },
  { id: "poppins", label: "Poppins (round and even)" },
  { id: "nunito", label: "Nunito (soft corners)" },
  { id: "bitter", label: "Bitter (serif)" },
  { id: "pacifico", label: "Pacifico (handwritten)" },
]);
export const COLOUR_MODES = Object.freeze(["natural", "tint", "gradient"]);
export const OUTSIDES = Object.freeze(["white", "soft", "ghost"]);
export const SHAPE_DEFAULTS = Object.freeze({
  kind: "text", text: "50", figure: "heart", font: "anton", mode: "natural", outside: "white",
  tint: "#c0392b", from: "#e8702a", to: "#7b2d8e", soft: "#f3e9d7", photo: false,
});

export async function loadFont(id) {
  if (!FONTS.some((f) => f.id === id)) throw new RangeError("Choose one of the fonts.");
  return (await import(`./fonts/${id}.js`)).FONT;
}

// --- Outlines --------------------------------------------------------------
/** Flatten a path of absolute M, L, Q, C and Z commands into closed polygons. */
export function flatten(d, scale = 1, dx = 0, dy = 0, steps = 10) {
  const polys = [];
  let poly = null;
  let x = 0;
  let y = 0;
  const to = (px, py) => poly.push(px * scale + dx, py * scale + dy);
  for (const [, cmd, rest] of d.matchAll(/([MLQCZ])([^MLQCZ]*)/g)) {
    const n = rest.match(/-?\d*\.?\d+/g)?.map(Number) ?? [];
    if (cmd === "Z") continue;
    if (cmd === "M") {
      poly = [];
      polys.push(poly);
      to(n[0], n[1]);
    } else if (cmd === "L") {
      for (let i = 0; i < n.length; i += 2) to(n[i], n[i + 1]);
    } else {
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const u = 1 - t;
        if (cmd === "Q") to(u * u * x + 2 * u * t * n[0] + t * t * n[2], u * u * y + 2 * u * t * n[1] + t * t * n[3]);
        else {
          to(
            u * u * u * x + 3 * u * u * t * n[0] + 3 * u * t * t * n[2] + t * t * t * n[4],
            u * u * u * y + 3 * u * u * t * n[1] + 3 * u * t * t * n[3] + t * t * t * n[5]
          );
        }
      }
    }
    [x, y] = n.slice(-2);
  }
  return polys.filter((p) => p.length >= 6);
}

const circle = (cx, cy, rx, ry = rx) => {
  const [a, b] = [rx * 0.5523, ry * 0.5523];
  return `M${cx + rx} ${cy}C${cx + rx} ${cy + b} ${cx + a} ${cy + ry} ${cx} ${cy + ry}C${cx - a} ${cy + ry} ${cx - rx} ${cy + b} ${cx - rx} ${cy}C${cx - rx} ${cy - b} ${cx - a} ${cy - ry} ${cx} ${cy - ry}C${cx + a} ${cy - ry} ${cx + rx} ${cy - b} ${cx + rx} ${cy}Z`;
};

function star() {
  const points = Array.from({ length: 10 }, (_, i) => {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 ? 236 : 500;
    return `${Math.round(500 + r * Math.cos(a))} ${Math.round(500 + r * Math.sin(a))}`;
  });
  return `M${points.join("L")}Z`;
}

/** Aotearoa, hand drawn: [longitude, latitude] round each of the three main islands. */
const NZ = [
  [[172.68,34.43],[173.05,34.42],[173,34.62],[173.3,34.82],[173.55,34.98],[174.1,35.18],[174.33,35.18],[174.35,35.45],[174.58,35.85],[174.75,36.25],[174.82,36.6],[174.76,36.85],[175,36.9],[175.3,37],[175.36,37.2],[175.54,37.1],[175.46,36.75],[175.32,36.48],[175.75,36.7],[175.9,37.15],[176.15,37.62],[176.8,37.9],[177.3,38],[177.9,37.72],[178.1,37.55],[178.56,37.69],[178.36,38.35],[178.32,38.65],[178,38.75],[177.96,39.25],[177.8,39.27],[177.75,39.07],[177.4,39.06],[176.95,39.45],[177.1,39.65],[176.85,40],[176.6,40.45],[176.25,40.9],[175.95,41.25],[175.3,41.61],[175.1,41.42],[174.86,41.35],[174.62,41.3],[174.98,40.85],[175.2,40.48],[175.2,40.22],[175,39.95],[174.6,39.82],[174.2,39.6],[173.76,39.28],[174.05,39.02],[174.6,38.82],[174.72,38.3],[174.8,37.8],[174.7,37.35],[174.5,37.05],[174.18,36.4],[173.85,36],[173.4,35.52],[173.1,35.18],[172.98,34.75]],
  [[172.68,40.5],[173.02,40.54],[172.68,40.56],[172.84,40.82],[173.05,41],[173.28,41.27],[173.75,40.98],[173.9,40.74],[173.98,40.95],[174.34,41.02],[174.3,41.25],[174.08,41.45],[174.28,41.73],[174,42],[173.7,42.42],[173.3,42.92],[172.74,43.22],[172.74,43.55],[173.1,43.72],[173.02,43.9],[172.5,43.84],[171.8,44.1],[171.26,44.4],[171.16,44.9],[170.96,45.12],[170.72,45.75],[170.74,45.9],[170.25,45.96],[169.8,46.45],[169,46.67],[168.35,46.56],[168.1,46.36],[167.7,46.2],[167.4,46.28],[166.66,46.2],[166.46,45.95],[166.72,45.6],[167,45.14],[167.5,44.72],[168,44.34],[168.7,43.96],[169.7,43.55],[170.3,43.14],[171,42.7],[171.22,42.42],[171.34,42],[171.48,41.76],[172.08,41.42],[172.12,40.9],[172.45,40.6]],
  [[167.76,46.74],[168.22,46.86],[168.16,47.08],[167.82,47.27],[167.5,47.2],[167.66,46.96]],
];
const nzPath = () =>
  NZ.map((island) => `M${island.map(([lon, lat]) => `${((lon - 166) * 75).toFixed(1)} ${((lat - 34) * 100).toFixed(1)}`).join("L")}Z`).join("");

export const FIGURES = Object.freeze({
  heart: {
    label: "Heart",
    path: "M500 900C440 840 60 620 40 330C25 140 165 40 295 40C390 40 465 100 500 180C535 100 610 40 705 40C835 40 975 140 960 330C940 620 560 840 500 900Z",
  },
  star: { label: "Star", path: star() },
  circle: { label: "Circle", path: circle(500, 500, 500) },
  house: {
    label: "House",
    path: "M500 30L690 195L690 80L830 80L830 318L985 455L860 455L860 940L590 940L590 660L410 660L410 940L140 940L140 455L15 455Z",
  },
  paw: {
    label: "Paw",
    path:
      "M500 470C640 470 700 580 790 680C880 780 860 940 720 950C630 958 580 900 500 900C420 900 370 958 280 950C140 940 120 780 210 680C300 580 360 470 500 470Z" +
      circle(125, 455, 112, 145) + circle(345, 210, 122, 165) + circle(655, 210, 122, 165) + circle(875, 455, 112, 145),
  },
  nz: { label: "New Zealand", path: nzPath() },
});

export const figurePolys = (id) => {
  if (!FIGURES[id]) throw new RangeError("Choose one of the shapes.");
  return flatten(FIGURES[id].path);
};

export const cleanText = (text) => String(text ?? "").normalize("NFC").replace(/\s+/g, " ").trim();

/** Long phrases go on two lines, split at the space nearest the middle. */
function lines(text) {
  if (text.length <= 6 || !text.includes(" ")) return [text];
  const spaces = [...text.matchAll(/ /g)].map((m) => m.index);
  const at = spaces.reduce((a, b) => (Math.abs(b - text.length / 2) < Math.abs(a - text.length / 2) ? b : a));
  return [text.slice(0, at), text.slice(at + 1)];
}

/** @throws {RangeError} with a message for the person */
export function textPolys(font, value) {
  const text = cleanText(value);
  if (!text) throw new RangeError("Type a number or a short word.");
  const chars = Array.from(text);
  if (chars.length > MAX_TEXT) throw new RangeError(`Keep it to ${MAX_TEXT} letters or fewer, so the shape can be read.`);
  const missing = chars.filter((c) => !font.glyphs[c]);
  if (missing.length) throw new RangeError(`This font can't draw “${[...new Set(missing)].join(" ")}”.`);
  const rows = lines(text).map((line) => {
    const polys = [];
    let x = 0;
    let before = "";
    for (const c of line) {
      const [advance, d] = font.glyphs[c];
      x += font.kern[before + c] ?? 0;
      polys.push(...flatten(d, 1, x, 0));
      x += advance;
      before = c;
    }
    return { polys, box: boundsOf(polys) };
  });
  // Each line centred, close enough under the last that they read as one shape.
  const widest = Math.max(...rows.map((r) => r.box.w));
  let top = 0;
  return rows.flatMap(({ polys, box }) => {
    const dx = (widest - box.w) / 2 - box.x;
    const dy = top - box.y;
    top += box.h + 90;
    return polys.map((p) => p.map((v, i) => v + (i % 2 ? dy : dx)));
  });
}

export function boundsOf(polys) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of polys) {
    for (let i = 0; i < p.length; i += 2) {
      x0 = Math.min(x0, p[i]);
      x1 = Math.max(x1, p[i]);
      y0 = Math.min(y0, p[i + 1]);
      y1 = Math.max(y1, p[i + 1]);
    }
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The outlines a set of choices asks for, in their own units. `font` is needed for words. */
export const shapePolys = (choice, font) => (choice.kind === "text" ? textPolys(font, choice.text) : figurePolys(choice.figure));

export const shapeName = (choice) => (choice.kind === "text" ? cleanText(choice.text) : FIGURES[choice.figure].label);

/** Centre the outlines in a mosaic of this width over height, in fractions of it. */
export function fitPolys(polys, aspect, margin = 0.05) {
  const box = boundsOf(polys);
  const edge = margin * Math.min(aspect, 1);
  const scale = Math.min((aspect - edge * 2) / box.w, (1 - edge * 2) / box.h);
  const dx = (aspect - box.w * scale) / 2;
  const dy = (1 - box.h * scale) / 2;
  const round = (v) => Math.round(v * 1e5) / 1e5;
  return polys.map((p) => p.map((v, i) => round(i % 2 ? (v - box.y) * scale + dy : ((v - box.x) * scale + dx) / aspect)));
}

export function makeLook(choice, polys, aspect) {
  return {
    polys: fitPolys(polys, aspect),
    mode: choice.mode,
    colours: choice.mode === "tint" ? [choice.tint] : [choice.from, choice.to],
    outside: choice.outside,
    soft: choice.soft,
  };
}

// --- Tiles -----------------------------------------------------------------
/** Pixels a unit is measured at when working out what is inside. */
const SAMPLES = 8;

/** The share of every unit that is inside, and whether any of it is. */
function unitCoverage(polys, ucols, urows) {
  const W = ucols * SAMPLES;
  const H = urows * SAMPLES;
  const mask = coverageWindow(pixelEdges(polys, W, H), 0, 0, W, H);
  const share = new Float32Array(ucols * urows);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) share[Math.floor(y / SAMPLES) * ucols + Math.floor(x / SAMPLES)] += mask[y * W + x];
  }
  for (let i = 0; i < share.length; i++) share[i] /= 255 * SAMPLES * SAMPLES;
  return share;
}

/** Steps from each unit to the nearest one that isn't wholly inside. */
function depths(share, ucols, urows) {
  const depth = Int32Array.from(share, (s) => (s > 0.999 ? ucols + urows : 0));
  const at = (x, y) => (x < 0 || y < 0 || x >= ucols || y >= urows ? 0 : depth[y * ucols + x]);
  for (let y = 0; y < urows; y++) {
    for (let x = 0; x < ucols; x++) {
      const i = y * ucols + x;
      if (depth[i]) depth[i] = Math.min(depth[i], at(x - 1, y) + 1, at(x, y - 1) + 1);
    }
  }
  for (let y = urows - 1; y >= 0; y--) {
    for (let x = ucols - 1; x >= 0; x--) {
      const i = y * ucols + x;
      if (depth[i]) depth[i] = Math.min(depth[i], at(x + 1, y) + 1, at(x, y + 1) + 1);
    }
  }
  return depth;
}

/**
 * The most visible places for favourite photos: wholly inside the shape, deep
 * in it, near the middle and well apart. Returned as [x, y, side] in units.
 */
function favouriteSpots(count, share, ucols, urows, sides) {
  const depth = depths(share, ucols, urows);
  const taken = [];
  for (const side of sides) {
    const spots = [];
    for (let y = 0; y + side <= urows; y += side) {
      for (let x = 0; x + side <= ucols; x += side) {
        let least = Infinity;
        for (let v = y; v < y + side; v++) for (let u = x; u < x + side; u++) least = Math.min(least, depth[v * ucols + u]);
        if (least > 0) spots.push([x, y, side, least]);
      }
    }
    const middle = (s) => Math.hypot(s[0] + s[2] / 2 - ucols / 2, s[1] + s[2] / 2 - urows / 2) / Math.hypot(ucols, urows);
    const apart = (a, b) => Math.hypot(a[0] + a[2] / 2 - b[0] - b[2] / 2, a[1] + a[2] / 2 - b[1] - b[2] / 2);
    const enough = Math.min(ucols, urows) / Math.max(2, Math.sqrt(count) + 1);
    while (taken.length < count) {
      let best = null;
      let bestScore = -Infinity;
      for (const s of spots) {
        const gap = Math.min(enough, ...taken.map((t) => apart(s, t)));
        // Touching an earlier pick is no spot at all.
        if (taken.some((t) => s[0] <= t[0] + t[2] && t[0] <= s[0] + s[2] && s[1] <= t[1] + t[2] && t[1] <= s[1] + s[2])) continue;
        const score = gap / enough + Math.min(s[3], 6) / 6 - middle(s);
        if (score > bestScore) [best, bestScore] = [s, score];
      }
      if (!best) break;
      taken.push(best);
    }
    if (taken.length >= count) break;
  }
  return taken;
}

/**
 * Cut a cols by rows grid for a shape: small tiles wherever the edge passes,
 * and large ones for favourite photos.
 *
 * @param {object} look from makeLook()
 * @param {{small:boolean,large:boolean}} allowed see allowedSizes()
 * @returns {{tiling, hidden:Uint8Array, inside:Float32Array, weights:Float32Array, spots:number[]}}
 *   `inside` is the share of each tile in the shape, `hidden` marks tiles that
 *   don't show at all, and `spots` are the tiles for favourites, best first.
 */
export function planShape(look, cols, rows, allowed = { small: true, large: true }, favourites = 0) {
  const per = allowed.small ? 2 : 1;
  const ucols = cols * per;
  const urows = rows * per;
  const share = unitCoverage(look.polys, ucols, urows);
  const sides = per === 1 ? [1] : allowed.large ? [4, 2] : [2];
  const spots = favouriteSpots(favourites, share, ucols, urows, sides);
  const big = new Set(spots.filter((s) => s[2] === 4).map(([x, y]) => `${x},${y}`));
  const inBig = (x, y) => big.has(`${x - (x % 4)},${y - (y % 4)}`);

  const cells = [];
  for (let y = 0; y < urows; y += per) {
    for (let x = 0; x < ucols; x += per) {
      if (inBig(x, y)) {
        if (x % 4 === 0 && y % 4 === 0) cells.push(x, y, 4);
        continue;
      }
      if (per === 1) {
        cells.push(x, y, 1);
        continue;
      }
      const four = [share[y * ucols + x], share[y * ucols + x + 1], share[(y + 1) * ucols + x], share[(y + 1) * ucols + x + 1]];
      const edge = Math.max(...four) > 0.01 && Math.min(...four) < 0.99;
      if (edge) cells.push(x, y, 1, x + 1, y, 1, x, y + 1, 1, x + 1, y + 1, 1);
      else cells.push(x, y, 2);
    }
  }
  const tiling = tilingFrom(cols, rows, per, cells);
  return { tiling, ...tilePlan(look, tiling, share), spots: spots.map(([x, y]) => tiling.owner[y * ucols + x]) };
}

/** What each tile of a tiling is to the shape, also for one read back from a save. */
export function tilePlan(look, tiling, share = unitCoverage(look.polys, tiling.ucols, tiling.urows)) {
  const inside = new Float32Array(tiling.count);
  for (let v = 0; v < share.length; v++) {
    const i = tiling.owner[v];
    inside[i] += share[v] / tiling.sizes[i] ** 2;
  }
  // The edge is what makes the shape readable, so it chooses its photos first.
  const weights = Float32Array.from(inside, (s) => (s <= 0.01 ? 0 : s < 0.99 ? 1 : 0.6));
  return { hidden: hiddenTiles(look, tiling), inside, weights };
}

/** Lightness asked of the photos inside and outside, so the shape stands out. */
const INSIDE_L = 38;
const OUTSIDE_L = 86;

/**
 * What the matcher compares each tile with. Without a main photo that is a
 * plain dark inside and a light outside, in the library's own average colour,
 * so no photo is favoured for its hue. `photo` are the main photo's signatures.
 */
export function shapeCellLabs(inside, labs, sigLength, photo = null) {
  let a = 0;
  let b = 0;
  for (let i = 0; i < labs.length; i += 3) {
    a += labs[i + 1];
    b += labs[i + 2];
  }
  a /= labs.length / 3 || 1;
  b /= labs.length / 3 || 1;
  const out = new Float32Array(inside.length * sigLength);
  for (let i = 0; i < inside.length; i++) {
    const s = inside[i];
    for (let k = i * sigLength; k < (i + 1) * sigLength; k += 3) {
      if (photo && s >= 0.5) out.set(photo.subarray(k, k + 3), k);
      else out.set([OUTSIDE_L + (INSIDE_L - OUTSIDE_L) * s, a, b], k);
    }
  }
  return out;
}
