#!/usr/bin/env node
/**
 * Build-it patterns from the command line: a photo as brick studs, fuse beads,
 * diamond dots or cross-stitch, with the same modules as the browser studio.
 *
 *   npm run pattern -- --target target/portrait.jpg --craft beads --boards 3x4
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import {
  CRAFTS, DITHERS, MAX_COLOURS, MIN_COLOURS, PALETTES, PATTERN_DEFAULTS, PROBE, SAMPLE, costOf, finishPattern, partsCsv, planPattern, prepareCells, probeGrid, quantise, suggestBoards,
} from "../web/js/pattern.js";
import { cmSize, money, packName, patternJpeg, patternPdf } from "../web/js/pattern-pdf.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IMAGE = /\.(jpe?g|png|webp|hei[cf]|tiff?|avif)$/i;
const VALUES = ["target", "craft", "board", "boards", "shape", "colours", "dither", "crop", "price", "title", "out"];
const LISTS = ["merge", "lock"];
const CROPS = { attention: sharp.strategy.attention, center: "centre", top: "top" };

export function parsePatternArgs(argv) {
  const given = { merge: [], lock: [] };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].replace(/^--/, "");
    if (name === "no-face-care") given.plain = true;
    else if (argv[i].startsWith("--") && VALUES.includes(name) && argv[i + 1] !== undefined) given[name] = argv[++i];
    else if (argv[i].startsWith("--") && LISTS.includes(name) && argv[i + 1] !== undefined) given[name].push(argv[++i]);
    else throw new Error(`${argv[i]} isn't an option for a pattern, or needs a value.`);
  }
  const oneOf = (name, fallback, list) => {
    const value = given[name] ?? fallback;
    if (!list.includes(value)) throw new Error(`--${name} must be one of ${list.join(", ")}.`);
    return value;
  };
  const craft = oneOf("craft", PATTERN_DEFAULTS.craft, Object.keys(CRAFTS));
  const colour = (name) => {
    const found = PALETTES[craft].find((c) => c.name.toLowerCase() === name.trim().normalize("NFC").toLowerCase());
    if (!found) throw new Error(`There is no "${name.trim()}" in the ${craft} colours. The parts list has the names.`);
    return found.name;
  };
  const boards = given.boards === undefined ? null : /^(\d+)x(\d+)$/i.exec(given.boards);
  if (given.boards !== undefined && !boards) throw new Error("--boards is across x down, like 3x4.");
  const colours = Number(given.colours ?? PATTERN_DEFAULTS.colours);
  if (!Number.isInteger(colours) || colours < MIN_COLOURS || colours > MAX_COLOURS) throw new Error(`--colours must be ${MIN_COLOURS} to ${MAX_COLOURS}.`);
  const price = Number(given.price ?? CRAFTS[craft].price);
  if (!(price >= 0 && price <= 1000)) throw new Error("--price is NZ dollars for one piece, like 0.08.");
  const locked = given.lock.map(colour);
  const merges = given.merge.map((pair) => {
    const [from, to, more] = pair.split("=");
    if (!from || !to || more !== undefined) throw new Error('--merge is two colours, like "Espresso=Ink black".');
    return { from: colour(from), to: colour(to) };
  });
  const stuck = merges.find((m) => locked.includes(m.from));
  if (stuck) throw new Error(`${stuck.from} is locked, so it can't be merged away.`);
  return {
    choice: {
      craft, board: oneOf("board", CRAFTS[craft].sizes[0].id, CRAFTS[craft].sizes.map((s) => s.id)), shape: oneOf("shape", CRAFTS[craft].shapes[0], CRAFTS[craft].shapes),
      across: boards && Number(boards[1]), down: boards && Number(boards[2]), colours, locked,
      dither: oneOf("dither", PATTERN_DEFAULTS.dither, Object.keys(DITHERS)), faceCare: !given.plain,
    },
    merges, price, crop: CROPS[oneOf("crop", "attention", Object.keys(CROPS))], title: given.title?.trim() || "My pattern",
    target: given.target ? path.resolve(given.target) : "", out: given.out ? path.resolve(given.out) : path.join(ROOT, "output"),
  };
}

function findTarget(given) {
  if (given) {
    if (!fs.existsSync(given)) throw new Error(`There is no photo at ${given}.`);
    return given;
  }
  const dir = path.join(ROOT, "target");
  const first = fs.existsSync(dir) && fs.readdirSync(dir).filter((f) => !f.startsWith(".") && IMAGE.test(f)).sort()[0];
  if (!first) throw new Error("Put a photo in target/, or name one with --target.");
  return path.join(dir, first);
}

export async function buildPattern(argv, { log = console.log } = {}) {
  const { choice, merges, price, crop, title, target, out } = parsePatternArgs(argv);
  const file = findTarget(target);
  const { autoOrient } = await sharp(file, { failOn: "none" }).metadata();
  if (!choice.across) Object.assign(choice, suggestBoards(choice.craft, choice.board, autoOrient.width / autoOrient.height));
  const plan = planPattern(choice);

  const { cols, rows } = plan;
  const grid = probeGrid(cols, rows);
  // Crop once, so both readings see exactly the same part of the photo.
  const cropped = await sharp(file, { failOn: "none" }).rotate().flatten({ background: "#ffffff" })
    .resize(cols * PROBE, rows * PROBE, { fit: "cover", position: crop }).toColorspace("srgb").png().toBuffer();
  const pixels = async (width, height) => {
    const data = await sharp(cropped).resize(width, height, { fit: "fill" }).ensureAlpha().raw().toBuffer();
    return new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
  };
  const probe = { ...grid, data: await pixels(grid.cols * PROBE, grid.rows * PROBE) };
  const prepared = prepareCells(await pixels(cols * SAMPLE, rows * SAMPLE), cols, rows, probe);
  const pattern = finishPattern(plan, quantise(prepared, choice), merges);

  const c = CRAFTS[plan.craft];
  const { pieces, dollars } = costOf(pattern, price);
  log(`${c.label}: ${cols} x ${rows} = ${plan.pieces} ${c.pieces} in ${pattern.colours.length} colours`);
  log(`Finished size : ${cmSize(plan.widthCm)} x ${cmSize(plan.heightCm)} cm, ${plan.across} x ${plan.down} ${c.boards}`);
  log(`Rough cost    : ${money(dollars)} for ${pieces} ${c.pieces} with 5% spare, ${c.boards} extra`);

  fs.mkdirSync(out, { recursive: true });
  const base = path.join(out, packName(title, plan.craft));
  const bytes = async (blob) => Buffer.from(await blob.arrayBuffer());
  const files = [
    [`${base}.pdf`, await bytes(await patternPdf(pattern, { title, price }))],
    [`${base}_parts.csv`, partsCsv(pattern)],
    [`${base}.jpg`, await bytes(patternJpeg(pattern, 2400, 92))],
  ];
  for (const [name, data] of files) {
    fs.writeFileSync(name, data);
    log(`Wrote ${name}`);
  }
  return { pattern, files: files.map(([name]) => name) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  buildPattern(process.argv.slice(2)).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
