/**
 * Minimal browser ZIP reader for photo archives (Google Photos downloads etc.).
 * Supports stored (method 0) and deflate (method 8) entries via the browser's
 * native DecompressionStream("deflate-raw"). No third-party dependency needed.
 *
 * Only the directory is read up front. Each photo is sliced out of the file when
 * it is needed, so a 2 GB archive never has to fit in memory.
 */
import { IMAGE_EXTS } from "./imaging.js";
import { basename, extOf } from "./library.js";

const MIME = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
  gif: "image/gif", avif: "image/avif", heic: "image/heic", heif: "image/heic",
};
const MAX_ENTRY_BYTES = 512 * 1024 * 1024;

async function view(blob, start, end) {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

/**
 * @param {Blob} blob
 * @param {string} prefix folder name for the entries' paths
 * @returns {Promise<{entries: {path: string, load: () => Promise<Blob>}[], skipped: number}>}
 */
export async function readZipEntries(blob, prefix = "archive") {
  if (blob.size < 22) throw new Error("The ZIP file is empty or incomplete.");

  // The end record sits before an optional comment of up to 64 KB.
  const tailStart = Math.max(0, blob.size - 65557);
  const tail = await view(blob, tailStart, blob.size);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("The ZIP file is incomplete. Try downloading it again.");

  const count = tail.getUint16(end + 10, true);
  const dirSize = tail.getUint32(end + 12, true);
  const dirStart = tail.getUint32(end + 16, true);
  if (count === 0xffff || dirStart === 0xffffffff || dirSize === 0xffffffff) {
    throw new Error("That ZIP is over 4 GB, which this app can't open. Unzip it and drop the folder instead.");
  }
  if (dirStart + dirSize > blob.size) throw new Error("The ZIP file is incomplete. Try downloading it again.");

  const dir = await view(blob, dirStart, dirStart + dirSize);
  const decoder = new TextDecoder("utf-8");
  const root = prefix.replace(/\/+$/, "");
  const entries = [];
  let skipped = 0;
  let pos = 0;

  for (let i = 0; i < count; i++) {
    if (pos + 46 > dir.byteLength || dir.getUint32(pos, true) !== 0x02014b50) break;
    const flags = dir.getUint16(pos + 8, true);
    const method = dir.getUint16(pos + 10, true);
    const size = dir.getUint32(pos + 20, true);
    const nameLen = dir.getUint16(pos + 28, true);
    const extraLen = dir.getUint16(pos + 30, true);
    const commentLen = dir.getUint16(pos + 32, true);
    const offset = dir.getUint32(pos + 42, true);
    const name = decoder.decode(new Uint8Array(dir.buffer, pos + 46, nameLen)).replace(/\\/g, "/");
    pos += 46 + nameLen + extraLen + commentLen;

    const parts = name.split("/");
    if (!name || name.endsWith("/") || parts.some((p) => p.startsWith(".") || p === "__MACOSX")) continue;
    const ext = extOf(name);
    if (!IMAGE_EXTS.has(ext)) continue;
    const encrypted = (flags & 1) !== 0;
    if (encrypted || (method !== 0 && method !== 8) || size > MAX_ENTRY_BYTES) {
      skipped++;
      continue;
    }
    entries.push({ path: `${root}/${name}`, load: () => loadEntry(blob, { offset, size, method, ext, name }) });
  }
  return { entries, skipped };
}

async function loadEntry(blob, { offset, size, method, ext, name }) {
  const broken = () => new Error(`${basename(name)} is damaged in the ZIP.`);
  if (offset + 30 > blob.size) throw broken();
  const local = await view(blob, offset, offset + 30);
  if (local.getUint32(0, true) !== 0x04034b50) throw broken();
  const start = offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
  if (start + size > blob.size) throw broken();
  const type = MIME[ext] || "application/octet-stream";
  const raw = blob.slice(start, start + size, type);
  if (method === 0) return raw;
  if (typeof DecompressionStream !== "function") {
    throw new Error("This browser can't unpack ZIP files. Unzip it and drop the folder instead.");
  }
  const data = await new Response(raw.stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer();
  return new Blob([data], { type });
}
