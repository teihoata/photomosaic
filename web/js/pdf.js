/**
 * A small PDF writer. No DOM, no dependencies.
 *
 * The file is collected as a list of parts and joined into one Blob at the end,
 * so a JPEG handed in as a Blob is referenced, never read into memory. That is
 * what lets a phone wrap a 30 MB print file in a PDF.
 */

export const MM = 72 / 25.4; // PDF points per millimetre

/** PDF's largest page side, in units. Bigger pages use /UserUnit. */
export const MAX_PAGE_UNITS = 14400;

const encoder = new TextEncoder();

/** A number as PDF wants it: no exponent, at most 4 decimals. */
export function num(n) {
  const s = n.toFixed(4).replace(/\.?0+$/, "");
  return s === "-0" ? "0" : s;
}

const nums = (list) => list.map(num).join(" ");

/** A text string for the document's metadata, in any language. */
export function textString(text) {
  let hex = "FEFF";
  const s = String(text);
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase();
  return `<${hex}>`;
}

/** WinAnsi has no macrons, so give them spare codes. Helvetica has the glyphs. */
const MACRONS = { "ā": [1, "amacron"], "ē": [2, "emacron"], "ī": [3, "imacron"], "ō": [4, "omacron"], "ū": [5, "umacron"], "Ā": [6, "Amacron"], "Ē": [7, "Emacron"], "Ī": [14, "Imacron"], "Ō": [15, "Omacron"], "Ū": [16, "Umacron"] };
const WIN_ANSI = { "€": 128, "‚": 130, "„": 132, "…": 133, "‘": 145, "’": 146, "“": 147, "”": 148, "•": 149, "–": 150, "—": 151, "™": 153, "Œ": 140, "œ": 156, "Š": 138, "š": 154, "Ž": 142, "ž": 158, "Ÿ": 159 };

/** Text as byte codes in the page fonts' encoding. Unknown letters lose accents or become "?". */
export function encodeText(text) {
  const out = [];
  for (const ch of String(text).normalize("NFC")) {
    const c = ch.codePointAt(0);
    if ((c >= 32 && c < 127) || (c >= 160 && c <= 255)) out.push(c);
    else if (MACRONS[ch]) out.push(MACRONS[ch][0]);
    else if (WIN_ANSI[ch]) out.push(WIN_ANSI[ch]);
    else {
      const plain = ch.normalize("NFD").replace(/\p{M}/gu, "");
      out.push(plain.length === 1 && plain.charCodeAt(0) >= 32 && plain.charCodeAt(0) < 127 ? plain.charCodeAt(0) : 63);
    }
  }
  return out;
}

const literal = (codes) =>
  `(${codes.map((c) => (c === 40 || c === 41 || c === 92 ? `\\${String.fromCharCode(c)}` : c >= 32 && c < 127 ? String.fromCharCode(c) : `\\${c.toString(8).padStart(3, "0")}`)).join("")})`;

// Helvetica and Helvetica-Bold widths for codes 32 to 126, in 1/1000 of the font size.
const WIDTHS = {
  regular: [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584],
  bold: [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584],
};

export function textWidth(text, size, bold = false) {
  const table = WIDTHS[bold ? "bold" : "regular"];
  let units = 0;
  for (const code of encodeText(text)) units += table[code - 32] ?? 600;
  return (units * size) / 1000;
}

/** Cut text to a width, ending in an ellipsis. */
export function fitText(text, maxWidth, size, bold = false) {
  if (textWidth(text, size, bold) <= maxWidth) return text;
  const chars = Array.from(text);
  while (chars.length && textWidth(`${chars.join("")}…`, size, bold) > maxWidth) chars.pop();
  return `${chars.join("").trimEnd()}…`;
}

/** Greedy word wrap. A word wider than the line stays whole. */
export function wrapText(text, maxWidth, size, bold = false) {
  const lines = [];
  let line = "";
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next, size, bold) > maxWidth) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** Width, height and colour components, from the start of a JPEG. */
export async function jpegInfo(blob) {
  const bytes = new Uint8Array(await blob.slice(0, 256 * 1024).arrayBuffer());
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error("The image is not a JPEG.");
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) break;
    const marker = bytes[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    // Start of frame: C0 to CF, apart from the table markers C4, C8 and CC.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (bytes[i + 5] << 8) | bytes[i + 6], width: (bytes[i + 7] << 8) | bytes[i + 8], components: bytes[i + 9] };
    }
    i += 2 + ((bytes[i + 2] << 8) | bytes[i + 3]);
  }
  throw new Error("Couldn't read the JPEG's size.");
}

/** Drawing commands for one page. Coordinates are points from the bottom left. */
export class Content {
  ops = [];
  images = new Map();
  fonts = false;
  opacities = new Set();

  raw(op) {
    this.ops.push(op);
    return this;
  }
  save() {
    return this.raw("q");
  }
  restore() {
    return this.raw("Q");
  }
  fill(gray) {
    return this.raw(`${num(gray)} g`);
  }
  stroke(gray, width) {
    return this.raw(`${num(gray)} G ${num(width)} w`);
  }
  /** How solid fills are from here on, 0 to 1. */
  opacity(value) {
    this.opacities.add(value);
    return this.raw(`/G${Math.round(value * 100)} gs`);
  }
  rect(x, y, w, h, op = "f") {
    return this.raw(`${nums([x, y, w, h])} re ${op}`);
  }
  clip(x, y, w, h) {
    return this.rect(x, y, w, h, "W n");
  }
  line(x1, y1, x2, y2) {
    return this.raw(`${nums([x1, y1])} m ${nums([x2, y2])} l S`);
  }
  /** Draw an image with its bottom left at (x, y). A negative w or h mirrors it. */
  image(ref, x, y, w, h) {
    this.images.set(ref.name, ref);
    return this.raw(`q ${nums([w, 0, 0, h, x, y])} cm /${ref.name} Do Q`);
  }
  text(text, x, y, size, { bold = false, gray = 0, align = "left" } = {}) {
    this.fonts = true;
    const width = align === "left" ? 0 : textWidth(text, size, bold);
    const left = align === "center" ? x - width / 2 : align === "right" ? x - width : x;
    return this.raw(`BT /${bold ? "F2" : "F1"} ${num(size)} Tf ${num(gray)} g ${nums([left, y])} Td ${literal(encodeText(text))} Tj ET`);
  }
}

export function createPdf({ title, author = "Mosaic", subject = "", date = new Date() } = {}) {
  const parts = [];
  const offsets = []; // by object number, from 1
  let length = 0;
  const pages = [];
  let fonts = null;
  let images = 0;

  const put = (part) => {
    const data = typeof part === "string" ? encoder.encode(part) : part;
    parts.push(data);
    length += data instanceof Blob ? data.size : data.byteLength;
  };
  const reserve = () => offsets.push(null);
  const open = (id) => {
    offsets[id - 1] = length;
    put(`${id} 0 obj\n`);
  };
  const object = (body, id = reserve()) => {
    open(id);
    put(`${body}\nendobj\n`);
    return id;
  };
  const stream = (dict, data, id = reserve()) => {
    const bytes = typeof data === "string" ? encoder.encode(data) : data;
    open(id);
    put(`<< ${dict} /Length ${bytes instanceof Blob ? bytes.size : bytes.byteLength} >>\nstream\n`);
    put(bytes);
    put("\nendstream\nendobj\n");
    return id;
  };

  put("%PDF-1.6\n");
  put(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // marks the file as binary
  const catalogId = reserve();
  const pagesId = reserve();

  function fontResources() {
    if (!fonts) {
      const differences = Object.values(MACRONS).map(([code, name]) => `${code} /${name}`).join(" ");
      const encoding = object(`<< /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [${differences}] >>`);
      const font = (name) => object(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding ${encoding} 0 R >>`);
      fonts = `<< /F1 ${font("Helvetica")} 0 R /F2 ${font("Helvetica-Bold")} 0 R >>`;
    }
    return fonts;
  }

  return {
    /** Add a JPEG once; draw it on any page as often as needed. */
    async jpeg(blob) {
      const { width, height, components } = await jpegInfo(blob);
      const colour = components === 1 ? "/DeviceGray" : components === 3 ? "/DeviceRGB" : null;
      if (!colour) throw new Error("Only grey and RGB JPEGs can go in the PDF.");
      const id = stream(
        `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${colour} /BitsPerComponent 8 /Filter /DCTDecode /Interpolate true`,
        blob
      );
      return { id, name: `Im${++images}`, width, height };
    },

    /**
     * @param {{width:number,height:number,trim?:number[],bleed?:number[],content:Content}} page
     * sizes and boxes in points; boxes are [x0, y0, x1, y1]
     */
    page({ width, height, trim, bleed, content }) {
      const unit = Math.max(1, Math.ceil(Math.max(width, height) / MAX_PAGE_UNITS));
      const box = (b) => `[${nums(b.map((v) => v / unit))}]`;
      const ops = (unit > 1 ? [`${num(1 / unit)} 0 0 ${num(1 / unit)} 0 0 cm`] : []).concat(content.ops).join("\n");
      const contentId = stream("", ops);
      const resources = [];
      if (content.images.size) resources.push(`/XObject << ${[...content.images.values()].map((i) => `/${i.name} ${i.id} 0 R`).join(" ")} >>`);
      if (content.opacities.size) resources.push(`/ExtGState << ${[...content.opacities].map((v) => `/G${Math.round(v * 100)} << /ca ${num(v)} >>`).join(" ")} >>`);
      if (content.fonts) resources.push(`/Font ${fontResources()}`);
      const media = [0, 0, width, height];
      pages.push(
        object(
          `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox ${box(media)} /CropBox ${box(media)} /BleedBox ${box(bleed ?? media)} /TrimBox ${box(trim ?? media)}` +
            `${unit > 1 ? ` /UserUnit ${unit}` : ""} /Resources << ${resources.join(" ")} >> /Contents ${contentId} 0 R >>`
        )
      );
    },

    finish() {
      object(`<< /Type /Pages /Kids [${pages.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`, pagesId);
      // Viewers and labs should never rescale a page to fit the paper.
      object(`<< /Type /Catalog /Pages ${pagesId} 0 R /ViewerPreferences << /PrintScaling /None /DisplayDocTitle true >> >>`, catalogId);
      const stamp = `D:${date.toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z`;
      const info = object(
        `<< /Title ${textString(title ?? "")} /Author ${textString(author)} /Subject ${textString(subject)} /Creator ${textString("Mosaic")} /Producer ${textString("Mosaic")} /CreationDate (${stamp}) /Trapped /False >>`
      );
      const id = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
      const xref = length;
      put(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
      put(offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join(""));
      put(`trailer\n<< /Size ${offsets.length + 1} /Root ${catalogId} 0 R /Info ${info} 0 R /ID [<${id}> <${id}>] >>\nstartxref\n${xref}\n%%EOF\n`);
      return new Blob(parts, { type: "application/pdf" });
    },
  };
}
