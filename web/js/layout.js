/**
 * Page layout for a print with a white border and caption: where the mosaic
 * sits, where the words go and how big they are. All in output pixels. No DOM.
 */

export const BORDER_STYLES = Object.freeze(["none", "border", "caption"]);
export const DEFAULT_BORDER_MM = 10;
export const MAX_CAPTION = 200;
export const CAPTION_FONT = '"Newsreader","Iowan Old Style","Palatino Linotype",Palatino,Georgia,"Times New Roman",serif';

/** The studio's mono face, for the small labels drawn on canvases. */
export const MONO_FONT = '"Spline Sans Mono",ui-monospace,"SF Mono",Menlo,Consolas,monospace';
const FONT_WAIT_MS = 5000;

/**
 * Canvas doesn't wait for a web font, so ask for it and wait before measuring
 * or painting. Never fails: if the font can't load, or takes too long, the
 * fallback draws.
 * @param {FontFaceSet|undefined} fonts the page's document.fonts
 */
export async function whenFontReady(family = CAPTION_FONT, fonts = globalThis.document?.fonts) {
  if (!fonts) return;
  let timer;
  await Promise.race([
    Promise.resolve(fonts.load(`32px ${family}`)).catch(() => {}),
    new Promise((resolve) => (timer = setTimeout(resolve, FONT_WAIT_MS))),
  ]);
  clearTimeout(timer);
}

/** Pixel-sized outputs have no print size, so treat their short side as this many mm. */
const SCREEN_SHORT_MM = 200;
/** The border and caption never take more than this share of the short side each way. */
const MAX_EDGE_SHARE = 0.15;
const LINE_HEIGHT = 1.2;
const MIN_SHRINK = 0.65;

/**
 * @param {{widthPx:number,heightPx:number,dpi:number|null}} size
 * @param {{style?:string,borderMm?:number}} [frame]
 * @returns {{width:number,height:number,style:string,inner:Rect,caption:(Rect&{fontSize:number})|null}}
 */
export function pageLayout({ widthPx: width, heightPx: height, dpi }, { style = "none", borderMm = DEFAULT_BORDER_MM } = {}) {
  if (style !== "border" && style !== "caption") {
    return { width, height, style: "none", inner: { x: 0, y: 0, w: width, h: height }, caption: null };
  }
  const short = Math.min(width, height);
  const pxPerMm = dpi ? dpi / 25.4 : short / SCREEN_SHORT_MM;
  const mm = Number.isFinite(Number(borderMm)) ? Math.max(0, Number(borderMm)) : DEFAULT_BORDER_MM;
  const border = Math.round(Math.min(mm * pxPerMm, short * MAX_EDGE_SHARE));
  const inner = { x: border, y: border, w: width - border * 2, h: height - border * 2 };
  if (style === "border") return { width, height, style, inner, caption: null };

  // A fixed band, so typing a caption never changes the grid. It has room for
  // one line at full size or two smaller ones.
  const fontSize = Math.max(8, Math.round(short * 0.03));
  const band = Math.max(border, Math.round(fontSize * 2.6));
  inner.h = height - border - band;
  // Keep the words clear of the outer edge by the border's width, so a frame can't cover them.
  const side = Math.max(border, Math.round(short * 0.02));
  const bottom = Math.min(border, Math.round(band * 0.2));
  return {
    width,
    height,
    style,
    inner,
    caption: { x: side, y: inner.y + inner.h, w: width - side * 2, h: band - bottom, fontSize },
  };
}

const graphemes = (text) =>
  typeof Intl !== "undefined" && Intl.Segmenter
    ? Array.from(new Intl.Segmenter().segment(text), (s) => s.segment)
    : Array.from(text);

/**
 * Fit a caption to the width: shrink, then wrap to two lines, then cut with an ellipsis.
 *
 * @param {(text:string, fontSize:number) => number} measure text width in pixels
 * @returns {{fontSize:number, lines:string[]}}
 */
export function fitCaption(text, maxWidth, fontSize, measure) {
  const clean = String(text ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
  if (!clean) return { fontSize, lines: [] };
  const smallest = fontSize * MIN_SHRINK;
  for (let size = fontSize; size >= smallest; size -= Math.max(0.5, fontSize * 0.05)) {
    if (measure(clean, size) <= maxWidth) return { fontSize: size, lines: [clean] };
  }

  const fits = (line) => measure(line, smallest) <= maxWidth;
  const chars = graphemes(clean);
  // Break the first line at the last space that fits, or mid-word if there is none.
  let cut = 0;
  while (cut < chars.length && fits(chars.slice(0, cut + 1).join(""))) cut++;
  cut = Math.max(1, cut);
  if (cut < chars.length && chars[cut] !== " ") {
    const space = chars.lastIndexOf(" ", cut - 1);
    if (space > 0) cut = space;
  }
  const first = chars.slice(0, cut).join("").trim();
  const rest = graphemes(chars.slice(cut).join("").trim());
  if (!rest.length) return { fontSize: smallest, lines: [first] };
  if (fits(rest.join(""))) return { fontSize: smallest, lines: [first, rest.join("")] };
  let keep = rest.length - 1;
  while (keep > 0 && !fits(`${rest.slice(0, keep).join("").trimEnd()}…`)) keep--;
  return { fontSize: smallest, lines: [first, `${rest.slice(0, keep).join("").trimEnd()}…`] };
}

/** Draw the caption in page pixels. Scale the context first to draw a preview. */
export function drawCaption(ctx, box, text) {
  if (!box) return;
  const font = (size) => `${size}px ${CAPTION_FONT}`;
  ctx.save();
  const { fontSize, lines } = fitCaption(text, box.w, box.fontSize, (line, size) => {
    ctx.font = font(size);
    return ctx.measureText(line).width;
  });
  ctx.font = font(fontSize);
  ctx.fillStyle = "#1d1b18";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const step = fontSize * LINE_HEIGHT;
  const top = box.y + box.h / 2 - ((lines.length - 1) * step) / 2;
  lines.forEach((line, i) => ctx.fillText(line, box.x + box.w / 2, top + i * step));
  ctx.restore();
}
