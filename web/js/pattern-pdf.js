/**
 * The instruction pack: a cover, the parts list, then one page per plate, board
 * or section. No DOM, so the worker, the command line and the tests share it.
 */
import { MM, Content, createPdf, fitText, num, wrapText } from "./pdf.js";
import { createJpegEncoder } from "./jpeg-encoder.js";
import { ddmmyyyy } from "./print-pdf.js";
import { CRAFTS, boardAt, costOf } from "./pattern.js";
import { paintPattern, pieceSize } from "./pattern-paint.js";

const A4 = { width: 210 * MM, height: 297 * MM };
const EDGE = 14 * MM;
const WIDTH = A4.width - EDGE * 2;
export const PARTS_PER_PAGE = 34;

const whole = (n) => n.toLocaleString("en-NZ");
export const money = (n) => `NZ$${n.toLocaleString("en-NZ", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const cmSize = (n) => String(Math.round(n * 10) / 10);
const plural = (n, one, many) => `${whole(n)} ${n === 1 ? one : many}`;
const capital = (s) => s[0].toUpperCase() + s.slice(1);

/** Pages in the pack: the cover, the parts list, and one per board. */
export const packPages = ({ colours, boards }) => 1 + Math.ceil(colours.length / PARTS_PER_PAGE) + boards;

/** A safe file name from the pack's title; macrons lose their bar, not their letter. */
export function packName(title, craft) {
  const plain = title.normalize("NFD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase().slice(0, 40);
  return `${plain || "my-pattern"}_${CRAFTS[craft].file}-pattern`;
}

const paint = (page, rgb) => page.raw(`${rgb.map((v) => num(v / 255)).join(" ")} rg`);
/** Half way to white: a black symbol reads on every colour, in colour or grey. */
export const tint = (rgb) => rgb.map((v) => Math.round(v + (255 - v) * 0.5));

/** A colour with its symbol, as it looks on the build pages, beside its true colour. */
function key(page, { rgb, symbol }, x, y, size) {
  paint(page, tint(rgb)).rect(x, y, size, size);
  paint(page, rgb).rect(x + size, y, size, size);
  page.stroke(0.35, 0.4).rect(x, y, size * 2, size, "S");
  page.text(symbol, x + size / 2, y + size * 0.24, size * 0.72, { bold: true, align: "center" });
}

/** The whole picture with its boards numbered; `here` is filled in. */
function map(page, image, pattern, x, top, w, h, here = -1) {
  const { across, down } = pattern;
  page.image(image, x, top - h, w, h);
  const [bw, bh] = [w / across, h / down];
  if (here >= 0) {
    // Fade everything, then show this board's own part again.
    page.opacity(0.65).fill(1).rect(x, top - h, w, h).opacity(1);
    const [hx, hy] = [x + (here % across) * bw, top - (Math.floor(here / across) + 1) * bh];
    page.save().clip(hx, hy, bw, bh).image(image, x, top - h, w, h).restore();
  }
  page.stroke(here >= 0 ? 0.45 : 1, 0.5);
  for (let c = 1; c < across; c++) page.line(x + c * bw, top - h, x + c * bw, top);
  for (let r = 1; r < down; r++) page.line(x, top - r * bh, x + w, top - r * bh);
  page.stroke(0.3, 0.6).rect(x, top - h, w, h, "S");
  const size = Math.min(13, bh * 0.55, bw * 0.5);
  for (let n = 0; n < across * down; n++) {
    const [mx, my] = [x + ((n % across) + 0.5) * bw, top - (Math.floor(n / across) + 0.5) * bh];
    if (here >= 0 && n !== here) continue;
    if (here < 0) {
      page.fill(1).rect(mx - size * 0.72, my - size * 0.62, size * 1.44, size * 1.24);
      page.text(String(n + 1), mx, my - size * 0.35, size, { bold: true, align: "center" });
    }
  }
  if (here >= 0) {
    const [hx, hy] = [x + (here % across) * bw, top - (Math.floor(here / across) + 1) * bh];
    page.stroke(1, 3).rect(hx, hy, bw, bh, "S");
    page.stroke(0, 1.6).rect(hx, hy, bw, bh, "S");
  }
}

function footer(page, title, number, pages) {
  page.text(fitText(title, WIDTH * 0.7, 8), EDGE, EDGE - 12, 8, { gray: 0.4 });
  page.text(`Page ${number} of ${pages}`, EDGE + WIDTH, EDGE - 12, 8, { gray: 0.4, align: "right" });
}

function coverPage(image, pattern, { title, price, date }) {
  const craft = CRAFTS[pattern.craft];
  const page = new Content();
  let y = A4.height - EDGE - 22;
  page.text(fitText(title, WIDTH, 26, true), EDGE, y, 26, { bold: true });
  y -= 17;
  page.text(`${craft.label} pattern · made ${ddmmyyyy(date)}`, EDGE, y, 11, { gray: 0.35 });
  y -= 14;

  const scale = Math.min(WIDTH / image.width, (158 * MM) / image.height);
  const [w, h] = [image.width * scale, image.height * scale];
  page.image(image, EDGE + (WIDTH - w) / 2, y - h, w, h);
  page.stroke(0.6, 0.5).rect(EDGE + (WIDTH - w) / 2, y - h, w, h, "S");
  y -= h + 22;

  const column = WIDTH / 2 + 4 * MM;
  const top = y;
  const fact = (label, text) => {
    page.text(label, EDGE, y, 8, { bold: true, gray: 0.4 });
    y -= 13;
    for (const line of wrapText(text, column - 8 * MM, 11)) {
      page.text(line, EDGE, y, 11);
      y -= 13;
    }
    y -= 5;
  };
  const total = pattern.colours.reduce((n, c) => n + c.count, 0);
  const { pieces, dollars } = costOf(pattern, price);
  fact("FINISHED SIZE", `${cmSize(pattern.widthCm)} × ${cmSize(pattern.heightCm)} cm`);
  fact("PIECES", `${whole(total)} ${craft.pieces} (${pattern.cols} × ${pattern.rows}) in ${pattern.colours.length} colours`);
  fact(craft.boards.toUpperCase(), `${pattern.across} across, ${pattern.down} down: ${plural(pattern.boards, craft.board, craft.boards)}, ${pattern.boardLabel}`);
  if (price > 0) fact("ROUGH COST", `${money(dollars)} for ${whole(pieces)} ${craft.pieces}, 5% spare included. ${capital(craft.boards)} are extra.`);

  // How to go about it, on the right.
  let ty = top;
  page.text("HOW TO BUILD IT", EDGE + column, ty, 8, { bold: true, gray: 0.4 });
  ty -= 1;
  craft.steps.forEach((step, i) => {
    ty -= 4;
    wrapText(step, WIDTH - column - 12, 9.5).forEach((line, n) => {
      ty -= 12;
      if (!n) page.text(`${i + 1}`, EDGE + column, ty, 9.5, { bold: true });
      page.text(line, EDGE + column + 12, ty, 9.5);
    });
  });
  return page;
}

function partsPages(image, pattern) {
  const craft = CRAFTS[pattern.craft];
  const stitch = pattern.craft === "stitch";
  const pages = [];
  const right = EDGE + WIDTH;
  const at = { name: EDGE + 42, hex: EDGE + 178, rgb: EDGE + 232, count: right - (stitch ? 118 : 72), spare: right - (stitch ? 50 : 0), skeins: right };
  for (let from = 0; from < pattern.colours.length; from += PARTS_PER_PAGE) {
    const page = new Content();
    let y = A4.height - EDGE - 18;
    page.text(from ? "Parts list, continued" : "Parts list", EDGE, y, 20, { bold: true });
    y -= 15;
    page.text(`Match the colours to a shop's by eye, or by their sRGB numbers. “To get” has 5% over for lost ${stitch ? "thread" : "pieces"}.`, EDGE, y, 9, { gray: 0.35 });
    y -= 22;
    const head = (text, x, align = "left") => page.text(text, x, y, 8, { bold: true, gray: 0.35, align });
    head("Symbol, colour", EDGE);
    head("sRGB", at.hex);
    head("Red, green, blue", at.rgb);
    head(capital(craft.pieces), at.count, "right");
    head("To get", at.spare, "right");
    if (stitch) head("Skeins", at.skeins, "right");
    y -= 6;
    const line = (width) => page.stroke(0.6, width).line(EDGE, y, right, y);
    line(0.8);
    for (const c of pattern.colours.slice(from, from + PARTS_PER_PAGE)) {
      y -= 18.6;
      key(page, c, EDGE, y + 3, 13);
      page.text(c.name, at.name, y + 6, 11);
      page.text(c.hex, at.hex, y + 6, 9.5, { gray: 0.3 });
      page.text(c.rgb.join(", "), at.rgb, y + 6, 9.5, { gray: 0.3 });
      page.text(whole(c.count), at.count, y + 6, 11, { align: "right" });
      page.text(whole(c.spare), at.spare, y + 6, 11, { bold: true, align: "right" });
      if (stitch) page.text(String(c.skeins), at.skeins, y + 6, 11, { align: "right" });
      line(0.25);
    }
    if (from + PARTS_PER_PAGE >= pattern.colours.length) {
      y -= 18;
      const sum = (k) => pattern.colours.reduce((n, c) => n + c[k], 0);
      page.text(`${plural(pattern.colours.length, "colour", "colours")} in all`, EDGE, y + 4, 11, { bold: true });
      page.text(whole(sum("count")), at.count, y + 4, 11, { bold: true, align: "right" });
      page.text(whole(sum("spare")), at.spare, y + 4, 11, { bold: true, align: "right" });
      if (stitch) page.text(String(sum("skeins")), at.skeins, y + 4, 11, { bold: true, align: "right" });
      // Where each board goes, if the list leaves room for it.
      const room = y - 34 - EDGE;
      if (room > 45 * MM) {
        const k = Math.min((WIDTH * 0.6) / image.width, Math.min(room, 95 * MM) / image.height);
        page.text(`Where each ${craft.board} goes`, EDGE, y - 22, 11, { bold: true });
        map(page, image, pattern, EDGE, y - 30, image.width * k, image.height * k);
      }
    }
    pages.push(page);
  }
  return pages;
}

function buildPage(image, pattern, n) {
  const craft = CRAFTS[pattern.craft];
  const { boardCols, boardRows } = pattern;
  const board = boardAt(pattern, n);
  const page = new Content();
  const top = A4.height - EDGE;

  // The map, top right.
  const k = Math.min((44 * MM) / image.width, (31 * MM) / image.height);
  const [mw, mh] = [image.width * k, image.height * k];
  page.text("You are here", EDGE + WIDTH - mw / 2, top - 7, 8, { bold: true, align: "center" });
  map(page, image, pattern, EDGE + WIDTH - mw, top - 11, mw, mh, n);

  page.text(`${capital(craft.board)} ${board.number} of ${pattern.boards}`, EDGE, top - 20, 22, { bold: true });
  page.text(`${capital(craft.board)} ${board.col + 1} from the left, ${board.row + 1} from the top`, EDGE, top - 37, 11);
  const span = (from, size) => `${from + 1} to ${from + size}`;
  page.text(`Columns ${span(board.firstCol, boardCols)} and rows ${span(board.firstRow, boardRows)} of the whole picture`, EDGE, top - 52, 9.5, { gray: 0.35 });
  page.text(`${whole(board.cells.length)} ${craft.pieces} in ${plural(board.colours.length, "colour", "colours")}`, EDGE, top - 66, 9.5, { gray: 0.35 });

  // The grid, with its numbers on all four sides.
  const gridTop = top - 11 - 31 * MM - 20;
  const margin = 15;
  const cell = Math.min((WIDTH - margin * 2) / boardCols, (172 * MM) / boardRows, 11 * MM);
  const [w, h] = [cell * boardCols, cell * boardRows];
  const x0 = EDGE + (WIDTH - w) / 2;
  const tints = new Map(pattern.colours.map((c) => [c.index, tint(c.rgb)]));
  const symbols = new Map(pattern.colours.map((c) => [c.index, c.symbol]));
  for (let r = 0; r < boardRows; r++) {
    const y = gridTop - (r + 1) * cell;
    for (let c = 0; c < boardCols; ) {
      const colour = board.cells[r * boardCols + c];
      let end = c + 1;
      while (end < boardCols && board.cells[r * boardCols + end] === colour) end++;
      paint(page, tints.get(colour)).rect(x0 + c * cell, y, (end - c) * cell, cell);
      c = end;
    }
  }
  const size = Math.min(cell * 0.7, 15);
  for (let r = 0; r < boardRows; r++) {
    for (let c = 0; c < boardCols; c++) {
      page.text(symbols.get(board.cells[r * boardCols + c]), x0 + (c + 0.5) * cell, gridTop - (r + 0.5) * cell - size * 0.35, size, { bold: true, align: "center" });
    }
  }
  const [light, heavy] = craft.lines;
  const first = craft.whole ? [board.firstCol, board.firstRow] : [0, 0];
  const rule = (at) => (at % heavy === 0 ? page.stroke(0, 1.1) : at % light === 0 ? page.stroke(0.15, 0.6) : page.stroke(0.5, 0.2));
  // Thin lines first, so no thin one crosses over a heavy one.
  for (const pass of [(v) => v % light, (v) => v % light === 0 && v % heavy, (v) => v % heavy === 0]) {
    for (let c = 0; c <= boardCols; c++) if (pass(first[0] + c)) rule(first[0] + c).line(x0 + c * cell, gridTop - h, x0 + c * cell, gridTop);
    for (let r = 0; r <= boardRows; r++) if (pass(first[1] + r)) rule(first[1] + r).line(x0, gridTop - r * cell, x0 + w, gridTop - r * cell);
  }
  page.stroke(0, 1.4).rect(x0, gridTop - h, w, h, "S");
  const small = Math.min(8, cell * 0.52);
  const number = (i, origin, x, y, align) => page.text(String(origin + i + 1), x, y, small, { bold: (origin + i + 1) % light === 0, gray: 0.2, align });
  for (let c = 0; c < boardCols; c++) {
    const x = x0 + (c + 0.5) * cell;
    number(c, first[0], x, gridTop + 4, "center");
    number(c, first[0], x, gridTop - h - small - 2, "center");
  }
  for (let r = 0; r < boardRows; r++) {
    const y = gridTop - (r + 0.5) * cell - small * 0.35;
    number(r, first[1], x0 - 4, y, "right");
    number(r, first[1], x0 + w + 4, y, "left");
  }

  // What this page needs.
  const legendTop = gridTop - h - small - 20;
  page.text(`For this ${craft.board}`, EDGE, legendTop, 10, { bold: true });
  const perColumn = Math.max(10, Math.ceil(board.colours.length / 4));
  const step = Math.min(14.5, (legendTop - EDGE - 12) / perColumn);
  board.colours.forEach((c, i) => {
    const x = EDGE + Math.floor(i / perColumn) * (WIDTH / 4);
    const y = legendTop - 6 - ((i % perColumn) + 1) * step;
    key(page, c, x, y, step * 0.76);
    const textX = x + step * 1.52 + 5;
    const count = whole(c.count);
    page.text(count, textX, y + 2.2, 8.5, { bold: true });
    page.text(fitText(c.name, WIDTH / 4 - step * 1.52 - 36, 8.5), textX + 27, y + 2.2, 8.5);
  });
  return page;
}

/**
 * @param {ReturnType<import("./pattern.js").finishPattern>} pattern
 * @param {{title:string, price?:number, date?:Date, onProgress?:(done:number,total:number)=>void}} o
 * @returns {Promise<Blob>}
 */
export async function patternPdf(pattern, { title, price = 0, date = new Date(), onProgress } = {}) {
  const pdf = createPdf({ title: `${title}: ${CRAFTS[pattern.craft].label} pattern`, date });
  const image = await pdf.jpeg(patternJpeg(pattern, 1700));
  const total = packPages(pattern);
  let done = 0;
  const add = (page) => {
    footer(page, title, ++done, total);
    pdf.page({ ...A4, content: page });
    onProgress?.(done, total);
  };
  add(coverPage(image, pattern, { title, price, date }));
  partsPages(image, pattern).forEach(add);
  for (let n = 0; n < pattern.boards; n++) add(buildPage(image, pattern, n));
  return pdf.finish();
}

/** The finished picture as a JPEG, about `longSide` pixels long. */
export function patternJpeg(pattern, longSide, quality = 90) {
  const { data, width, height } = paintPattern(pattern, pieceSize(pattern, longSide));
  const encoder = createJpegEncoder({ width, height, quality, dpi: 300 });
  encoder.write(data);
  return new Blob(encoder.finish(), { type: "image/jpeg" });
}
