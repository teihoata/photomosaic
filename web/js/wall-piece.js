/**
 * A wall piece: one mosaic shared out over several standard frames. Pure maths,
 * no DOM, used by the studio and the command line alike.
 *
 * The picture is made for the whole wall, gaps included. Each panel is a window
 * on it, and the strips behind the gaps are simply not printed, so lines run
 * straight from one frame to the next once they are hung.
 *
 * Between two pictures there is the gap the person measures between the frames,
 * plus the edge (moulding) of each frame: `apart` below.
 */

export const WALL_DPI = 300;

export const PANEL_SIZES = Object.freeze([
  { id: "a4", label: "A4 (21 × 29.7 cm)", short: "A4", w: 21, h: 29.7 },
  { id: "a3", label: "A3 (29.7 × 42 cm)", short: "A3", w: 29.7, h: 42 },
  { id: "30x40", label: "30 × 40 cm", short: "30 × 40 cm", w: 30, h: 40 },
  { id: "40x50", label: "40 × 50 cm", short: "40 × 50 cm", w: 40, h: 50 },
  { id: "50x70", label: "50 × 70 cm", short: "50 × 70 cm", w: 50, h: 70 },
]);
const A5 = { id: "a5", label: "A5 (14.8 × 21 cm)", short: "A5", w: 14.8, h: 21 };

/** A triptych's side panels are one size down from its middle one. */
const SIDE_PANEL = { a4: A5, a3: "a4", "30x40": "a4", "40x50": "30x40", "50x70": "40x50" };

export const LAYOUTS = Object.freeze([
  { id: "2x1", label: "2 side by side", cols: 2, rows: 1 },
  { id: "1x2", label: "2, one above the other", cols: 1, rows: 2 },
  { id: "3x1", label: "3 in a row", cols: 3, rows: 1 },
  { id: "triptych", label: "Triptych (large middle, smaller sides)", cols: 3, rows: 1 },
  { id: "2x2", label: "4 (2 × 2)", cols: 2, rows: 2 },
  { id: "3x2", label: "6 (3 across, 2 down)", cols: 3, rows: 2 },
  { id: "2x3", label: "6 (2 across, 3 down)", cols: 2, rows: 3 },
  { id: "3x3", label: "9 (3 × 3)", cols: 3, rows: 3 },
]);

export const TURNS = Object.freeze(["auto", "portrait", "landscape"]);
export const WALL_DEFAULTS = Object.freeze({ layout: "3x1", panel: "40x50", turn: "auto", gapCm: 2, edgeCm: 1.5 });
export const WALL_LIMITS = Object.freeze({ gapCm: 20, edgeCm: 10 });

const panelSize = (id) => PANEL_SIZES.find((p) => p.id === id);
const round1 = (n) => Math.round(n * 10) / 10;
/** Centimetres as people write them: at most one decimal, no trailing zero. */
export const cmText = (n) => String(round1(n));

/** @throws {RangeError} with a message for the person */
export function checkWall({ layout, panel, turn = "auto", gapCm, edgeCm }) {
  if (!LAYOUTS.some((l) => l.id === layout)) throw new RangeError("Choose one of the layouts.");
  if (!panelSize(panel)) throw new RangeError("Choose one of the frame sizes.");
  if (!TURNS.includes(turn)) throw new RangeError("Frames can be portrait or landscape.");
  const length = (value, max, what) => {
    const n = typeof value === "string" && !value.trim() ? NaN : Number(value);
    if (!(n >= 0 && n <= max)) throw new RangeError(`${what} must be between 0 and ${max} cm.`);
    return round1(n);
  };
  return {
    layout, panel, turn,
    gapCm: length(gapCm, WALL_LIMITS.gapCm, "The gap between frames"),
    edgeCm: length(edgeCm, WALL_LIMITS.edgeCm, "The frame's edge"),
  };
}

function build(choice, turn, dpi) {
  const { cols, rows } = LAYOUTS.find((l) => l.id === choice.layout);
  const main = panelSize(choice.panel);
  const side = SIDE_PANEL[main.id];
  const sideSize = typeof side === "string" ? panelSize(side) : side;
  const triptych = choice.layout === "triptych";
  const px = (cm) => Math.round((cm / 2.54) * dpi);
  const turned = ({ w, h, short }) => ({ short, w: turn === "landscape" ? h : w, h: turn === "landscape" ? w : h });
  const sizeAt = (col) => turned(triptych && col !== 1 ? sideSize : main);

  const apartCm = choice.gapCm + choice.edgeCm * 2;
  const apartPx = px(apartCm);
  const tallest = turned(main);
  const panels = [];
  for (let row = 0; row < rows; row++) {
    let xCm = 0;
    let x = 0;
    for (let col = 0; col < cols; col++) {
      const { w, h, short } = sizeAt(col);
      const [wPx, hPx, rowPx] = [px(w), px(h), px(tallest.h)];
      panels.push({
        number: panels.length + 1, row, col, size: short,
        // Smaller side panels hang centred on the middle one.
        xCm, yCm: row * (tallest.h + apartCm) + (tallest.h - h) / 2, widthCm: w, heightCm: h,
        // Whole pixels, added up from whole pixels, so panels and gaps always meet exactly.
        x, y: row * (rowPx + apartPx) + Math.floor((rowPx - hPx) / 2), widthPx: wPx, heightPx: hPx,
      });
      xCm += w + apartCm;
      x += wPx + apartPx;
    }
  }
  const extent = (from, size) => Math.max(...panels.map((p) => p[from] + p[size]));
  return {
    ...choice, turn, dpi, cols, rows, apartCm, apartPx, panels,
    widthCm: extent("xCm", "widthCm"), heightCm: extent("yCm", "heightCm"),
    widthPx: extent("x", "widthPx"), heightPx: extent("y", "heightPx"),
  };
}

/** Everything about a wall piece. `photo` settles which way the frames turn when that is left to us. */
export function planWall(choice, photo = null, dpi = WALL_DPI) {
  const checked = checkWall(choice);
  let wall;
  if (checked.turn === "auto") {
    // Whichever way loses less of the photo.
    const aspect = photo ? photo.width / photo.height : 0;
    const off = (w) => (aspect ? Math.abs(Math.log(w.widthPx / w.heightPx / aspect)) : 0);
    const [tall, wide] = [build(checked, "portrait", dpi), build(checked, "landscape", dpi)];
    wall = off(wide) < off(tall) - 1e-9 ? wide : tall;
  } else {
    wall = build(checked, checked.turn, dpi);
  }
  // Over the outside of the frames, which is what has to fit on the wall.
  wall.outerWidthCm = wall.widthCm + wall.edgeCm * 2;
  wall.outerHeightCm = wall.heightCm + wall.edgeCm * 2;
  wall.layoutLabel = LAYOUTS.find((l) => l.id === wall.layout).label;
  wall.panelLabel = panelText(wall);
  return wall;
}

function panelText({ panels, layout }) {
  if (layout !== "triptych") return `${panels.length} panels of ${panels[0].size}`;
  return `one ${panels[1].size} panel between two of ${panels[0].size}`;
}

/** The whole wall in the shape the studio uses for any other size. */
export function wallSize(wall) {
  const label = `${cmText(wall.widthCm)} × ${cmText(wall.heightCm)} cm wall piece`;
  return {
    widthPx: wall.widthPx, heightPx: wall.heightPx, dpi: wall.dpi, widthCm: wall.widthCm, heightCm: wall.heightCm,
    label,
    detail: `${wall.panelLabel} at ${wall.dpi} DPI`,
    // Names every choice, so files made for one wall are never offered for another.
    filename: `${wallBaseName(wall)}_${wall.turn}_gap${wall.gapCm}_edge${wall.edgeCm}.zip`,
  };
}

/** One panel in the shape print-pdf.js expects. */
export const panelPrintSize = ({ widthPx, heightPx, widthCm, heightCm }) => ({ widthPx, heightPx, widthCm, heightCm });

const wallBaseName = ({ layout, panel }) => `mosaic-wall_${layout}_${panel === "a4" || panel === "a3" ? panel.toUpperCase() : `${panel}cm`}`;

export function wallNames(wall, { bleed = false } = {}) {
  const base = wallBaseName(wall);
  const panel = (p) => `panel-${p.number}_row-${p.row + 1}_col-${p.col + 1}`;
  return {
    zip: `${base}.zip`,
    guide: "hanging-guide.pdf",
    jpeg: (p) => `${panel(p)}.jpg`,
    pdf: (p) => `${panel(p)}_print${bleed ? "_bleed" : ""}.pdf`,
  };
}

// --- Tiles and photos --------------------------------------------------------
export const WALL_DETAIL = Object.freeze({ min: 24, max: 140, maxTiles: 20000 });
/** About as large as a stored tile photo prints at 300 DPI without going soft. */
const SHARP_TILE_CM = 1.7;
/** A photo used this often in a single 40 × 50 cm print of 200 photos still looks fine. */
export const GOOD_REPEATS = 10;
const BAD_REPEATS = 20;
const MIN_PHOTOS = 200;

const short = (wall) => Math.min(wall.widthCm, wall.heightCm);
const long = (wall) => Math.max(wall.widthCm, wall.heightCm);

/** How far the tiles slider goes for this wall. */
export function detailRange(wall) {
  const most = Math.floor(Math.sqrt((WALL_DETAIL.maxTiles * short(wall)) / long(wall)));
  return { min: WALL_DETAIL.min, max: Math.min(WALL_DETAIL.max, most) };
}

/** Tiles along the short side that keep every photo sharp, and the picture clear on a small wall. */
export function sharpDetail(wall) {
  const { max } = detailRange(wall);
  return Math.min(max, Math.max(40, Math.ceil(short(wall) / SHARP_TILE_CM)));
}

/** Tiles that show in at least one panel; the rest are behind the gaps. */
export function printedTiles(wall, { ucols, urows, count, xs, ys, sizes }) {
  const kx = wall.widthPx / ucols;
  const ky = wall.heightPx / urows;
  let shown = 0;
  for (let i = 0; i < count; i++) {
    const [x0, y0, x1, y1] = [xs[i] * kx, ys[i] * ky, (xs[i] + sizes[i]) * kx, (ys[i] + sizes[i]) * ky];
    if (wall.panels.some((p) => x1 > p.x && x0 < p.x + p.widthPx && y1 > p.y && y0 < p.y + p.heightPx)) shown++;
  }
  return shown;
}

/** How many photos this many tiles want, and how the library measures up. */
export function photosNeeded(tiles, photos) {
  const needed = Math.max(MIN_PHOTOS, Math.ceil(tiles / GOOD_REPEATS / 50) * 50);
  const repeats = photos ? Math.max(1, Math.round(tiles / photos)) : 0;
  return { needed, repeats, level: !photos || photos >= needed ? "good" : repeats > BAD_REPEATS ? "poor" : "fair" };
}
