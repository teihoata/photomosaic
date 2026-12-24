/**
 * The print shop files: the print itself at its exact size, a one-page print
 * guide, and a photo key. No DOM, so Node can build and check them.
 */
import { MM, Content, createPdf, fitText, textWidth, wrapText } from "./pdf.js";
import { columnName, photoIndex, sections } from "./photo-key.js";

export const BLEED_MM = 3;
const MARK_GAP_MM = 3; // marks start clear of the bleed
const MARK_MM = 5;
/** Pixel sizes have no paper size, so print them at this. */
export const SCREEN_PRINT_DPI = 300;

const A4 = { width: 210 * MM, height: 297 * MM };
const EDGE = 15 * MM;

/** The finished print in millimetres, and the detail the image really has at that size. */
export function printDimensions({ widthPx, heightPx, widthCm, heightCm }) {
  const nominal = !widthCm;
  const widthMm = nominal ? (widthPx / SCREEN_PRINT_DPI) * 25.4 : widthCm * 10;
  const heightMm = nominal ? (heightPx / SCREEN_PRINT_DPI) * 25.4 : heightCm * 10;
  return { widthMm, heightMm, dpi: Math.round(widthPx / (widthMm / 25.4)), nominal };
}

export function pdfNames(filename, { bleed = false } = {}) {
  const base = filename.replace(/\.jpg$/i, "");
  return {
    print: `${base}_print${bleed ? "_bleed" : ""}.pdf`,
    guide: `${base}_print-guide.pdf`,
    key: `${base}_photo-key.pdf`,
  };
}

const cm = (mm) => String(Math.round(mm) / 10);
const inches = (mm) => (mm / 25.4).toFixed(1);
export const ddmmyyyy = (d) =>
  [d.getDate(), d.getMonth() + 1, d.getFullYear()].map((n) => String(n).padStart(2, "0")).join("/");

/** Trim, bleed and page rectangles in points. */
export function artBoxes({ widthMm, heightMm }, { bleed = false, marks = false } = {}) {
  const b = bleed ? BLEED_MM * MM : 0;
  const margin = marks ? (MARK_GAP_MM + MARK_MM) * MM : b;
  const w = widthMm * MM;
  const h = heightMm * MM;
  return {
    width: w + margin * 2,
    height: h + margin * 2,
    margin,
    trim: [margin, margin, margin + w, margin + h],
    bleed: [margin - b, margin - b, margin + w + b, margin + h + b],
  };
}

/** One page: the mosaic at exact size. No text, so there are no fonts to embed. */
export async function artPdf({ jpeg, size, title, bleed = false, marks = false, date }) {
  const dims = printDimensions(size);
  const boxes = artBoxes(dims, { bleed, marks });
  const pdf = createPdf({ title, subject: `${cm(dims.widthMm)} × ${cm(dims.heightMm)} cm`, date });
  const image = await pdf.jpeg(jpeg);
  const page = new Content();
  const [x0, y0, x1, y1] = boxes.trim;
  const [w, h] = [x1 - x0, y1 - y0];
  if (bleed) {
    // The bleed is the picture's own edge mirrored outwards, so nothing inside
    // the cut line is stretched or lost.
    const [bx0, by0, bx1, by1] = boxes.bleed;
    page.save().clip(bx0, by0, bx1 - bx0, by1 - by0);
    const across = [[x0, -w], [x0, w], [x0 + 2 * w, -w]];
    const up = [[y0, -h], [y0, h], [y0 + 2 * h, -h]];
    for (const [x, iw] of across) for (const [y, ih] of up) page.image(image, x, y, iw, ih);
    page.restore();
  } else {
    page.image(image, x0, y0, w, h);
  }
  if (marks) {
    const gap = MARK_GAP_MM * MM;
    const len = MARK_MM * MM;
    page.raw("1 1 1 1 K 0.25 w");
    for (const [y, x] of [[y0, x0], [y0, x1], [y1, x0], [y1, x1]]) {
      const dx = x === x0 ? -1 : 1;
      const dy = y === y0 ? -1 : 1;
      page.line(x + dx * gap, y, x + dx * (gap + len), y);
      page.line(x, y + dy * gap, x, y + dy * (gap + len));
    }
  }
  pdf.page({ ...boxes, content: page });
  return pdf.finish();
}

// --- Print guide -----------------------------------------------------------
const same = (a, b) => Math.abs(a - b) < 1;

/** The frame this print goes in. */
export function frameFor({ widthMm, heightMm }) {
  const short = Math.min(widthMm, heightMm);
  const long = Math.max(widthMm, heightMm);
  const is = (s, l) => same(short, s) && same(long, l);
  if (is(400, 500)) return "A 40 × 50 cm frame. The 42.4 × 52.4 × 3 cm frame (outside size) fits it.";
  if (is(210, 297)) return "Any A4 frame (21 × 29.7 cm).";
  if (is(297, 420)) return "Any A3 frame (29.7 × 42 cm).";
  if (is(406.4, 508)) return "A 16 × 20 in frame.";
  if (is(300, 300)) return "A 30 × 30 cm square frame.";
  return `A frame with a ${cm(widthMm)} × ${cm(heightMm)} cm opening. A framer can make one if no shop has that size.`;
}

export function paperFor({ widthMm, heightMm, nominal }) {
  const long = Math.max(widthMm, heightMm);
  if (nominal || long <= 310) return "Lustre (satin) photo paper from a photo lab. It shows detail and hides fingerprints.";
  if (long <= 610) return "Lustre or matte photo paper, 250 gsm or heavier. Choose matte if it will hang behind glass near a window.";
  return "Matte poster or fine art paper, 200 gsm or heavier. Matte avoids glare on a large print.";
}

export async function guidePdf({ preview, size, title, bleed = false, marks = false, printName, date = new Date() }) {
  const dims = printDimensions(size);
  const boxes = artBoxes(dims, { bleed, marks });
  const pdf = createPdf({ title: `Print guide: ${title}`, date });
  const image = await pdf.jpeg(preview);
  const page = new Content();
  const width = A4.width - EDGE * 2;
  let y = A4.height - EDGE;

  const line = (text, size_, opts = {}, x = EDGE) => {
    y -= size_ * 1.3;
    page.text(text, x, y, size_, opts);
  };
  const paragraph = (text, size_, x = EDGE, w = width, opts = {}) => {
    for (const l of wrapText(text, w, size_, opts.bold)) line(l, size_, opts, x);
  };

  line("Print guide", 22, { bold: true });
  line(fitText(title, width, 12), 12, { gray: 0.35 });
  y -= 10;

  // Facts on the left, a small picture on the right.
  const top = y;
  const thumbMax = { w: 55 * MM, h: 65 * MM };
  const scale = Math.min(thumbMax.w / image.width, thumbMax.h / image.height);
  const [tw, th] = [image.width * scale, image.height * scale];
  page.image(image, A4.width - EDGE - tw, top - th, tw, th);
  const factWidth = width - thumbMax.w - 8 * MM;
  const fact = (label, text) => {
    y -= 4;
    line(label, 9, { bold: true, gray: 0.4 });
    paragraph(text, 11, EDGE, factWidth);
  };
  fact("PRINT SIZE", `${cm(dims.widthMm)} × ${cm(dims.heightMm)} cm  (${inches(dims.widthMm)} × ${inches(dims.heightMm)} in)`);
  fact(
    "DETAIL",
    `${dims.dpi} DPI · ${size.widthPx} × ${size.heightPx} px · sRGB` +
      (dims.nominal ? `. This is a screen size; the print size assumes ${SCREEN_PRINT_DPI} DPI.` : dims.dpi < 150 ? ". Fine detail will look soft up close." : dims.dpi < 250 ? ". Sharp at normal viewing distance." : ".")
  );
  fact(
    "PRINT FILE",
    `${printName}: one page, ${cm(boxes.width / MM)} × ${cm(boxes.height / MM)} cm` +
      (bleed ? ` including ${BLEED_MM} mm bleed${marks ? " and crop marks" : ""}.` : ", exactly the print size.")
  );
  fact("FRAME", frameFor(dims));
  fact("PAPER", paperFor(dims));
  y = Math.min(y, top - th) - 16;

  line("Ordering checklist", 14, { bold: true });
  y -= 4;
  const checks = [
    `Send the print file (${printName}), not this guide or the photo key.`,
    `Order a ${cm(dims.widthMm)} × ${cm(dims.heightMm)} cm print (${dims.widthMm > dims.heightMm ? "landscape" : dims.widthMm < dims.heightMm ? "portrait" : "square"}).`,
    bleed
      ? `Say the file has ${BLEED_MM} mm bleed${marks ? " and crop marks" : ""}. Ask them to trim on the ${marks ? "marks" : "trim box"} to ${cm(dims.widthMm)} × ${cm(dims.heightMm)} cm.`
      : "Print at actual size (100%). Not “fit to page” or “fill”, and no cropping.",
    "Turn off auto-enhance, auto-correction and sharpening.",
    "Choose the paper above, without a white border added by the lab.",
    "Check the preview on their order page: nothing important cut off, and the right way round.",
    "If the lab only takes JPEG, send the JPEG print file from the same download list instead (it has no bleed).",
    "For a large or costly print, ask for a small test print or a proof first.",
  ];
  for (const check of checks) {
    y -= 5;
    page.stroke(0, 0.8).rect(EDGE, y - 12, 9, 9, "S");
    paragraph(check, 11, EDGE + 18, width - 18);
  }
  page.text(`Made with Mosaic on ${ddmmyyyy(date)}`, EDGE, EDGE - 10, 8, { gray: 0.5 });

  pdf.page({ ...A4, content: page });
  return pdf.finish();
}

// --- Photo key -------------------------------------------------------------
/** Draw part of the mosaic (usual cells) into a rectangle, cropping the whole-page preview. */
function drawRegion(page, image, inner, { cols, rows }, { c0, c1, r0, r1 }, box) {
  const fx = inner.x + (inner.w * c0) / cols;
  const fy = inner.y + (inner.h * r0) / rows;
  const iw = box.w / ((inner.w * (c1 - c0)) / cols);
  const ih = box.h / ((inner.h * (r1 - r0)) / rows);
  page.save().clip(box.x, box.y, box.w, box.h);
  page.image(image, box.x - fx * iw, box.y + box.h + fy * ih - ih, iw, ih);
  page.restore();
}

/** The largest box of the region's shape inside the page margins, below the heading. */
function mapBox(aspect) {
  const left = EDGE + 8 * MM;
  const maxW = A4.width - left - EDGE;
  const top = A4.height - EDGE - 24 * MM;
  const maxH = top - EDGE - 6 * MM;
  const w = Math.min(maxW, maxH * aspect);
  const h = w / aspect;
  return { x: left + (maxW - w) / 2, y: top - h, w, h };
}

/** Letters along the top and numbers down the side, thinned out if they would collide. */
function gridLabels(page, box, { c0, c1, r0, r1 }) {
  const cw = box.w / (c1 - c0);
  const ch = box.h / (r1 - r0);
  const widest = textWidth(columnName(c1 - 1), 8, true) + 3;
  const stepC = Math.max(1, Math.ceil(widest / cw));
  const stepR = Math.max(1, Math.ceil(10 / ch));
  for (let c = c0; c < c1; c += stepC) page.text(columnName(c), box.x + (c - c0 + 0.5) * cw, box.y + box.h + 4, 8, { bold: true, align: "center" });
  for (let r = r0; r < r1; r += stepR) page.text(String(r + 1), box.x - 4, box.y + box.h - (r - r0 + 0.5) * ch - 2.8, 8, { bold: true, align: "right" });
}

function heading(page, title, sub) {
  page.text(title, EDGE, A4.height - EDGE - 14, 16, { bold: true });
  page.text(sub, EDGE, A4.height - EDGE - 30, 10, { gray: 0.35 });
}

const regionAspect = (inner, image, grid, { c0, c1, r0, r1 }) =>
  (inner.w * image.width * ((c1 - c0) / grid.cols)) / (inner.h * image.height * ((r1 - r0) / grid.rows));

const photoName = (tile) => (tile.album ? `From the album “${tile.group}”` : tile.name || "Photo");

/**
 * @param {object} o
 * @param {Blob} o.preview JPEG of the whole page, any size
 * @param {{x:number,y:number,w:number,h:number}} o.inner where the mosaic sits on it, as fractions
 * @param {{blob:Blob,name?:string,album?:boolean,group?:string}[]} o.tiles
 * @param {(done:number,total:number)=>Promise<void>|void} [o.onProgress] may throw to cancel
 */
export async function keyPdf({ preview, inner, tiles, tiling, assigned, hidden = null, title, date = new Date(), onProgress }) {
  const pdf = createPdf({ title: `Photo key: ${title}`, date });
  const image = await pdf.jpeg(preview);
  const { cols, rows, per, xs, ys, sizes } = tiling;
  const grid = { cols, rows };
  const whole = { c0: 0, c1: cols, r0: 0, r1: rows };
  const { photos, numberAt } = photoIndex(tiling, assigned, hidden);
  const maps = sections(cols, rows);

  // Overview: the whole mosaic with the grid, and which map page covers what.
  {
    const page = new Content();
    heading(page, "Photo key", fitText(`${title} · ${photos.length} photos in ${numberAt.reduce((n, p) => n + (p > 0), 0)} places`, A4.width - EDGE * 2, 10));
    const box = mapBox(regionAspect(inner, image, grid, whole));
    drawRegion(page, image, inner, grid, whole, box);
    page.stroke(1, 0.25);
    for (let c = 0; c <= cols; c++) page.line(box.x + (box.w * c) / cols, box.y, box.x + (box.w * c) / cols, box.y + box.h);
    for (let r = 0; r <= rows; r++) page.line(box.x, box.y + (box.h * r) / rows, box.x + box.w, box.y + (box.h * r) / rows);
    gridLabels(page, box, whole);
    if (maps.length > 1) {
      maps.forEach((m, n) => {
        const x = box.x + (box.w * m.c0) / cols;
        const w = (box.w * (m.c1 - m.c0)) / cols;
        const h = (box.h * (m.r1 - m.r0)) / rows;
        const y = box.y + box.h - (box.h * m.r0) / rows - h;
        page.stroke(0, 1.5).rect(x, y, w, h, "S");
        page.fill(1).rect(x + w / 2 - 16, y + h / 2 - 7, 32, 14);
        page.text(`Map ${n + 1}`, x + w / 2, y + h / 2 - 3, 9, { bold: true, align: "center" });
      });
    }
    page.text("Find your photo in the list at the back, then look up its squares on these maps.", EDGE, EDGE - 6, 9, { gray: 0.35 });
    pdf.page({ ...A4, content: page });
  }

  // Maps: each tile outlined as it was laid, with its photo's number.
  maps.forEach((m, n) => {
    const page = new Content();
    heading(
      page,
      `Map ${n + 1} of ${maps.length}`,
      `Columns ${columnName(m.c0)} to ${columnName(m.c1 - 1)}, rows ${m.r0 + 1} to ${m.r1}. Numbers match the photo list.`
    );
    const box = mapBox(regionAspect(inner, image, grid, m));
    drawRegion(page, image, inner, grid, m, box);
    const cw = box.w / (m.c1 - m.c0);
    const ch = box.h / (m.r1 - m.r0);
    page.save().clip(box.x, box.y, box.w, box.h);
    for (let i = 0; i < tiling.count; i++) {
      const [c, r, s] = [xs[i] / per, ys[i] / per, sizes[i] / per];
      if (c + s <= m.c0 || c >= m.c1 || r + s <= m.r0 || r >= m.r1) continue;
      const x = box.x + (c - m.c0) * cw;
      const y = box.y + box.h - (r - m.r0 + s) * ch;
      page.stroke(1, 0.5).rect(x, y, s * cw, s * ch, "S");
      const label = String(numberAt[i]);
      const fontSize = Math.min(7, (s * cw - 2) / Math.max(1, textWidth(label, 1, true)));
      const lw = textWidth(label, fontSize, true) + 2;
      // A tile cut by the edge of the map still shows its number.
      const lx = Math.max(x, box.x);
      const ly = Math.max(y, box.y);
      page.fill(1).rect(lx + 0.5, ly + 0.5, lw, fontSize + 0.5);
      page.text(label, lx + 1.5, ly + 1.5, fontSize, { bold: true });
    }
    page.restore();
    gridLabels(page, box, m);
    pdf.page({ ...A4, content: page });
  });

  // The list: a thumbnail, how often it was used and where, in two columns.
  const gutter = 8 * MM;
  const colW = (A4.width - EDGE * 2 - gutter) / 2;
  const thumb = 17 * MM;
  const textX = thumb + 3 * MM;
  const textW = colW - textX;
  const top = A4.height - EDGE - 40;
  let page = null;
  let column = 0;
  let y = 0;
  const flush = () => page && pdf.page({ ...A4, content: page });
  const nextColumn = () => {
    column = page ? column + 1 : 2;
    if (column > 1) {
      flush();
      page = new Content();
      heading(page, "Who is where", "Photos are numbered from the top left of the mosaic.");
      column = 0;
    }
    y = top;
  };
  for (let n = 0; n < photos.length; n++) {
    const photo = photos[n];
    const tile = tiles[photo.tile];
    const picture = await pdf.jpeg(tile.blob);
    const refs = wrapText(photo.refs.join(", "), textW, 8);
    const height = Math.max(thumb, 24 + refs.length * 10);
    if (!page || y - Math.min(height, top - EDGE) < EDGE) nextColumn();
    let x = EDGE + column * (colW + gutter);
    page.image(picture, x, y - thumb, thumb, thumb);
    page.text(`#${photo.number} · used ${photo.uses === 1 ? "once" : `${photo.uses} times`}`, x + textX, y - 9, 10, { bold: true });
    page.text(fitText(photoName(tile), textW, 8), x + textX, y - 20, 8, { gray: 0.4 });
    let line = y - 31;
    let bottom = y - thumb;
    // A photo used hundreds of times runs on into the next column.
    for (const ref of refs) {
      if (line < EDGE) {
        nextColumn();
        x = EDGE + column * (colW + gutter);
        page.text(`#${photo.number} continued`, x + textX, y - 9, 10, { bold: true });
        line = y - 22;
        bottom = y - 9;
      }
      page.text(ref, x + textX, line, 8);
      bottom = Math.min(bottom, line - 2);
      line -= 10;
    }
    y = bottom - 4 * MM;
    if (n % 40 === 39) await onProgress?.(n + 1, photos.length);
  }
  flush();
  return pdf.finish();
}
