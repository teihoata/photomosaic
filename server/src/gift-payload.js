/**
 * What an upload may contain. The server never stores a page: it keeps these
 * checked values and builds the page itself, so nobody can put their own HTML
 * or script on this site.
 */
import { BORDER_STYLES, MAX_CAPTION } from "../../web/js/layout.js";
import { cleanGift } from "../../web/js/gift-pack.js";
import { unpackTiling } from "../../web/js/tiling.js";
import { checkLook, hiddenTiles } from "../../web/js/shape-paint.js";

export class GiftError extends Error {
  constructor(code, status, message) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const bad = () => new GiftError("bad_gift", 400, "That present couldn't be read.");
const need = (ok) => {
  if (!ok) throw bad();
};

const MAX_TILES = 12000;
const JPEG = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;
const picture = (s) => {
  need(typeof s === "string" && JPEG.test(s));
  return s;
};
const num = (n, min, max) => {
  need(typeof n === "number" && Number.isFinite(n) && n >= min && n <= max);
  return n;
};
const int = (n, min, max) => {
  need(Number.isInteger(n));
  return num(n, min, max);
};
const rect = (r) => ({ x: num(r?.x, 0, 1e5), y: num(r.y, 0, 1e5), w: num(r.w, 1, 1e5), h: num(r.h, 1, 1e5) });

/** Copies only the known fields, each one checked. */
export function checkUpload(body) {
  if (body?.consent !== true) throw new GiftError("consent_needed", 400, "Tick the box to agree to storing the photos first.");
  const m = body.manifest;
  need(m && typeof m === "object");
  const cols = int(m.cols, 1, 400);
  const rows = int(m.rows, 1, 400);
  const packed = m.tiling ? { per: m.tiling.per, cells: m.tiling.cells } : null;
  need(!packed || (Array.isArray(packed.cells) && packed.cells.length <= MAX_TILES * 3));
  const tiling = unpackTiling(cols, rows, packed);
  need(tiling && tiling.count <= MAX_TILES);
  need(Array.isArray(m.photos) && m.photos.length > 0 && m.photos.length <= tiling.count);
  const photos = m.photos.map((p) => (p?.l === undefined ? { t: picture(p?.t) } : { t: picture(p.t), l: picture(p.l) }));
  need(Array.isArray(m.cells) && m.cells.length === tiling.count);
  const cells = m.cells.map((c) => int(c, 0, photos.length - 1));
  const shape = m.shape === undefined ? null : checkLook(m.shape);
  need(m.shape === undefined || shape);
  const hidden = shape ? hiddenTiles(shape, tiling) : null;
  const uses = new Array(photos.length).fill(0);
  cells.forEach((c, i) => {
    if (!hidden?.[i]) uses[c]++;
  });
  need(BORDER_STYLES.includes(m.page?.style));
  const caption = m.page.caption ? { ...rect(m.page.caption), fontSize: num(m.page.caption.fontSize, 1, 1e4) } : null;
  need(typeof m.caption === "string" && m.caption.length <= MAX_CAPTION * 2);
  const manifest = {
    v: 1,
    title: "A present for you",
    caption: m.caption,
    page: { width: num(m.page.width, 1, 1e5), height: num(m.page.height, 1, 1e5), style: m.page.style, inner: rect(m.page.inner), caption },
    cols,
    rows,
    tiling: packed,
    cells,
    uses,
    blend: num(m.blend, 0, 1),
    tint: num(m.tint, 0, 1),
    ...(shape ? { shape } : {}),
    photos,
  };
  const gift = cleanGift(body.gift, { photos: photos.length, tiles: tiling.count });
  return { manifest, gift, still: picture(body.still), target: picture(body.target) };
}
