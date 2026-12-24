/**
 * Shape mosaics from the command line: a number, a word or a picture filled with
 * the indexed photos. Run through `npm run build -- --text 50` or
 * `--shape heart`. It lays out, matches and paints with the same modules as the
 * browser studio.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import {
  FIGURES, COLOUR_MODES, OUTSIDES, SHAPE_DEFAULTS, boundsOf, loadFont, makeLook, planShape, shapeCellLabs, shapeName, shapePolys,
} from "../web/js/shape.js";
import { paintShape } from "../web/js/shape-paint.js";
import { solveMatch } from "../web/js/match.js";
import { allowedSizes, tileRect } from "../web/js/tiling.js";
import { SIG_LENGTH, SIG_SIDE, cellSignatures, signatureAt } from "../web/js/signature.js";
import { finishCellData, gradeTargetImageData } from "../web/js/imaging.js";
import { cellEdges, gridFor } from "../web/js/print-size.js";
import { LAYOUTS, PANEL_SIZES, WALL_DEFAULTS, panelPrintSize, planWall, sharpDetail, wallNames } from "../web/js/wall-piece.js";
import { artPdf } from "../web/js/print-pdf.js";
import { hangingGuidePdf } from "../web/js/wall-guide.js";
import { makeZip } from "../web/js/zip-write.js";

const VALUES = [
  "text", "shape", "font", "colour", "colours", "outside", "soft", "favourites", "target", "width-cm", "height-cm", "dpi", "cols",
  "blend", "tile-tint", "seed", "wall", "panel", "turn", "gap", "frame-edge", "format",
];
const FLAGS = ["show-photo", "bleed", "png"];

export function parseShapeArgs(argv) {
  const given = {};
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].replace(/^--/, "");
    if (FLAGS.includes(name)) given[name] = true;
    else if (VALUES.includes(name) && argv[i + 1] !== undefined) given[name] = argv[++i];
    else throw new Error(`${argv[i]} isn't an option for a shape mosaic.`);
  }
  const oneOf = (value, list, name) => {
    if (!list.includes(value)) throw new Error(`--${name} must be one of ${list.join(", ")}.`);
    return value;
  };
  const number = (name, fallback, min, max) => {
    const n = given[name] === undefined ? fallback : Number(given[name]);
    if (!(n >= min && n <= max)) throw new Error(`--${name} must be between ${min} and ${max}.`);
    return n;
  };
  const colours = given.colours?.split(",").map((c) => c.trim()) ?? [];
  if (colours.some((c) => !/^#[0-9a-f]{6}$/i.test(c))) throw new Error('--colours takes colours like "#c0392b", comma separated.');
  const choice = {
    ...SHAPE_DEFAULTS,
    kind: given.text !== undefined ? "text" : "figure",
    text: given.text ?? "",
    figure: given.shape ? oneOf(given.shape, Object.keys(FIGURES), "shape") : SHAPE_DEFAULTS.figure,
    font: given.font ?? SHAPE_DEFAULTS.font,
    mode: oneOf(given.colour ?? "natural", COLOUR_MODES, "colour"),
    outside: oneOf(given.outside ?? "white", OUTSIDES, "outside"),
    soft: given.soft ?? SHAPE_DEFAULTS.soft,
    photo: Boolean(given["show-photo"]),
  };
  if (colours.length) [choice.tint, choice.from, choice.to] = [colours[0], colours[0], colours[1] ?? colours[0]];
  return {
    choice,
    favourites: given.favourites?.split(",").map((f) => f.trim()).filter(Boolean) ?? [],
    target: given.target ? path.resolve(given.target) : "",
    sized: given["width-cm"] !== undefined || given["height-cm"] !== undefined,
    widthCm: number("width-cm", 40, 5, 300),
    heightCm: number("height-cm", 50, 5, 300),
    dpi: number("dpi", 300, 72, 600),
    cols: given.cols === undefined ? null : number("cols", 40, 8, 400),
    blend: number("blend", 0.44, 0, 0.85),
    tint: number("tile-tint", 0.45, 0, 0.8),
    seed: number("seed", 42, 0, 1e9),
    wall: given.wall ? oneOf(given.wall, LAYOUTS.map((l) => l.id), "wall") : "",
    panel: oneOf(given.panel?.toLowerCase() ?? WALL_DEFAULTS.panel, PANEL_SIZES.map((p) => p.id), "panel"),
    turn: given.turn ?? WALL_DEFAULTS.turn,
    gapCm: given.gap ?? WALL_DEFAULTS.gapCm,
    edgeCm: given["frame-edge"] ?? WALL_DEFAULTS.edgeCm,
    format: oneOf(given.format ?? "pdf", ["pdf", "jpeg", "both"], "format"),
    bleed: Boolean(given.bleed),
    png: Boolean(given.png),
  };
}

const rgba = async (image, width, height) => {
  const data = await image.resize(width, height, { fit: "fill" }).toColorspace("srgb").ensureAlpha().raw().toBuffer();
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
};

/** The main photo, cover cropped to the mosaic's shape and no larger than it needs to be. */
async function loadTarget(file, widthPx, heightPx) {
  const scale = Math.min(1, 4000 / Math.max(widthPx, heightPx));
  const [width, height] = [Math.round(widthPx * scale), Math.round(heightPx * scale)];
  const data = await sharp(file, { failOn: "none" }).rotate().resize(width, height, { fit: "cover", position: sharp.strategy.attention })
    .toColorspace("srgb").ensureAlpha().raw().toBuffer();
  return { data, width, height };
}

/** The part of the main photo under a tile of w by h pixels. */
function under(target, x0, y0, w, h, widthPx, heightPx) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const ty = Math.min(target.height - 1, Math.floor(((y0 + y + 0.5) / heightPx) * target.height));
    for (let x = 0; x < w; x++) {
      const tx = Math.min(target.width - 1, Math.floor(((x0 + x + 0.5) / widthPx) * target.width));
      const from = (ty * target.width + tx) * 4;
      out.set(target.data.subarray(from, from + 4), (y * w + x) * 4);
    }
  }
  return out;
}

/**
 * Make the files. `tiles` are the index's entries and `tilesDir` holds their
 * pictures. Returns the paths written.
 */
export async function buildShape(argv, { tiles, tilesDir, outDir, findTarget, log = console.log }) {
  const args = parseShapeArgs(argv);
  const { choice } = args;
  const font = choice.kind === "text" ? await loadFont(choice.font) : null;
  const polys = shapePolys(choice, font);
  const box = boundsOf(polys);

  let wall = null;
  let { widthCm, heightCm } = args;
  if (args.wall) {
    wall = planWall({ layout: args.wall, panel: args.panel, turn: args.turn, gapCm: args.gapCm, edgeCm: args.edgeCm }, { width: box.w, height: box.h }, args.dpi);
    ({ widthCm, heightCm } = wall);
  } else if (!args.sized && box.w > box.h * 1.05) {
    [widthCm, heightCm] = [heightCm, widthCm];
  }
  const widthPx = wall ? wall.widthPx : Math.round((widthCm / 2.54) * args.dpi);
  const heightPx = wall ? wall.heightPx : Math.round((heightCm / 2.54) * args.dpi);
  const short = widthPx <= heightPx;
  const detail = args.cols ? Math.round(short ? args.cols : (args.cols * heightPx) / widthPx) : wall ? sharpDetail(wall) : 40;
  const { cols, rows } = gridFor({ widthPx, heightPx }, detail);

  const look = makeLook(choice, polys, widthPx / heightPx);
  const stored = (await sharp(path.join(tilesDir, tiles[0].tileFile)).metadata()).width;
  const tilePx = widthPx / cols;
  const favourites = args.favourites.map((name) => {
    const t = tiles.findIndex((tile) => tile.source === name || path.basename(tile.source ?? "") === name);
    if (t < 0) throw new Error(`No indexed photo is called ${name}.`);
    return t;
  });
  const plan = planShape(look, cols, rows, allowedSizes(tilePx, widthCm / cols, stored), favourites.length);
  const { tiling, hidden } = plan;

  log("=== Building a shape mosaic ===\n");
  log(`Shape        : ${shapeName(choice)}`);
  log(`Photos       : ${tiles.length}`);
  log(`Print size   : ${widthCm.toFixed(1)} x ${heightCm.toFixed(1)} cm @ ${args.dpi} DPI (${widthPx} x ${heightPx} px)`);
  log(`Tiles        : ${tiling.count - hidden.reduce((n, h) => n + h, 0)} showing, ${(widthCm / cols).toFixed(2)} cm each, smaller along the edge\n`);

  const labs = new Float32Array(tiles.length * SIG_LENGTH);
  const side = SIG_SIDE * 4;
  for (let t = 0; t < tiles.length; t += 64) {
    await Promise.all(tiles.slice(t, t + 64).map(async (tile, k) => {
      const data = await rgba(sharp(path.join(tilesDir, tile.tileFile)), side, side);
      labs.set(signatureAt(data, side, 0, 0, side), (t + k) * SIG_LENGTH);
    }));
  }

  const target = choice.photo ? await loadTarget(findTarget(args.target), widthPx, heightPx) : null;
  let photoLabs = null;
  if (target) {
    const [w, h] = [tiling.ucols * SIG_SIDE, tiling.urows * SIG_SIDE];
    const data = await rgba(sharp(target.data, { raw: { width: target.width, height: target.height, channels: 4 } }), w, h);
    gradeTargetImageData(data);
    photoLabs = cellSignatures(tiling, data);
  }

  const groups = [...new Set(tiles.map((t) => t.group || "default"))];
  const groupIdx = Int32Array.from(tiles, (t) => groups.indexOf(t.group || "default"));
  const groupCounts = groups.map((g) => tiles.filter((t) => (t.group || "default") === g).length);
  const { assigned, uniqueUsed, maxReuse } = solveMatch({
    tilesCount: tiles.length, labs, groupIdx, groupCounts, cellLabs: shapeCellLabs(plan.inside, labs, SIG_LENGTH, photoLabs),
    totalCells: tiling.count, cols, rows, tiling, weights: plan.weights, hidden,
    pinned: plan.spots.map((cell, i) => [cell, favourites[i]]),
    options: { seed: args.seed, noTouch: true, meanOnly: !target, fairReuse: Math.max(4, Math.ceil((tiling.count / tiles.length) * 1.25)) },
  });
  log(`Matched with ${uniqueUsed} photos, up to ${maxReuse} times each.`);

  const xs = cellEdges(widthPx, tiling.ucols);
  const ys = cellEdges(heightPx, tiling.urows);
  const cache = new Map();
  const photo = (t, w, h) => {
    const key = `${t}|${w}x${h}`;
    if (!cache.has(key)) cache.set(key, rgba(sharp(path.join(tilesDir, tiles[t].tileFile)), w, h));
    return cache.get(key);
  };

  /** A window of the finished picture, as RGB. Whole tiles are finished, then cut. */
  async function render(left, top, width, height) {
    const out = Buffer.alloc(width * height * 3, 255);
    for (let i = 0; i < tiling.count; i++) {
      const s = tiling.sizes[i];
      const [x, y] = [xs[tiling.xs[i]], ys[tiling.ys[i]]];
      const [w, h] = [xs[tiling.xs[i] + s] - x, ys[tiling.ys[i] + s] - y];
      if (x >= left + width || y >= top + height || x + w <= left || y + h <= top) continue;
      // Blank tiles are only paint, so no photo is read for them.
      const pixels = hidden[i] ? new Uint8ClampedArray(w * h * 4) : new Uint8ClampedArray(await photo(assigned[i], w, h));
      if (target) finishCellData(under(target, x, y, w, h, widthPx, heightPx), pixels, w * h, args.blend, args.tint);
      paintShape(pixels, look, x, y, w, h, widthPx, heightPx);
      for (let py = Math.max(y, top); py < Math.min(y + h, top + height); py++) {
        let from = ((py - y) * w + Math.max(x, left) - x) * 4;
        let to = ((py - top) * width + Math.max(x, left) - left) * 3;
        for (let px = Math.max(x, left); px < Math.min(x + w, left + width); px++, from += 4) {
          out[to++] = pixels[from];
          out[to++] = pixels[from + 1];
          out[to++] = pixels[from + 2];
        }
      }
    }
    return sharp(out, { raw: { width, height, channels: 3 } });
  }

  fs.mkdirSync(outDir, { recursive: true });
  const jpegOf = (image) => image.withMetadata({ density: args.dpi }).jpeg({ quality: 97, chromaSubsampling: "4:4:4" }).toBuffer();
  const written = [];
  const write = (name, data) => {
    const file = path.join(outDir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    written.push(file);
    return file;
  };

  if (wall) {
    const names = wallNames(wall, { bleed: args.bleed && args.format !== "jpeg" });
    const folder = names.zip.replace(/\.zip$/, "");
    const files = [];
    const save = async (name, blob) => {
      write(path.join(folder, name), Buffer.from(await blob.arrayBuffer()));
      files.push({ name, blob });
    };
    const shrink = Math.min(1, 1800 / Math.max(widthPx, heightPx));
    const previews = [];
    for (const panel of wall.panels) {
      const image = await render(panel.x, panel.y, panel.widthPx, panel.heightPx);
      const jpeg = new Blob([await jpegOf(image.clone())], { type: "image/jpeg" });
      if (args.format !== "pdf") await save(names.jpeg(panel), jpeg);
      if (args.format !== "jpeg") {
        const title = `Mosaic wall piece, panel ${panel.number} (row ${panel.row + 1}, column ${panel.col + 1})`;
        await save(names.pdf(panel), await artPdf({ jpeg, size: panelPrintSize(panel), title, bleed: args.bleed, marks: args.bleed }));
      }
      previews.push({
        input: await image.resize(Math.round(panel.widthPx * shrink), Math.round(panel.heightPx * shrink), { fit: "fill" }).png().toBuffer(),
        left: Math.round(panel.x * shrink),
        top: Math.round(panel.y * shrink),
      });
      log(`  Panel ${panel.number} of ${wall.panels.length} done`);
    }
    const preview = await sharp({ create: { width: Math.ceil(widthPx * shrink) + 1, height: Math.ceil(heightPx * shrink) + 1, channels: 3, background: "#e6dfd2" } })
      .composite(previews).jpeg({ quality: 90 }).toBuffer();
    write("wall_preview.jpg", preview);
    await save(names.guide, await hangingGuidePdf({ wall, preview: new Blob([preview]), title: "Mosaic wall piece", names, bleed: args.bleed }));
    write(names.zip, Buffer.from(await (await makeZip(files)).arrayBuffer()));
  } else {
    const image = await render(0, 0, widthPx, heightPx);
    const stem = `mosaic_${widthCm}x${heightCm}cm_${args.dpi}dpi`;
    write(`${stem}.jpg`, await jpegOf(image.clone()));
    if (args.png) write(`${stem}.png`, await image.clone().withMetadata({ density: args.dpi }).png().toBuffer());
    write("preview_web.jpg", await image.resize({ width: 1400, height: 1400, fit: "inside" }).jpeg({ quality: 92 }).toBuffer());
  }
  log("\nDone! Generated files:");
  for (const file of written) log(`  ${path.relative(process.cwd(), file)}`);
  return { written, tiling, assigned, hidden, favourites, spots: plan.spots };
}
