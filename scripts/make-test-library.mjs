#!/usr/bin/env node
/**
 * A big photo library of drawn pictures, for measuring the studio:
 *
 *   node scripts/make-test-library.mjs --out /tmp/library --count 1500 --zips 300,800,1500
 *
 * --zips-only remakes the ZIPs from a library already made.
 *
 * Mostly 12 MP JPEGs in every EXIF orientation, with a few 48 MP, panoramas,
 * tiny pictures, transparent PNGs, near-copies, and broken, empty and
 * misnamed files. Any first N files hold the same mix. Nothing here is a real
 * photo; delete the folder when you're done. It takes about 2 MB a picture.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import zlib from "node:zlib";
import sharp from "sharp";

const { values } = parseArgs({
  options: { out: { type: "string" }, count: { type: "string", default: "1500" }, zips: { type: "string", default: "" }, jobs: { type: "string", default: "3" }, "zips-only": { type: "boolean", default: false } },
});
if (!values.out) throw new Error("Say where with --out <folder>. Keep it outside the repository.");
const out = path.resolve(values.out);
const files = path.join(out, "files");
const count = Number(values.count);
sharp.concurrency(1);

function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A small drawing that is different for every seed: a gradient and some blobs. */
function sketch(seed, w = 96, h = 72) {
  const rnd = random(seed);
  const data = Buffer.alloc(w * h * 3);
  const colour = () => [rnd() * 255, rnd() * 255, rnd() * 255];
  const [from, to] = [colour(), colour()];
  const blobs = Array.from({ length: 9 }, () => ({ x: rnd() * w, y: rnd() * h, rx: 4 + rnd() * w * 0.3, ry: 4 + rnd() * h * 0.3, c: colour() }));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let c = from.map((v, i) => v + (to[i] - v) * (x / w));
      for (const b of blobs) if (((x - b.x) / b.rx) ** 2 + ((y - b.y) / b.ry) ** 2 < 1) c = b.c;
      data.set(c.map(Math.round), (y * w + x) * 3);
    }
  }
  return sharp(data, { raw: { width: w, height: h, channels: 3 } });
}

/** Camera-like grain, so the files weigh about what a phone's do. */
const GRAIN = (() => {
  const rnd = random(7);
  return Int8Array.from({ length: 4 << 20 }, () => Math.round((rnd() - 0.5) * 22));
})();

async function picture(seed, width, height, { brighten = 0 } = {}) {
  const data = await sketch(seed).resize(width, height, { fit: "fill", kernel: "cubic" }).raw().toBuffer();
  let at = (seed * 104729) % GRAIN.length;
  for (let i = 0; i < data.length; i++) {
    const v = data[i] + GRAIN[at] + brighten;
    data[i] = v < 0 ? 0 : v > 255 ? 255 : v;
    if (++at === GRAIN.length) at = 0;
  }
  return sharp(data, { raw: { width, height, channels: 3 } });
}

const jpeg = (image, orientation) => image.jpeg({ quality: 82 }).withMetadata({ orientation }).toBuffer();

/** What file number i is. Every hundred files hold the same mix. */
function kindOf(i) {
  const at = i % 100;
  return {
    11: "huge", 23: "panorama", 31: "tiny", 37: "png", 41: "near", 43: "broken", 53: "empty", 61: "text", 67: "misnamed", 71: "stray", 87: "png",
  }[at] ?? "photo";
}

async function make(i) {
  const kind = kindOf(i);
  const n = String(i).padStart(5, "0");
  const orientation = (i % 8) + 1;
  // Turned a quarter, the stored picture is portrait, as a phone held upright gives.
  let name = `IMG_${n}.jpg`;
  let data;
  if (kind === "photo") data = await jpeg(await picture(i, 4032, 3024), orientation);
  else if (kind === "huge") data = await jpeg(await picture(i, 8064, 6048), orientation);
  else if (kind === "panorama") data = await jpeg(await picture(i, 12000, 3000), 1);
  else if (kind === "tiny") data = await jpeg(await picture(i, i % 200 === 31 ? 64 : 9, i % 200 === 31 ? 48 : 7), 1);
  else if (kind === "near") data = await jpeg(await picture(i - 1, 4032, 3024, { brighten: 4 }), ((i - 1) % 8) + 1);
  else if (kind === "png") {
    name = `IMG_${n}.png`;
    const rgb = await (await picture(i, 2000, 1500)).raw().toBuffer();
    const alpha = await sharp(Buffer.from('<svg width="2000" height="1500"><ellipse cx="1000" cy="750" rx="900" ry="700" fill="#fff"/></svg>'))
      .extractChannel(3).raw().toBuffer();
    data = await sharp(rgb, { raw: { width: 2000, height: 1500, channels: 3 } })
      .joinChannel(alpha, { raw: { width: 2000, height: 1500, channels: 1 } }).png({ compressionLevel: 3 }).toBuffer();
  } else if (kind === "broken") data = (await jpeg(await picture(i, 4032, 3024), 1)).subarray(0, 700);
  else if (kind === "empty") data = Buffer.alloc(0);
  else if (kind === "text") data = Buffer.from("This is not a picture.\n".repeat(20));
  else if (kind === "misnamed") data = await (await picture(i, 1600, 1200)).png().toBuffer();
  else {
    name = `notes_${n}.txt`;
    data = Buffer.from("A stray file.\n");
  }
  await fs.writeFile(path.join(files, name), data);
  return { name, kind, bytes: data.length };
}

/** A deflated ZIP, like a download, written entry by entry so it never sits in memory. */
async function writeZip(to, names) {
  const zip = await fs.open(to, "w");
  const central = [];
  let offset = 0;
  for (const name of names) {
    const data = await fs.readFile(path.join(files, name));
    const body = zlib.deflateRawSync(data, { level: 1 });
    const nameBytes = Buffer.from(name);
    // Version 2.0, deflate, then CRC and the two sizes: the same in both headers.
    const facts = Buffer.alloc(26);
    facts.writeUInt16LE(20, 0);
    facts.writeUInt16LE(8, 4);
    facts.writeUInt32LE(zlib.crc32(data), 10);
    facts.writeUInt32LE(body.length, 14);
    facts.writeUInt32LE(data.length, 18);
    facts.writeUInt16LE(nameBytes.length, 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04"), facts, nameBytes]);
    const entry = Buffer.alloc(46);
    entry.write("PK\x01\x02");
    entry.writeUInt16LE(20, 4);
    facts.copy(entry, 6);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    await zip.write(local);
    await zip.write(body);
    offset += local.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06");
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  await zip.write(directory);
  await zip.write(end);
  await zip.close();
  return offset + directory.length + end.length;
}

async function makeAll() {
  await fs.mkdir(files, { recursive: true });
  const made = new Array(count);
  let next = 0;
  let done = 0;
  await Promise.all(Array.from({ length: Number(values.jobs) }, async () => {
    while (next < count) {
      const i = next++;
      made[i] = await make(i);
      if (++done % 100 === 0) console.log(`${done} of ${count}`);
    }
  }));
  await fs.writeFile(path.join(out, "manifest.json"), JSON.stringify(made));
  console.log(`${count} files, ${(made.reduce((n, f) => n + f.bytes, 0) / 1e9).toFixed(2)} GB`);
  return made;
}

const made = values["zips-only"] ? JSON.parse(await fs.readFile(path.join(out, "manifest.json"), "utf8")) : await makeAll();
for (const size of values.zips.split(",").filter(Boolean).map(Number)) {
  const zip = path.join(out, `library-${size}.zip`);
  console.log(`${zip}: ${await writeZip(zip, made.slice(0, size).map((f) => f.name))} bytes`);
}
