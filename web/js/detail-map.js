/**
 * Where the main photo has detail worth small tiles: faces, eyes and mouths
 * above all, then strong shapes. Works on plain pixels, so it runs anywhere;
 * a browser's own FaceDetector only makes the faces more certain.
 */

/** Pixels along each usual tile in the picture that scoreDetail() reads. */
export const PROBE = 8;

const clamp01 = (n) => (n < 0 ? 0 : n > 1 ? 1 : n);
/** 0 below a, 1 above b, straight between. */
const ramp = (n, a, b) => clamp01((n - a) / (b - a));

/**
 * How skin-like a colour is, 0..1. Uses hue-like channels (Cb, Cr) and barely
 * looks at brightness, so it holds from very light to very dark skin.
 */
export function skinLikeness(r, g, b) {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return (
    ramp(y, 25, 45) *
    ramp(cr, 131, 137) * (1 - ramp(cr, 172, 182)) *
    ramp(cb, 74, 82) * (1 - ramp(cb, 124, 129))
  );
}

/**
 * Per usual tile: how much shape a single photo there would lose (`shape`) and
 * how much of it is skin. Shape is the spread between the tile's 4 x 4
 * sub-areas, so fine texture such as grass or noise doesn't count.
 */
function measure(data, cols, rows) {
  const W = cols * PROBE;
  const step = PROBE / 4;
  const shape = new Float32Array(cols * rows);
  const skin = new Float32Array(cols * rows);
  const mean = new Float64Array(16 * 3);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      mean.fill(0);
      let skinSum = 0;
      for (let y = 0; y < PROBE; y++) {
        for (let x = 0; x < PROBE; x++) {
          const p = ((r * PROBE + y) * W + c * PROBE + x) * 4;
          const k = (Math.floor(y / step) * 4 + Math.floor(x / step)) * 3;
          for (let ch = 0; ch < 3; ch++) mean[k + ch] += data[p + ch] / (step * step);
          skinSum += skinLikeness(data[p], data[p + 1], data[p + 2]);
        }
      }
      let variance = 0;
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        let square = 0;
        for (let k = ch; k < 48; k += 3) {
          sum += mean[k];
          square += mean[k] * mean[k];
        }
        variance += [0.3, 0.55, 0.15][ch] * Math.max(0, square / 16 - (sum / 16) ** 2);
      }
      shape[r * cols + c] = ramp(Math.sqrt(variance), 3, 34);
      skin[r * cols + c] = skinSum / (PROBE * PROBE);
    }
  }
  return { shape, skin };
}

/** Patches of skin with the size, outline and inner detail of a face. As fractions of the picture. */
export function guessFaces({ shape, skin }, cols, rows) {
  const total = cols * rows;
  const seen = new Uint8Array(total);
  const faces = [];
  for (let start = 0; start < total; start++) {
    if (seen[start] || skin[start] < 0.5) continue;
    const patch = [start];
    seen[start] = 1;
    let [x0, x1, y0, y1] = [cols, 0, rows, 0];
    for (let n = 0; n < patch.length; n++) {
      const i = patch[n];
      const c = i % cols;
      const r = Math.floor(i / cols);
      x0 = Math.min(x0, c);
      x1 = Math.max(x1, c);
      y0 = Math.min(y0, r);
      y1 = Math.max(y1, r);
      for (const [j, ok] of [[i - 1, c > 0], [i + 1, c < cols - 1], [i - cols, r > 0], [i + cols, r < rows - 1]]) {
        if (ok && !seen[j] && skin[j] >= 0.5) {
          seen[j] = 1;
          patch.push(j);
        }
      }
    }
    const share = patch.length / total;
    if (patch.length < 6 || share > 0.6) continue;
    // Neck, chest and arms join on below: the head is the top part, measured by its own width.
    let head = patch.filter((i) => Math.floor(i / cols) < y0 + (x1 - x0 + 1) * 1.35);
    const wide = x1 - x0 + 1;
    const rowWidth = new Map();
    for (const i of head) rowWidth.set(Math.floor(i / cols), (rowWidth.get(Math.floor(i / cols)) ?? 0) + 1);
    const widths = [...rowWidth.values()].sort((a, b) => a - b);
    const typical = widths[Math.floor(widths.length * 0.5)];
    const hx0 = Math.min(...head.map((i) => i % cols));
    const hx1 = Math.max(...head.map((i) => i % cols));
    const bottom = Math.min(y1, y0 + Math.ceil(Math.min(wide, typical * 1.3) * 1.4));
    head = head.filter((i) => Math.floor(i / cols) <= bottom);
    const w = hx1 - hx0 + 1;
    const h = bottom - y0 + 1;
    const fill = head.length / (w * h);
    // A bare wall or a beach is skin-coloured too, but runs edge to edge or has nothing in it.
    const edges = (hx0 === 0) + (hx1 === cols - 1) + (y0 === 0) + (bottom === rows - 1);
    let inner = 0;
    for (let r = y0; r <= bottom; r++) for (let c = hx0; c <= hx1; c++) inner += shape[r * cols + c] > 0.3 ? 1 : 0;
    const busy = inner / (w * h);
    if (fill < 0.4 || edges >= 3 || h < w * 0.6 || busy < 0.08) continue;
    faces.push({ x: hx0 / cols, y: y0 / rows, w: w / cols, h: h / rows, sure: 0.8 });
  }
  // Hands and small patches fade beside a clearly bigger face.
  const biggest = Math.max(0, ...faces.map((f) => f.w * f.h));
  return faces.filter((f) => f.w * f.h > biggest * 0.12);
}

function blur3(values, cols, rows) {
  const out = new Float32Array(values.length);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let sum = 0;
      let weight = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (r + dr < 0 || r + dr >= rows || c + dc < 0 || c + dc >= cols) continue;
          const k = dr && dc ? 1 : dr || dc ? 2 : 4;
          sum += values[(r + dr) * cols + c + dc] * k;
          weight += k;
        }
      }
      out[r * cols + c] = sum / weight;
    }
  }
  return out;
}

/**
 * How much each usual tile matters, 0..1.
 *
 * @param {Uint8ClampedArray} data RGBA, cols * PROBE by rows * PROBE
 * @param {{x:number,y:number,w:number,h:number,features?:{x:number,y:number}[]}[]} [known]
 *   faces a detector found, as fractions of this picture
 * @returns {{scores:Float32Array, faces:object[]}}
 */
export function scoreDetail(data, cols, rows, known = []) {
  const measured = measure(data, cols, rows);
  const faces = known.length ? known : guessFaces(measured, cols, rows);
  const shape = blur3(measured.shape, cols, rows);
  const scores = new Float32Array(cols * rows);
  // With no face, strong shapes may earn small tiles; beside one they mostly give way.
  const elsewhere = faces.length ? 0.38 : 0.62;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const px = (c + 0.5) / cols;
      const py = (r + 0.5) / rows;
      let face = 0;
      for (const f of faces) {
        const dx = (px - f.x - f.w / 2) / (f.w / 2);
        const dy = (py - f.y - f.h / 2) / (f.h / 2);
        const inside = 1 - ramp(Math.hypot(dx, dy), 1, 1.35);
        let near = 0;
        for (const p of f.features ?? []) near = Math.max(near, 1 - ramp(Math.hypot((px - p.x) / f.w, (py - p.y) / f.h), 0.1, 0.25));
        face = Math.max(face, inside * (f.sure ?? 1) * (0.55 + 0.45 * Math.max(shape[i], near)));
      }
      scores[i] = clamp01(Math.max(face, shape[i] * elsewhere));
    }
  }
  return { scores, faces };
}

/**
 * Faces from the browser's own detector, as fractions of the photo. An empty
 * list when there is no detector, it finds none, fails or takes too long.
 */
export async function detectFaces(bitmap, width, height, { Detector = globalThis.FaceDetector, timeoutMs = 2500 } = {}) {
  if (typeof Detector !== "function") return [];
  let timer;
  try {
    const found = await Promise.race([
      new Detector({ maxDetectedFaces: 12 }).detect(bitmap),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("too slow")), timeoutMs);
      }),
    ]);
    return found.map(({ boundingBox: b, landmarks }) => ({
      x: b.x / width, y: b.y / height, w: b.width / width, h: b.height / height,
      features: (landmarks ?? []).flatMap((mark) => {
        const at = mark.locations ?? [];
        if (!at.length) return [];
        const mean = (key) => at.reduce((n, p) => n + p[key], 0) / at.length;
        return [{ x: mean("x") / width, y: mean("y") / height }];
      }),
    }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** Faces in photo fractions, seen through a crop {x, y, w, h} in photo pixels. */
export function facesInCrop(faces, crop, width, height) {
  const fx = (x) => (x * width - crop.x) / crop.w;
  const fy = (y) => (y * height - crop.y) / crop.h;
  return faces
    .map((f) => ({
      x: fx(f.x), y: fy(f.y), w: (f.w * width) / crop.w, h: (f.h * height) / crop.h,
      features: (f.features ?? []).map((p) => ({ x: fx(p.x), y: fy(p.y) })),
    }))
    .filter((f) => f.x < 1 && f.y < 1 && f.x + f.w > 0 && f.y + f.h > 0);
}
