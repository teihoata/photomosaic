/**
 * Build-it patterns: a photo as a grid of studs, fuse beads, diamond dots or
 * cross-stitches in a few real colours. Pure maths, no DOM: the browser's
 * worker, the command line and the tests all run this same code.
 */
import { PROBE, scoreDetail } from "./detail-map.js";
import { PALETTES, linearToOklab, rgbToOklab, toLinear } from "./pattern-palettes.js";

/** Pixels along each piece in the picture that prepareCells() reads. */
export const SAMPLE = 4;
export const MIN_COLOURS = 8;
export const MAX_COLOURS = 40;
export const MAX_BOARDS = 12; // each way
export const MAX_PIECES = 160000;
export const SPARE = 0.05;
export const DITHERS = Object.freeze({ none: 0, soft: 0.45, full: 0.85 });

/** Told apart in black and white. Lookalikes are left out: I, O, Q, and 1, 2, 5, 8, 0. */
export const SYMBOLS = Array.from("ABCDEFGHJKLMNPRSTUVWXYZ34679+#%&@?=*$£<>");

/**
 * What can be made. `mm` is the size of one piece, a board is cols by rows
 * pieces, `aim` is about how many pieces suit a first go, `ticks` are the light
 * and heavy counting lines on the build pages.
 */
export const CRAFTS = Object.freeze({
  studs: {
    label: "Brick studs", piece: "stud", pieces: "studs", board: "plate", boards: "plates", shapes: ["round", "square"], price: 0.08, aim: 3000, file: "stud",
    note: "1 × 1 pieces on baseplates", lines: [4, 8],
    sizes: [
      { id: "16", cols: 16, rows: 16, mm: 8, label: "16 × 16 plate" },
      { id: "32", cols: 32, rows: 32, mm: 8, label: "32 × 32 plate" },
      { id: "48", cols: 48, rows: 48, mm: 8, label: "48 × 48 plate" },
    ],
    steps: ["Lay the baseplates out in the order shown on the map.", "Build one plate per page. Start at the top left and work along each row.", "Fix the finished plates to a stiff backing board so they stay square, then frame it."],
  },
  beads: {
    label: "Fuse beads", piece: "bead", pieces: "beads", board: "pegboard", boards: "pegboards", shapes: ["round"], price: 0.01, aim: 5000, file: "bead",
    note: "Beads on pegboards, joined with an iron", lines: [5, 10],
    sizes: [
      { id: "29", cols: 29, rows: 29, mm: 5, label: "29 × 29 board, 5 mm beads" },
      { id: "52", cols: 52, rows: 52, mm: 2.6, label: "52 × 52 board, 2.6 mm mini beads" },
    ],
    steps: ["Fill one pegboard per page, a row at a time.", "Cover it with ironing paper and iron it as the bead maker says. An adult should do this.", "Let each board cool flat under a book, then join the boards in the order shown on the map."],
  },
  dots: {
    label: "Diamond dots", piece: "dot", pieces: "dots", board: "section", boards: "sections", shapes: ["square", "round"], price: 0.002, aim: 26000, file: "dot", whole: true,
    note: "2.5 mm drills on a sticky canvas", lines: [5, 10],
    sizes: [{ id: "40", cols: 40, rows: 40, mm: 2.5, label: "40 × 40 section (10 cm)" }],
    steps: ["Rule the sections on your sticky canvas, 10 cm each way.", "Uncover one section at a time so the glue stays clean.", "Place the dots row by row, then press the whole picture flat with a roller or a book."],
  },
  stitch: {
    label: "Cross-stitch", piece: "stitch", pieces: "stitches", board: "section", boards: "sections", shapes: ["cross"], price: 0.003, aim: 24000, file: "stitch", whole: true,
    note: "Full crosses on evenweave cloth", lines: [5, 10],
    sizes: [
      { id: "14", cols: 50, rows: 50, mm: 25.4 / 14, label: "14-count cloth, 50 × 50 sections" },
      { id: "11", cols: 50, rows: 50, mm: 25.4 / 11, label: "11-count cloth, 50 × 50 sections" },
      { id: "16", cols: 50, rows: 50, mm: 25.4 / 16, label: "16-count cloth, 50 × 50 sections" },
      { id: "18", cols: 50, rows: 50, mm: 25.4 / 18, label: "18-count cloth, 50 × 50 sections" },
    ],
    steps: ["Cut the cloth at least 5 cm bigger than the finished size on every side.", "Fold it in half both ways to find the middle, and start there or at a corner.", "Use two strands of thread. Make every top stitch lean the same way."],
  },
});

export const PATTERN_DEFAULTS = Object.freeze({ craft: "studs", board: "16", shape: "round", across: 3, down: 4, colours: 24, dither: "soft", faceCare: true });

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** Everything about the size, or an Error that says what to change. */
export function planPattern({ craft, board, shape, across, down }) {
  const c = CRAFTS[craft];
  if (!c) throw new Error("Choose what to build.");
  const size = c.sizes.find((s) => s.id === board) ?? c.sizes[0];
  for (const n of [across, down]) {
    if (!Number.isInteger(n) || n < 1 || n > MAX_BOARDS) throw new Error(`Use 1 to ${MAX_BOARDS} ${c.boards} each way.`);
  }
  const cols = size.cols * across;
  const rows = size.rows * down;
  if (cols * rows > MAX_PIECES) throw new Error(`That is more than ${MAX_PIECES.toLocaleString("en-NZ")} ${c.pieces}. Use fewer ${c.boards}.`);
  return {
    craft, board: size.id, boardLabel: size.label, shape: c.shapes.includes(shape) ? shape : c.shapes[0], mm: size.mm,
    boardCols: size.cols, boardRows: size.rows, across, down, boards: across * down,
    cols, rows, pieces: cols * rows, widthCm: (cols * size.mm) / 10, heightCm: (rows * size.mm) / 10,
  };
}

/** Boards across and down that suit a photo's width over height. */
export function suggestBoards(craft, board, aspect) {
  const c = CRAFTS[craft];
  const size = c.sizes.find((s) => s.id === board) ?? c.sizes[0];
  let best = null;
  for (let across = 1; across <= MAX_BOARDS; across++) {
    for (let down = 1; down <= MAX_BOARDS; down++) {
      const cols = across * size.cols;
      const rows = down * size.rows;
      const cost = Math.abs(Math.log(cols / rows / aspect)) * 2 + Math.abs(Math.log((cols * rows) / c.aim));
      if (cols * rows <= MAX_PIECES && (!best || cost < best.cost - 1e-9)) best = { across, down, cost };
    }
  }
  return { across: best.across, down: best.down };
}

/** The even grid faces are looked for on: about 40 squares along the short side. */
export function probeGrid(cols, rows) {
  const k = 40 / Math.min(cols, rows);
  return { cols: Math.max(1, Math.round(cols * k)), rows: Math.max(1, Math.round(rows * k)) };
}

/**
 * Read the photo once per crop and size.
 *
 * @param {Uint8ClampedArray} data RGBA, cols * SAMPLE by rows * SAMPLE
 * @param {{data:Uint8ClampedArray, cols:number, rows:number, faces?:object[]}} probe
 *   the same picture, cols * PROBE by rows * PROBE, and any faces already found
 * @returns {{cols, rows, labs:Float32Array, scores:Float32Array, faces:object[]}}
 */
export function prepareCells(data, cols, rows, probe) {
  const labs = new Float32Array(cols * rows * 3);
  const W = cols * SAMPLE;
  if (data.length !== W * rows * SAMPLE * 4) throw new RangeError("The picture doesn't match the grid.");
  const share = 1 / (SAMPLE * SAMPLE);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let [red, green, blue] = [0, 0, 0];
      for (let y = 0; y < SAMPLE; y++) {
        for (let x = 0; x < SAMPLE; x++) {
          const p = ((r * SAMPLE + y) * W + c * SAMPLE + x) * 4;
          red += toLinear(data[p]);
          green += toLinear(data[p + 1]);
          blue += toLinear(data[p + 2]);
        }
      }
      linearToOklab(red * share, green * share, blue * share, labs, (r * cols + c) * 3);
    }
  }
  const { scores: coarse, faces } = scoreDetail(probe.data, probe.cols, probe.rows, probe.faces);
  // Smooth between the coarse squares, so no edge of one shows in the pattern.
  const scores = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const y = clamp(((r + 0.5) / rows) * probe.rows - 0.5, 0, probe.rows - 1);
    const y0 = Math.floor(y);
    const y1 = Math.min(probe.rows - 1, y0 + 1);
    for (let c = 0; c < cols; c++) {
      const x = clamp(((c + 0.5) / cols) * probe.cols - 0.5, 0, probe.cols - 1);
      const x0 = Math.floor(x);
      const x1 = Math.min(probe.cols - 1, x0 + 1);
      const at = (yy, xx) => coarse[yy * probe.cols + xx];
      const top = at(y0, x0) + (at(y0, x1) - at(y0, x0)) * (x - x0);
      const low = at(y1, x0) + (at(y1, x1) - at(y1, x0)) * (x - x0);
      scores[r * cols + c] = top + (low - top) * (y - y0);
    }
  }
  return { cols, rows, labs, scores, faces };
}

/** Lift a flat photo a little and make edges crisper, most of all in faces. */
function sharpen({ cols, rows, labs, scores }, faceCare) {
  const out = Float32Array.from(labs);
  const n = cols * rows;
  const light = Float32Array.from({ length: n }, (_, i) => labs[i * 3]);
  const sorted = Float32Array.from(light).sort();
  const lo = sorted[Math.floor(n * 0.01)];
  const hi = sorted[Math.ceil(n * 0.99) - 1];
  const gain = hi - lo > 0.05 ? clamp(0.78 / (hi - lo), 1, 1.25) : 1;
  const mid = (lo + hi) / 2;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      let sum = 0;
      let count = 0;
      for (let y = Math.max(0, r - 1); y <= Math.min(rows - 1, r + 1); y++) {
        for (let x = Math.max(0, c - 1); x <= Math.min(cols - 1, c + 1); x++) {
          sum += light[y * cols + x];
          count++;
        }
      }
      const amount = faceCare ? 0.3 + 0.3 * scores[i] : 0.3;
      const l = mid + (light[i] - mid) * gain + (light[i] - sum / count) * amount;
      out[i * 3] = clamp(l, 0, 1);
    }
  }
  return out;
}

/** A wrong hue shows more than a wrong lightness, so colour counts for more. */
const CHROMA_WEIGHT = 1.5;
const BIN = 0.016;

/**
 * Pick the `count` colours that suit this photo best: the one that helps most,
 * then the one that helps most beside it, and so on. Locked ones come first.
 */
function chooseColours(labs, weights, paletteLabs, count, locked) {
  // Similar pieces are pooled, so a big pattern takes no longer than a small one.
  const bins = new Map();
  for (let i = 0; i < weights.length; i++) {
    const [l, a, b] = [labs[i * 3], labs[i * 3 + 1], labs[i * 3 + 2]];
    const key = (Math.round(l / BIN) * 128 + Math.round(a / BIN) + 64) * 128 + Math.round(b / BIN) + 64;
    const bin = bins.get(key);
    const w = weights[i];
    if (bin) {
      bin[0] += l * w;
      bin[1] += a * w;
      bin[2] += b * w;
      bin[3] += w;
    } else bins.set(key, [l * w, a * w, b * w, w]);
  }
  const pool = [...bins.values()].map(([l, a, b, w]) => [l / w, a / w, b / w, w]);
  const distances = paletteLabs.map((p) => Float64Array.from(pool, (q) => distance(p, q[0], q[1], q[2]) * q[3]));
  const best = new Float64Array(pool.length).fill(Infinity);
  const chosen = [];
  const take = (k) => {
    chosen.push(k);
    for (let i = 0; i < best.length; i++) if (distances[k][i] < best[i]) best[i] = distances[k][i];
  };
  locked.forEach(take);
  while (chosen.length < count) {
    let pick = -1;
    let least = Infinity;
    for (let k = 0; k < paletteLabs.length; k++) {
      if (chosen.includes(k)) continue;
      let total = 0;
      for (let i = 0; i < best.length; i++) total += Math.min(best[i], distances[k][i]);
      if (total < least) {
        least = total;
        pick = k;
      }
    }
    if (pick < 0) break;
    take(pick);
  }
  // An early pick can be a poor one once the rest are in: swap while that helps.
  for (let pass = 0; pass < 3; pass++) {
    let swapped = false;
    for (let n = locked.length; n < chosen.length; n++) {
      const rest = new Float64Array(pool.length).fill(Infinity);
      chosen.forEach((k, m) => {
        if (m !== n) for (let i = 0; i < rest.length; i++) if (distances[k][i] < rest[i]) rest[i] = distances[k][i];
      });
      const cost = (k) => {
        let total = 0;
        for (let i = 0; i < rest.length; i++) total += Math.min(rest[i], distances[k][i]);
        return total;
      };
      let least = cost(chosen[n]) * (1 - 1e-9);
      for (let k = 0; k < paletteLabs.length; k++) {
        if (chosen.includes(k)) continue;
        const total = cost(k);
        if (total < least) {
          least = total;
          chosen[n] = k;
          swapped = true;
        }
      }
    }
    if (!swapped) break;
  }
  return chosen.sort((a, b) => a - b);
}

const distance = (p, l, a, b) => (p[0] - l) ** 2 + ((p[1] - a) ** 2 + (p[2] - b) ** 2) * CHROMA_WEIGHT ** 2;

/**
 * The palette colour for every piece. The same photo and choices always give
 * the same pattern: nothing here is random.
 *
 * @param {ReturnType<typeof prepareCells>} prepared
 * @param {{craft:string, colours:number, dither?:string, faceCare?:boolean, locked?:string[]}} choice
 * @returns {Uint8Array} an index into PALETTES[craft] per piece, row by row
 */
export function quantise(prepared, { craft, colours, dither = "none", faceCare = true, locked = [] }) {
  const { cols, rows, scores } = prepared;
  const palette = PALETTES[craft];
  const paletteLabs = palette.map((c) => rgbToOklab(c.rgb));
  const labs = sharpen(prepared, faceCare);
  const keep = [...new Set(locked)].map((name) => palette.findIndex((c) => c.name === name)).filter((k) => k >= 0);
  const count = Math.min(palette.length, Math.max(keep.length, clamp(Math.round(colours), MIN_COLOURS, MAX_COLOURS)));
  const weights = Float32Array.from(scores, (s) => (faceCare ? 1 + 5 * s : 1));
  // From the photo itself: crisper edges are for placing pieces, not for picking colours.
  const chosen = chooseColours(prepared.labs, weights, paletteLabs, count, keep);

  const cells = new Uint8Array(cols * rows);
  const strength = DITHERS[dither] ?? 0;
  for (let r = 0; r < rows; r++) {
    // Every other row runs backwards, so the error leaves no slanting streaks.
    const step = r % 2 ? -1 : 1;
    for (let n = 0; n < cols; n++) {
      const c = step > 0 ? n : cols - 1 - n;
      const i = r * cols + c;
      const [l, a, b] = [labs[i * 3], labs[i * 3 + 1], labs[i * 3 + 2]];
      let best = chosen[0];
      let least = Infinity;
      for (const k of chosen) {
        const d = distance(paletteLabs[k], l, a, b);
        if (d < least) {
          least = d;
          best = k;
        }
      }
      cells[i] = best;
      if (!strength) continue;
      // Eyes and mouths stay clean; skies and walls blend.
      const spread = strength * (faceCare ? 1 - 0.6 * scores[i] : 1);
      const p = paletteLabs[best];
      const error = [l - p[0], a - p[1], b - p[2]].map((e) => clamp(e, -0.12, 0.12) * spread);
      for (const [dc, dr, share] of [[step, 0, 7 / 16], [-step, 1, 3 / 16], [0, 1, 5 / 16], [step, 1, 1 / 16]]) {
        if (c + dc < 0 || c + dc >= cols || r + dr >= rows) continue;
        const j = (i + dr * cols + dc) * 3;
        for (let ch = 0; ch < 3; ch++) labs[j + ch] += error[ch] * share;
      }
    }
  }
  return cells;
}

/** Pieces to buy, with 5% over for lost and broken ones. */
export const withSpare = (count) => Math.ceil(count * (1 + SPARE) - 1e-9);

/**
 * Skeins of six-strand thread (8 m each), stitching with two strands: a cross
 * takes about 4.8 times the size of its square, and a third more goes on ends.
 */
export const skeins = (stitches, mm) => Math.max(1, Math.ceil((stitches * 4.83 * mm * 1.33) / (8000 * 3)));

/**
 * Put it together: merges applied, colours counted and given symbols.
 *
 * @param {ReturnType<typeof planPattern>} plan
 * @param {Uint8Array} raw from quantise()
 * @param {{from:string,to:string}[]} merges colour names, in the order they were made
 */
export function finishPattern(plan, raw, merges = []) {
  const palette = PALETTES[plan.craft];
  if (raw.length !== plan.pieces) throw new RangeError("The pattern doesn't match its size.");
  const becomes = palette.map((_, k) => k);
  for (const { from, to } of merges) {
    const [a, b] = [from, to].map((name) => palette.findIndex((c) => c.name === name));
    if (a < 0 || b < 0 || a === b) continue;
    becomes.forEach((k, i) => k === a && (becomes[i] = b));
  }
  const before = new Array(palette.length).fill(0);
  const counts = new Array(palette.length).fill(0);
  const cells = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    before[raw[i]]++;
    cells[i] = becomes[raw[i]];
    counts[cells[i]]++;
  }
  // Symbols go by the order before merging, so a merge doesn't change the others.
  const used = palette.map((_, k) => k).filter((k) => before[k]).sort((a, b) => before[b] - before[a] || a - b);
  const symbols = new Map(used.map((k, n) => [k, SYMBOLS[n]]));
  const free = used.filter((k) => !counts[k]).map((k) => symbols.get(k));
  for (let k = 0; k < counts.length; k++) if (counts[k] && !symbols.has(k)) symbols.set(k, free.shift());
  const colours = palette
    .map(({ name, hex, rgb }, index) => ({
      index, name, hex, rgb, symbol: symbols.get(index), count: counts[index], spare: withSpare(counts[index]),
      ...(plan.craft === "stitch" ? { skeins: skeins(counts[index], plan.mm) } : {}),
    }))
    .filter((c) => c.count)
    .sort((a, b) => b.count - a.count || a.index - b.index);
  return { ...plan, cells, colours };
}

/** Pieces to buy and what they cost, in NZ dollars. Boards, glue and cloth are not in it. */
export function costOf({ colours }, pricePerPiece) {
  const pieces = colours.reduce((n, c) => n + c.spare, 0);
  return { pieces, dollars: pieces * pricePerPiece };
}

/** One board or section: its place, its own cells and its own colour counts. */
export function boardAt(pattern, n) {
  const { across, boardCols, boardRows, cols, cells, colours } = pattern;
  const col = n % across;
  const row = Math.floor(n / across);
  const own = new Uint8Array(boardCols * boardRows);
  for (let r = 0; r < boardRows; r++) {
    const from = (row * boardRows + r) * cols + col * boardCols;
    own.set(cells.subarray(from, from + boardCols), r * boardCols);
  }
  const counts = new Map();
  for (const k of own) counts.set(k, (counts.get(k) ?? 0) + 1);
  return {
    number: n + 1, col, row, firstCol: col * boardCols, firstRow: row * boardRows, cells: own,
    colours: colours.filter((c) => counts.has(c.index)).map((c) => ({ ...c, count: counts.get(c.index) })),
  };
}

/** The parts list for a spreadsheet. The mark at the start keeps macrons right in Excel. */
export function partsCsv(pattern) {
  const stitch = pattern.craft === "stitch";
  const cell = (v) => (/[",\r\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const head = ["Symbol", "Colour", "sRGB hex", "Red", "Green", "Blue", "Count", "With 5% spare", ...(stitch ? ["Skeins (8 m)"] : [])];
  // A formula sign at the start of a cell would be read as a sum, so it gets a space first.
  const symbol = (s) => (/^[=+@]/.test(s) ? ` ${s}` : s);
  const lines = pattern.colours.map((c) => [symbol(c.symbol), c.name, c.hex, ...c.rgb, c.count, c.spare, ...(stitch ? [c.skeins] : [])]);
  const sum = (key) => pattern.colours.reduce((n, c) => n + c[key], 0);
  lines.push(["", "Total", "", "", "", "", sum("count"), sum("spare"), ...(stitch ? [sum("skeins")] : [])]);
  return `\uFEFF${[head, ...lines].map((l) => l.map(cell).join(",")).join("\r\n")}\r\n`;
}

export { PALETTES, PROBE };
