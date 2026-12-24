/**
 * What the matcher compares: a photo or a tile's patch of the main photo as a
 * 4 x 4 grid of CIELAB colours, so edges and shading can line up. No DOM.
 */
import { rgbToLab } from "./color.js";

export const SIG_SIDE = 4;
export const SIG_LENGTH = SIG_SIDE * SIG_SIDE * 3;

/** Signature of the square at (x0, y0), `side` pixels wide (a multiple of 4), of an RGBA picture. */
export function signatureAt(data, width, x0, y0, side, out = new Float32Array(SIG_LENGTH), at = 0) {
  const step = side / SIG_SIDE;
  const area = step * step;
  for (let sy = 0; sy < SIG_SIDE; sy++) {
    for (let sx = 0; sx < SIG_SIDE; sx++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let y = 0; y < step; y++) {
        let p = ((y0 + sy * step + y) * width + x0 + sx * step) * 4;
        for (let x = 0; x < step; x++, p += 4) {
          r += data[p];
          g += data[p + 1];
          b += data[p + 2];
        }
      }
      const lab = rgbToLab(r / area, g / area, b / area);
      for (let ch = 0; ch < 3; ch++) out[at + (sy * SIG_SIDE + sx) * 3 + ch] = lab[ch];
    }
  }
  return out;
}

/**
 * Signatures of every tile's patch, from the main photo drawn at
 * ucols * SIG_SIDE by urows * SIG_SIDE pixels.
 */
export function cellSignatures({ ucols, count, xs, ys, sizes }, data) {
  const out = new Float32Array(count * SIG_LENGTH);
  for (let i = 0; i < count; i++) {
    signatureAt(data, ucols * SIG_SIDE, xs[i] * SIG_SIDE, ys[i] * SIG_SIDE, sizes[i] * SIG_SIDE, out, i * SIG_LENGTH);
  }
  return out;
}
