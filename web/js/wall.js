/** "How it will look framed on a wall": a quick picture to scale, drawn on a canvas. */

import { MONO_FONT } from "./layout.js";

export const FRAME_COLOURS = Object.freeze({
  black: { label: "Black", face: "#1d1b18", edge: "#000000" },
  white: { label: "White", face: "#f7f5f0", edge: "#cbc6ba" },
  oak: { label: "Oak", face: "#b98d5a", edge: "#8a6238" },
  walnut: { label: "Walnut", face: "#5a3b28", edge: "#371f12" },
});

const FRAME_CM = 2.5;
const MAT_CM = 5;
const SIDEBOARD = { w: 160, h: 75 };
const EYE_CM = 145; // the middle of a picture, as galleries hang them

/**
 * Where everything goes, in centimetres from the floor and the wall's middle.
 * The wall grows with the print, so the furniture shows how big it really is.
 */
export function wallScene({ widthCm, heightCm, mat }, { width, height }) {
  const border = FRAME_CM + (mat ? MAT_CM : 0);
  const outer = { w: widthCm + border * 2, h: heightCm + border * 2 };
  const centre = Math.max(EYE_CM, SIDEBOARD.h + 20 + outer.h / 2);
  const scale = Math.min(width / Math.max(230, outer.w + 90), height / (centre + outer.h / 2 + 30));
  return { outer, centre, scale, floor: height - 14 * scale };
}

/** @param {HTMLCanvasElement} canvas @param {CanvasImageSource} picture the whole print */
export function drawWall(canvas, picture, { widthCm, heightCm, colour = "black", mat = true }) {
  const ctx = canvas.getContext("2d");
  const { width: W, height: H } = canvas;
  const { outer, centre, scale: k, floor } = wallScene({ widthCm, heightCm, mat }, canvas);
  const style = FRAME_COLOURS[colour] ?? FRAME_COLOURS.black;

  const wall = ctx.createLinearGradient(0, 0, W, H);
  wall.addColorStop(0, "#e9e4da");
  wall.addColorStop(1, "#d6cfc2");
  ctx.fillStyle = wall;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#9a7f62";
  ctx.fillRect(0, floor, W, H - floor);

  // A sideboard, 160 cm long, for scale.
  const bw = SIDEBOARD.w * k;
  const by = floor - SIDEBOARD.h * k;
  ctx.fillStyle = "#6f5a47";
  ctx.fillRect(W / 2 - bw / 2, by, bw, (SIDEBOARD.h - 15) * k);
  ctx.fillStyle = "#4a3b2e";
  for (const x of [W / 2 - bw / 2 + 6 * k, W / 2 + bw / 2 - 10 * k]) ctx.fillRect(x, floor - 15 * k, 4 * k, 15 * k);
  for (let i = 1; i < 3; i++) ctx.fillRect(W / 2 - bw / 2 + (bw * i) / 3, by + 3 * k, Math.max(1, 0.6 * k), (SIDEBOARD.h - 21) * k);

  const x = W / 2 - (outer.w * k) / 2;
  const y = floor - (centre + outer.h / 2) * k;
  ctx.save();
  ctx.shadowColor = "rgba(30,24,16,.4)";
  ctx.shadowBlur = 5 * k;
  ctx.shadowOffsetY = 2.5 * k;
  ctx.fillStyle = style.face;
  ctx.fillRect(x, y, outer.w * k, outer.h * k);
  ctx.restore();
  ctx.strokeStyle = style.edge;
  ctx.lineWidth = Math.max(1, 0.4 * k);
  ctx.strokeRect(x, y, outer.w * k, outer.h * k);

  const inset = (cm) => [x + cm * k, y + cm * k, (outer.w - cm * 2) * k, (outer.h - cm * 2) * k];
  if (mat) {
    ctx.fillStyle = "#fbfaf6";
    ctx.fillRect(...inset(FRAME_CM));
  }
  const art = inset(FRAME_CM + (mat ? MAT_CM : 0));
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(picture, ...art);
  ctx.strokeStyle = "rgba(0,0,0,.35)";
  ctx.lineWidth = 1;
  ctx.strokeRect(...art);
}

// --- A wall piece ------------------------------------------------------------
export const SCALE_GUIDES = Object.freeze({
  sofa: { label: "Sofa, 220 cm", w: 220, h: 85 },
  person: { label: "Person, 170 cm", w: 46, h: 170 },
});
const MARGIN_CM = 40; // room around the piece for its measurements

/** Where a wall piece, and the thing beside it for size, go. In cm, as wallScene(). */
export function pieceScene({ outerWidthCm: w, outerHeightCm: h }, guide, { width, height }) {
  const thing = SCALE_GUIDES[guide];
  const bottom = guide === "sofa" ? Math.max(EYE_CM - h / 2, thing.h + 18) : Math.max(EYE_CM - h / 2, 15);
  const beside = guide === "person" ? thing.w + 25 : 0;
  const wide = Math.max(guide === "sofa" ? thing.w + 30 : 0, w + beside + MARGIN_CM * 2);
  const tall = Math.max(bottom + h, thing.h) + MARGIN_CM;
  const scale = Math.min(width / wide, height / (tall + 14));
  // The piece and the person together sit in the middle.
  return { scale, floor: height - 14 * scale, bottom, left: width / 2 - ((w + beside) * scale) / 2, thingLeft: w + 25 };
}

function drawSofa(ctx, middle, floor, k) {
  const { w, h } = SCALE_GUIDES.sofa;
  const box = (x, up, bw, bh, r, fill) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(middle + (x - w / 2) * k, floor - (up + bh) * k, bw * k, bh * k, r * k);
    ctx.fill();
  };
  for (const x of [14, w - 20]) box(x, 0, 6, 12, 1, "#4a3b2e");
  box(12, 30, w - 24, h - 30, 8, "#6d7b74");
  box(6, 10, w - 12, 24, 5, "#5d6a64");
  for (const x of [24, w / 2 + 1]) box(x, 32, w / 2 - 25, 15, 5, "#7f8d86");
  for (const x of [0, w - 24]) box(x, 10, 24, 50, 9, "#56625c");
}

function drawPerson(ctx, left, floor, k) {
  const { w, h } = SCALE_GUIDES.person;
  const mid = left + (w / 2) * k;
  const up = (cm) => floor - cm * k;
  ctx.fillStyle = "#4b463f";
  ctx.beginPath();
  ctx.ellipse(mid, up(h - 11.5), 8.5 * k, 11.5 * k, 0, 0, Math.PI * 2);
  ctx.fill();
  const part = (x, bottom, pw, ph, r) => {
    ctx.beginPath();
    ctx.roundRect(mid + (x - pw / 2) * k, up(bottom + ph), pw * k, ph * k, r * k);
    ctx.fill();
  };
  part(0, 138, 9, 14, 2);
  part(0, 78, 36, 66, 11);
  for (const s of [-1, 1]) {
    part(s * 19, 72, 8, 66, 4);
    part(s * 8.5, 0, 14, 90, 4);
  }
}

/**
 * The panels, to scale, on a wall with a sofa or a person, and the overall size.
 * @param {CanvasImageSource} picture the whole wall's picture, gaps included
 */
export function drawWallPiece(canvas, picture, wall, { colour = "black", guide = "sofa" } = {}) {
  const ctx = canvas.getContext("2d");
  const { width: W, height: H } = canvas;
  const { scale: k, floor, bottom, left, thingLeft } = pieceScene(wall, guide, canvas);
  const style = FRAME_COLOURS[colour] ?? FRAME_COLOURS.black;
  const light = ctx.createLinearGradient(0, 0, W, H);
  light.addColorStop(0, "#e9e4da");
  light.addColorStop(1, "#d6cfc2");
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#9a7f62";
  ctx.fillRect(0, floor, W, H - floor);

  const top = floor - (bottom + wall.outerHeightCm) * k;
  const [w, h] = [wall.outerWidthCm * k, wall.outerHeightCm * k];
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  for (const p of wall.panels) {
    const e = wall.edgeCm;
    const [x, y] = [left + p.xCm * k, top + p.yCm * k];
    const [pw, ph] = [p.widthCm * k, p.heightCm * k];
    ctx.save();
    ctx.shadowColor = "rgba(30,24,16,.4)";
    ctx.shadowBlur = 4 * k;
    ctx.shadowOffsetY = 2 * k;
    ctx.fillStyle = style.face;
    ctx.fillRect(x, y, pw + e * 2 * k, ph + e * 2 * k);
    ctx.restore();
    const share = [p.x / wall.widthPx, p.y / wall.heightPx, p.widthPx / wall.widthPx, p.heightPx / wall.heightPx];
    ctx.drawImage(picture, share[0] * picture.width, share[1] * picture.height, share[2] * picture.width, share[3] * picture.height, x + e * k, y + e * k, pw, ph);
    ctx.strokeStyle = "rgba(0,0,0,.35)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + e * k, y + e * k, pw, ph);
  }
  if (guide === "sofa") drawSofa(ctx, W / 2, floor, k);
  else drawPerson(ctx, left + thingLeft * k, floor, k);

  // Overall width above, height to the left.
  const say = (cm) => `${Math.round(cm * 10) / 10} cm`;
  ctx.strokeStyle = ctx.fillStyle = "#5a544a";
  ctx.lineWidth = 2;
  ctx.font = `${Math.round(W / 30)}px ${MONO_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const off = W / 60;
  ctx.beginPath();
  for (const [x1, y1, x2, y2] of [
    [left, top - off, left + w, top - off], [left, top - off * 1.5, left, top - off * 0.5], [left + w, top - off * 1.5, left + w, top - off * 0.5],
    [left - off, top, left - off, top + h], [left - off * 1.5, top, left - off * 0.5, top], [left - off * 1.5, top + h, left - off * 0.5, top + h],
  ]) {
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();
  ctx.fillText(say(wall.outerWidthCm), left + w / 2, top - off * 1.9);
  ctx.save();
  ctx.translate(left - off * 1.9, top + h / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(say(wall.outerHeightCm), 0, 0);
  ctx.restore();
}
