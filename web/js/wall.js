/** "How it will look framed on a wall": a quick picture to scale, drawn on a canvas. */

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
