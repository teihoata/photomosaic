/** A stand-in for Google Photos, shaped like its real answers. */
import zlib from "node:zlib";

export const ALBUM_ID = "AF1QipTestAlbumTestAlbumTestAlbum";
export const KEY = "dGVzdGtleXRlc3RrZXk";
export const SHORT = "https://photos.app.goo.gl/TestAlbum1234567";
export const SHARE = `https://photos.google.com/share/${ALBUM_ID}?key=${KEY}`;

export function item(name, { w = 4000, h = 3000, video = false } = {}) {
  const url = `https://lh3.googleusercontent.com/pw/${name.padEnd(40, "_")}`;
  return [`AF1Qip${name}`, [url, w, h], 1654438609331, name, video ? { 76647426: [1000] } : { 15: 1 }];
}

export function rpcBody(data) {
  return `)]}'\n\n${JSON.stringify([["wrb.fr", "snAcKc", JSON.stringify(data), null, null, null, "generic"], ["di", 1]])}`;
}

export function fakeGoogle({ pages = [{ items: [item("a")] }], title = "Test album", redirectTo = SHARE, shortStatus = 302, imageType = "image/webp", image = "img", rpcText } = {}) {
  const calls = [];
  return {
    calls,
    async fetch(url, init) {
      calls.push({ url, init });
      const { hostname } = new URL(url);
      if (hostname === "photos.app.goo.gl") {
        return new Response(null, { status: shortStatus, headers: shortStatus === 302 ? { location: redirectTo } : {} });
      }
      if (hostname === "lh3.googleusercontent.com") return new Response(image, { headers: { "content-type": imageType } });
      const token = JSON.parse(JSON.parse(new URLSearchParams(init.body).get("f.req"))[0][0][1])[1];
      const index = token ? pages.findIndex((p) => p.next === token) + 1 : 0;
      const page = pages[index];
      return new Response(rpcText ?? rpcBody([null, page.items, page.next || "", [ALBUM_ID, title]]));
    },
  };
}

/** Build a ZIP in memory. */
export function makeZip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, data, deflate = false, flags = 0 } of files) {
    const nameBytes = Buffer.from(name);
    const body = deflate ? zlib.deflateRawSync(data) : Buffer.from(data);
    const method = deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt16LE(nameBytes.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(flags, 8);
    dir.writeUInt16LE(method, 10);
    dir.writeUInt32LE(body.length, 20);
    dir.writeUInt16LE(nameBytes.length, 28);
    dir.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, body);
    central.push(dir, nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }
  const dirBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dirBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Blob([...locals, dirBytes, end]);
}
