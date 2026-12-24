/**
 * A small ZIP writer. No DOM. Files are stored as they are (JPEGs and PDFs don't
 * shrink), and referenced as Blobs, so a set of large panels is never copied
 * into memory: only read once, a piece at a time, for its checksum.
 */

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const PIECE = 4 * 1024 * 1024;
const LIMIT = 0xffffffff;

export async function crc32(blob) {
  let c = 0xffffffff;
  for (let at = 0; at < blob.size; at += PIECE) {
    const bytes = new Uint8Array(await blob.slice(at, at + PIECE).arrayBuffer());
    for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** DOS date and time, as ZIP keeps them. */
function stamp(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    day: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * @param {{name:string,blob:Blob}[]} files
 * @param {{date?:Date,onFile?:(done:number,total:number)=>Promise<void>|void}} [o] onFile may throw to cancel
 */
export async function makeZip(files, { date = new Date(), onFile } = {}) {
  const { time, day } = stamp(date);
  const parts = [];
  const directory = [];
  let offset = 0;
  let directorySize = 0;
  for (const [n, { name, blob }] of files.entries()) {
    const nameBytes = new TextEncoder().encode(name);
    const crc = await crc32(blob);
    // The same 26 bytes sit in the file's own header and in the directory.
    const shared = (view, at) => {
      view.setUint16(at, 20, true); // needs ZIP 2.0
      view.setUint16(at + 2, 0x0800, true); // names are UTF-8
      view.setUint16(at + 6, time, true);
      view.setUint16(at + 8, day, true);
      view.setUint32(at + 10, crc, true);
      view.setUint32(at + 14, blob.size, true);
      view.setUint32(at + 18, blob.size, true);
      view.setUint16(at + 22, nameBytes.length, true);
    };
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    shared(local, 4);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    shared(entry, 6);
    entry.setUint32(42, offset, true);
    parts.push(local.buffer, nameBytes, blob);
    directory.push(entry.buffer, nameBytes);
    offset += 30 + nameBytes.length + blob.size;
    directorySize += 46 + nameBytes.length;
    if (offset + directorySize > LIMIT) throw new Error("Those files are over 4 GB together, too large for one ZIP. Save the panels one at a time.");
    await onFile?.(n + 1, files.length);
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end.buffer], { type: "application/zip" });
}
