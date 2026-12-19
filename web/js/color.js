/**
 * Perceptual sRGB <-> CIELAB colour conversion helpers.
 * CIELAB Euclidean distance closely matches human colour perception.
 */

function srgbToLinear(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function labF(t) {
  return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
}

/**
 * Convert 8-bit sRGB (0..255) to CIELAB [L, a, b].
 */
export function rgbToLab(r, g, b) {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);

  // D65 reference white
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175) / 1.0;
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;

  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);

  const L = 116 * fy - 16;
  const a = 500 * (fx - fy);
  const bVal = 200 * (fy - fz);
  return [L, a, bVal];
}

/**
 * Compute a 3x3 spatial CIELAB signature (27 floats) from a 3x3 raw RGB buffer.
 * `rawRgbBuffer` is 27 bytes: 9 pixels of R,G,B in row-major order.
 */
export function rgb3x3ToLabVector(rawRgbBuffer) {
  const vec = new Array(27);
  for (let i = 0; i < 9; i++) {
    const r = rawRgbBuffer[i * 3];
    const g = rawRgbBuffer[i * 3 + 1];
    const b = rawRgbBuffer[i * 3 + 2];
    const [L, a, bVal] = rgbToLab(r, g, b);
    vec[i * 3] = L;
    vec[i * 3 + 1] = a;
    vec[i * 3 + 2] = bVal;
  }
  return vec;
}

/**
 * Squared perceptual distance between two 27-float 3x3 LAB vectors.
 * Gives slightly higher weight to lightness (L) so facial structure & contrast
 * read cleanly from a distance, while keeping chroma (a, b) vibrant.
 */
export function labVectorDistSq(a, b, lWeight = 1.25) {
  let sum = 0;
  for (let i = 0; i < 27; i += 3) {
    const dL = (a[i] - b[i]) * lWeight;
    const da = a[i + 1] - b[i + 1];
    const db = a[i + 2] - b[i + 2];
    sum += dL * dL + da * da + db * db;
  }
  return sum;
}
