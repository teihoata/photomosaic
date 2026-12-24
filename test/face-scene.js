/** A made-up face, a made-up photo library and the measurements, for sharpness.test.js. No canvas needed. */
import { finishFullFrame, gradeTargetImageData } from "../web/js/imaging.js";

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/** Where the face is, as fractions of the picture. */
export const FACE = Object.freeze({ x: 0.3, y: 0.22, w: 0.4, h: 0.44 });

/** Head and shoulders in front of a soft background, `skin` in any tone. RGBA. */
export function facePicture(W, H, { skin = [214, 164, 136], hair = [58, 40, 32], face = true } = {}) {
  const data = new Uint8ClampedArray(W * H * 4);
  const dark = mix(skin, [20, 10, 10], 0.5);
  const inside = (u, v, cx, cy, rx, ry) => ((u - cx) / rx) ** 2 + ((v - cy) / ry) ** 2;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W;
      const v = (y + 0.5) / H;
      let c = mix([92, 128, 150], [150, 176, 182], v);
      if (face) {
        if (v > 0.74 && inside(u, v, 0.5, 1.02, 0.42, 0.28) < 1) c = [52, 70, 110];
        if (inside(u, v, 0.5, 0.41, 0.24, 0.25) < 1) c = hair;
        if (Math.abs(u - 0.5) < 0.075 && v > 0.6 && v < 0.79) c = mix(skin, dark, 0.45);
        const head = inside(u, v, 0.5, 0.45, 0.185, 0.21);
        if (head < 1) {
          c = mix(skin, dark, Math.min(1, Math.max(0, (u - 0.46) * 2.2)) * 0.7 + head * 0.15);
          for (const cx of [0.42, 0.58]) {
            if (inside(u, v, cx, 0.375, 0.045, 0.011) < 1) c = hair;
            if (inside(u, v, cx, 0.42, 0.036, 0.018) < 1) c = [240, 236, 230];
            if (inside(u, v, cx, 0.42, 0.017, 0.017) < 1) c = [30, 24, 26];
          }
          if (Math.abs(u - 0.512) < 0.011 && v > 0.42 && v < 0.505) c = mix(c, dark, 0.6);
          if (inside(u, v, 0.5, 0.51, 0.03, 0.009) < 1) c = mix(skin, dark, 0.95);
          if (inside(u, v, 0.5, 0.573, 0.062, 0.017) < 1) c = [156, 62, 64];
          if (inside(u, v, 0.5, 0.573, 0.052, 0.005) < 1) c = [70, 20, 26];
        }
      }
      data.set([c[0], c[1], c[2], 255], (y * W + x) * 4);
    }
  }
  return data;
}

/** Little "photos": skies over land, blobs, bands and textures in photo-like colours. RGBA, side x side. */
export function photoLibrary(count, side, seed = 7) {
  const random = rng(seed);
  const colour = () => {
    const light = 25 + random() * 205;
    const warm = (random() - 0.4) * 70;
    return [light + warm, light + (random() - 0.5) * 24, light - warm].map((n) => Math.min(255, Math.max(0, n)));
  };
  return Array.from({ length: count }, (_, n) => {
    const [a, b, c] = [colour(), colour(), colour()];
    const angle = random() * Math.PI * 2;
    const [ox, oy, r] = [0.2 + random() * 0.6, 0.2 + random() * 0.6, 0.12 + random() * 0.3];
    const edge = 0.3 + random() * 0.4;
    const data = new Uint8ClampedArray(side * side * 4);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const u = (x + 0.5) / side;
        const v = (y + 0.5) / side;
        const along = (u - 0.5) * Math.cos(angle) + (v - 0.5) * Math.sin(angle) + 0.5;
        let p;
        if (n % 4 === 0) p = along < edge ? a : mix(b, c, v);
        else if (n % 4 === 1) p = Math.hypot(u - ox, v - oy) < r ? c : mix(a, b, along);
        else if (n % 4 === 2) p = mix(a, b, Math.min(1, Math.max(0, along)));
        else p = Math.floor(along * 6) % 2 ? a : mix(a, c, 0.6);
        const noise = (random() - 0.5) * 18;
        data.set([p[0] + noise, p[1] + noise, p[2] + noise, 255], (y * side + x) * 4);
      }
    }
    return data;
  });
}

/** Area average down to w x h; whole-number ratios only. */
export function shrink(data, W, H, w, h) {
  const [kx, ky] = [W / w, H / h];
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sum = [0, 0, 0];
      for (let j = 0; j < ky; j++) for (let i = 0; i < kx; i++) for (let ch = 0; ch < 3; ch++) sum[ch] += data[((y * ky + j) * W + x * kx + i) * 4 + ch];
      out.set([...sum.map((s) => s / (kx * ky)), 255], (y * w + x) * 4);
    }
  }
  return out;
}

/** Lay the photos out and finish them exactly as the app's preview does. */
export function renderMosaic({ tiling, assigned, photos, side, target, unitPx, blend, tint }) {
  const W = tiling.ucols * unitPx;
  const H = tiling.urows * unitPx;
  const mosaic = new Uint8ClampedArray(W * H * 4);
  const sized = new Map();
  for (let i = 0; i < tiling.count; i++) {
    const px = tiling.sizes[i] * unitPx;
    const key = `${assigned[i]}|${px}`;
    if (!sized.has(key)) sized.set(key, shrink(photos[assigned[i]], side, side, px, px));
    const photo = sized.get(key);
    for (let y = 0; y < px; y++) mosaic.set(photo.subarray(y * px * 4, (y + 1) * px * 4), ((tiling.ys[i] * unitPx + y) * W + tiling.xs[i] * unitPx) * 4);
  }
  const graded = new Uint8ClampedArray(target);
  gradeTargetImageData(graded);
  // Tint alone first, to see how far it had to push the tiles' colours.
  const tinted = new Uint8ClampedArray(mosaic);
  finishFullFrame(tinted, graded, W, H, tiling, unitPx, 0, tint);
  const finished = new Uint8ClampedArray(mosaic);
  finishFullFrame(finished, graded, W, H, tiling, unitPx, blend, tint);
  return { W, H, mosaic, tinted, finished, graded };
}

const grey = (d, p) => 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
const box = ({ x, y, w, h }, W, H) => [Math.round(x * W), Math.round(y * H), Math.round((x + w) * W), Math.round((y + h) * H)];

/** Mean structural similarity (SSIM, 8 x 8 windows, step 2) of two pictures inside a region. 1 is identical. */
export function ssim(a, b, W, H, region) {
  const [x0, y0, x1, y1] = box(region, W, H);
  const [c1, c2] = [(0.01 * 255) ** 2, (0.03 * 255) ** 2];
  let total = 0;
  let windows = 0;
  for (let y = y0; y + 8 <= y1; y += 2) {
    for (let x = x0; x + 8 <= x1; x += 2) {
      let [sa, sb, saa, sbb, sab] = [0, 0, 0, 0, 0];
      for (let j = 0; j < 8; j++) {
        for (let i = 0; i < 8; i++) {
          const p = ((y + j) * W + x + i) * 4;
          const [ga, gb] = [grey(a, p), grey(b, p)];
          sa += ga; sb += gb; saa += ga * ga; sbb += gb * gb; sab += ga * gb;
        }
      }
      const [ma, mb] = [sa / 64, sb / 64];
      const [va, vb, cov] = [saa / 64 - ma * ma, sbb / 64 - mb * mb, sab / 64 - ma * mb];
      total += ((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma * ma + mb * mb + c1) * (va + vb + c2));
      windows++;
    }
  }
  return total / windows;
}

/** Average change per colour channel between two pictures inside a region, 0..255. */
export function meanChange(a, b, W, H, region) {
  const [x0, y0, x1, y1] = box(region, W, H);
  let sum = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let ch = 0; ch < 3; ch++) sum += Math.abs(a[(y * W + x) * 4 + ch] - b[(y * W + x) * 4 + ch]);
  return sum / ((x1 - x0) * (y1 - y0) * 3);
}

/** Gap between each tile and the nearest other tile showing the same photo, in usual tiles; smallest first. */
export function repeatGaps({ per, xs, ys, sizes, count }, assigned) {
  const at = new Map();
  for (let i = 0; i < count; i++) at.set(assigned[i], [...(at.get(assigned[i]) ?? []), i]);
  const mid = (list, i) => (list[i] + sizes[i] / 2) / per;
  const gaps = [];
  for (const tiles of at.values()) {
    for (const i of tiles) {
      const others = tiles.filter((j) => j !== i).map((j) => Math.hypot(mid(xs, i) - mid(xs, j), mid(ys, i) - mid(ys, j)) - (sizes[i] + sizes[j]) / 2 / per + 1);
      if (others.length) gaps.push(Math.min(...others));
    }
  }
  return gaps.sort((a, b) => a - b);
}
