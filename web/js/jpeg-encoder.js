/**
 * A baseline JPEG writer that takes the picture a few rows at a time. No DOM.
 *
 * A canvas has to hold a whole panel before the browser will save it: 195 MB for
 * 50 × 70 cm at 300 DPI, three times what an iPhone allows. Here only 16 rows
 * and the finished file are ever kept, so any size works on any device.
 *
 * YCbCr with colour at half size (4:2:0), the standard Huffman tables, sRGB
 * assumed, and the print density in the header.
 */

const ZIGZAG = Uint8Array.of(
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63
);

// The example tables from the JPEG standard (Annex K), in reading order.
const LUMA = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMA = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];

const DC_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const hex = (s) => s.match(/../g).map((b) => parseInt(b, 16));
const HUFFMAN = {
  dcLuma: { id: 0x00, bits: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], values: DC_VALUES },
  dcChroma: { id: 0x01, bits: [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], values: DC_VALUES },
  acLuma: {
    id: 0x10,
    bits: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
    values: hex(
      "01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a43444546474849" +
        "4a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5" +
        "c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa"
    ),
  },
  acChroma: {
    id: 0x11,
    bits: [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77],
    values: hex(
      "000102031104052131061241510761711322328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748" +
        "494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3" +
        "c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa"
    ),
  },
};

/** Code and length for each symbol. */
function codes({ bits, values }) {
  const code = new Uint16Array(256);
  const size = new Uint8Array(256);
  let next = 0;
  let k = 0;
  for (let length = 1; length <= 16; length++) {
    for (let n = 0; n < bits[length - 1]; n++) {
      code[values[k]] = next++;
      size[values[k++]] = length;
    }
    next <<= 1;
  }
  return { code, size };
}

function quantTable(base, quality) {
  const q = Math.min(100, Math.max(1, Math.round(quality)));
  const scale = q < 50 ? 5000 / q : 200 - q * 2;
  return Uint8Array.from(base, (v) => Math.min(255, Math.max(1, Math.floor((v * scale + 50) / 100))));
}

/** What to multiply the fast DCT's output by: its own scaling, then the table. */
function dividers(table) {
  const aan = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.5411961, 0.275899379];
  return Float32Array.from(table, (q, i) => 1 / (q * aan[i >> 3] * aan[i & 7] * 8));
}

/** Arai, Agui and Nakajima's fast DCT, in place. */
function dct(d) {
  for (let pass = 0; pass < 2; pass++) {
    const step = pass ? 8 : 1;
    const line = pass ? 1 : 8;
    for (let n = 0, o = 0; n < 8; n++, o += line) {
      const [i1, i2, i3, i4, i5, i6, i7] = [o + step, o + 2 * step, o + 3 * step, o + 4 * step, o + 5 * step, o + 6 * step, o + 7 * step];
      const s0 = d[o] + d[i7], t7 = d[o] - d[i7];
      const s1 = d[i1] + d[i6], t6 = d[i1] - d[i6];
      const s2 = d[i2] + d[i5], t5 = d[i2] - d[i5];
      const s3 = d[i3] + d[i4], t4 = d[i3] - d[i4];
      const e0 = s0 + s3, e3 = s0 - s3;
      const e1 = s1 + s2, e2 = s1 - s2;
      d[o] = e0 + e1;
      d[i4] = e0 - e1;
      const z1 = (e2 + e3) * 0.707106781;
      d[i2] = e3 + z1;
      d[i6] = e3 - z1;
      const o0 = t4 + t5, o1 = t5 + t6, o2 = t6 + t7;
      const z5 = (o0 - o2) * 0.382683433;
      const z2 = 0.5411961 * o0 + z5;
      const z4 = 1.306562965 * o2 + z5;
      const z3 = o1 * 0.707106781;
      const z11 = t7 + z3, z13 = t7 - z3;
      d[i5] = z13 + z2;
      d[i3] = z13 - z2;
      d[i1] = z11 + z4;
      d[i7] = z11 - z4;
    }
  }
}

const CHUNK = 1 << 20;
const MCU = 16;

/**
 * @param {{width:number,height:number,quality?:number,dpi?:number}} o
 * @returns {{write(rgba:Uint8Array|Uint8ClampedArray):void, take():Uint8Array[], finish():Uint8Array[]}}
 *   write() takes whole rows; take() hands over the bytes finished so far
 */
export function createJpegEncoder({ width, height, quality = 94, dpi = 300 }) {
  if (!(width >= 1 && height >= 1 && width <= 65535 && height <= 65535)) throw new RangeError("A JPEG side can be 1 to 65,535 pixels.");
  const tables = [quantTable(LUMA, quality), quantTable(CHROMA, quality)];
  const divide = tables.map(dividers);
  const dc = [codes(HUFFMAN.dcLuma), codes(HUFFMAN.dcChroma)];
  const ac = [codes(HUFFMAN.acLuma), codes(HUFFMAN.acChroma)];

  let done = [];
  let out = new Uint8Array(CHUNK);
  let at = 0;
  const byte = (b) => {
    if (at === CHUNK) {
      done.push(out);
      out = new Uint8Array(CHUNK);
      at = 0;
    }
    out[at++] = b;
  };
  const bytes = (list) => {
    for (const b of list) byte(b);
  };
  const segment = (marker, body) => bytes([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body]);

  let bitBuffer = 0;
  let bitCount = 0;
  const put = (value, length) => {
    bitBuffer = (bitBuffer << length) | value;
    bitCount += length;
    while (bitCount >= 8) {
      bitCount -= 8;
      const b = (bitBuffer >> bitCount) & 255;
      byte(b);
      if (b === 255) byte(0);
    }
    bitBuffer &= (1 << bitCount) - 1;
  };

  bytes([0xff, 0xd8]);
  segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, dpi >> 8, dpi & 255, dpi >> 8, dpi & 255, 0, 0]);
  tables.forEach((table, id) => segment(0xdb, [id, ...Array.from(ZIGZAG, (i) => table[i])]));
  segment(0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  for (const { id, bits, values } of Object.values(HUFFMAN)) segment(0xc4, [id, ...bits, ...values]);
  segment(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);

  const block = new Float32Array(64);
  const coefficients = new Int32Array(64);
  const last = [0, 0, 0];

  /** Finish what is in `block`: transform, round and code it. */
  function code(component) {
    const kind = component ? 1 : 0;
    const div = divide[kind];
    dct(block);
    for (let k = 0; k < 64; k++) {
      const i = ZIGZAG[k];
      const v = block[i] * div[i];
      coefficients[k] = v < 0 ? (v - 0.5) | 0 : (v + 0.5) | 0;
    }
    const diff = coefficients[0] - last[component];
    last[component] = coefficients[0];
    let size = diff ? 32 - Math.clz32(diff < 0 ? -diff : diff) : 0;
    put(dc[kind].code[size], dc[kind].size[size]);
    if (size) put(diff < 0 ? diff + (1 << size) - 1 : diff, size);
    const table = ac[kind];
    let run = 0;
    for (let k = 1; k < 64; k++) {
      const v = coefficients[k];
      if (!v) {
        run++;
        continue;
      }
      for (; run > 15; run -= 16) put(table.code[0xf0], table.size[0xf0]);
      size = 32 - Math.clz32(v < 0 ? -v : v);
      const symbol = (run << 4) | size;
      put(table.code[symbol], table.size[symbol]);
      put(v < 0 ? v + (1 << size) - 1 : v, size);
      run = 0;
    }
    if (run) put(table.code[0], table.size[0]);
  }

  // Sixteen rows, padded out to a whole number of blocks by repeating the edge.
  const wide = Math.ceil(width / MCU) * MCU;
  const half = wide / 2;
  const luma = new Float32Array(wide * MCU);
  const blue = new Float32Array(half * 8);
  const red = new Float32Array(half * 8);
  let filled = 0;
  let written = 0;

  function addRow(rgba, from) {
    const to = filled * wide;
    const small = (filled >> 1) * half;
    for (let x = 0; x < wide; x++) {
      const i = from + (x < width ? x : width - 1) * 4;
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      luma[to + x] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
      const c = small + (x >> 1);
      blue[c] += (-0.168736 * r - 0.331264 * g + 0.5 * b) * 0.25;
      red[c] += (0.5 * r - 0.418688 * g - 0.081312 * b) * 0.25;
    }
    filled++;
  }

  function flushRows() {
    for (let x = 0; x < wide; x += MCU) {
      for (let n = 0; n < 4; n++) {
        const o = x + (n & 1) * 8 + (n >> 1) * 8 * wide;
        for (let y = 0; y < 8; y++) for (let k = 0; k < 8; k++) block[y * 8 + k] = luma[o + y * wide + k];
        code(0);
      }
      [blue, red].forEach((plane, n) => {
        const o = x >> 1;
        for (let y = 0; y < 8; y++) for (let k = 0; k < 8; k++) block[y * 8 + k] = plane[o + y * half + k];
        code(n + 1);
      });
    }
    blue.fill(0);
    red.fill(0);
    filled = 0;
  }

  const take = () => {
    const ready = done;
    done = [];
    return ready;
  };

  return {
    take,
    write(rgba) {
      const stride = width * 4;
      if (rgba.length % stride) throw new RangeError("Rows must be whole.");
      if (written + rgba.length / stride > height) throw new RangeError("More rows than the picture has.");
      for (let from = 0; from < rgba.length; from += stride) {
        addRow(rgba, from);
        written++;
        if (written === height) while (filled < MCU) addRow(rgba, from);
        if (filled === MCU) flushRows();
      }
    },
    finish() {
      if (written !== height) throw new Error(`The picture is ${height} rows and only ${written} were written.`);
      if (bitCount) put((1 << (8 - bitCount)) - 1, 8 - bitCount);
      bytes([0xff, 0xd9]);
      done.push(out.slice(0, at));
      return take();
    },
  };
}
