/**
 * Minimal browser ZIP reader for photo archives (Google Photos downloads etc.).
 * Supports stored (method 0) and deflate (method 8) entries via the browser's
 * native DecompressionStream("deflate-raw"). No third-party dependency needed.
 */
import { IMAGE_EXTS } from "./imaging.js";

function extOf(name) {
  const m = /\.([^./\\]+)$/.exec(name);
  return m ? m[1].toLowerCase() : "";
}

function mimeFor(ext) {
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  if (ext === "avif") return "image/avif";
  if (ext === "heic" || ext === "heif") return "image/heic";
  return "application/octet-stream";
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream !== "function") {
    throw new Error("This browser cannot unpack compressed ZIP files.");
  }
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function readZipFiles(arrayBuffer, prefix = "archive") {
  const bytes = new Uint8Array(arrayBuffer);
  const dv = new DataView(arrayBuffer);
  if (bytes.length < 22) throw new Error("ZIP file is empty or truncated.");

  // Locate End Of Central Directory record (search backwards up to 64KB comment).
  const minPos = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Could not find the ZIP directory.");

  const entryCount = dv.getUint16(eocd + 10, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  const decoder = new TextDecoder("utf-8");
  const files = [];
  let pos = cdOffset;

  for (let e = 0; e < entryCount; e++) {
    if (pos + 46 > bytes.length || dv.getUint32(pos, true) !== 0x02014b50) break;
    const method = dv.getUint16(pos + 10, true);
    const compressedSize = dv.getUint32(pos + 20, true);
    const nameLen = dv.getUint16(pos + 28, true);
    const extraLen = dv.getUint16(pos + 30, true);
    const commentLen = dv.getUint16(pos + 32, true);
    const localOffset = dv.getUint32(pos + 42, true);
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen)).replace(/\\/g, "/");
    pos += 46 + nameLen + extraLen + commentLen;

    if (!name || name.endsWith("/")) continue;
    if (name.startsWith("__MACOSX/") || name.includes("/__MACOSX/")) continue;
    if (name.split("/").some((seg) => seg.startsWith("."))) continue;
    const ext = extOf(name);
    if (!IMAGE_EXTS.has(ext)) continue;
    if (compressedSize > 512 * 1024 * 1024) continue; // skip absurdly large entries

    if (localOffset + 30 > bytes.length || dv.getUint32(localOffset, true) !== 0x04034b50) continue;
    const localNameLen = dv.getUint16(localOffset + 26, true);
    const localExtraLen = dv.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > bytes.length) continue;
    const raw = bytes.subarray(dataStart, dataStart + compressedSize);

    let data;
    if (method === 0) {
      data = raw;
    } else if (method === 8) {
      try {
        data = await inflateRaw(raw);
      } catch {
        continue;
      }
    } else {
      continue;
    }

    const base = name.split("/").pop();
    const blob = new Blob([data], { type: mimeFor(ext) });
    const file = new File([blob], base, { type: mimeFor(ext) });
    files.push({ file, path: `${prefix.replace(/\/+$/, "")}/${name}` });
  }

  return files;
}
