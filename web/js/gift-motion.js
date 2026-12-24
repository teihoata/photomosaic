/**
 * The reveal's timing and camera: pure maths, no DOM. Positions are in tile
 * units of the mosaic, and `t` runs from 0 to 1 over the whole flight.
 */

export const FLIGHT_MS = 7000;
/** The camera holds on the chosen photo, pulls back, then rests on the whole. */
const HOLD = 0.12;
const PULLED = 0.82;
/** How long one tile is in the air, as a share of the flight. */
const AIR = 0.14;

const clamp01 = (n) => Math.min(1, Math.max(0, n));
export const smooth = (t) => {
  const x = clamp01(t);
  return x * x * x * (x * (x * 6 - 15) + 10);
};

/**
 * What the screen shows: `scale` screen pixels per unit, with unit (cx, cy) in
 * the middle. Starts with the chosen tile filling most of the short side.
 * @param {{x:number,y:number,side:number}} start the chosen tile
 */
export function flightCamera(t, start, cols, rows, width, height) {
  const near = (Math.min(width, height) * 0.82) / start.side;
  const far = Math.min(width / cols, height / rows) * 0.96;
  const e = smooth((t - HOLD) / (PULLED - HOLD));
  // Equal ratios each step, so the zoom looks like one steady pull, and the
  // centre moves in step with the width so it never swoops.
  const scale = near * (far / near) ** e;
  const u = near === far ? e : (1 / scale - 1 / near) / (1 / far - 1 / near);
  const from = { x: start.x + start.side / 2, y: start.y + start.side / 2 };
  return { scale, cx: from.x + (cols / 2 - from.x) * u, cy: from.y + (rows / 2 - from.y) * u };
}

/**
 * Where a tile is at time t: 0 not yet seen, 1 in place. Those near the chosen
 * one land first; `far` is the longest distance in the picture.
 */
export function tileFlight(t, distance, far, jitter = 0) {
  if (distance === 0) return 1;
  const lands = HOLD + (PULLED - HOLD) * clamp01(Math.sqrt(distance / far) * 0.85 + jitter * 0.15);
  return smooth((t - (lands - AIR)) / AIR);
}

/** How much of the finished, blended picture covers the tiles at the end. */
export const settle = (t) => smooth((t - PULLED) / (0.96 - PULLED));
