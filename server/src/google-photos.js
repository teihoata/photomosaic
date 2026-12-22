/**
 * Google Photos shared albums: link validation, allowlisted fetching, album
 * listing and thumbnail streaming. Web-standard APIs only, so the same code
 * runs on Cloudflare Workers and Node 20+.
 *
 * Google has no public API for reading someone's shared album, so listing uses
 * the same request the public album page makes. If Google changes it, album
 * import stops with `upstream_changed` and the ZIP route in the app still works.
 */

export const ALLOWED_HOSTS = Object.freeze([
  "photos.app.goo.gl",
  "photos.google.com",
  "lh3.googleusercontent.com",
]);

/** Longest-edge sizes the app may ask for. Never the original photo. */
export const IMAGE_SIZES = Object.freeze([256, 320, 400, 640, 800]);

const RPC_ID = "snAcKc";
const RPC_URL = `https://photos.google.com/_/PhotosUi/data/batchexecute?rpcids=${RPC_ID}`;
const VIDEO_KEY = "76647426";
const MAX_REDIRECTS = 4;
const MAX_ALBUM_BYTES = 12 * 1024 * 1024;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 15000;

const SHORT_PATH = /^\/([A-Za-z0-9]{6,64})\/?$/;
const SHARE_PATH = /^\/(?:u\/\d+\/)?share\/([A-Za-z0-9_-]{10,200})(?:\/.*)?$/;
const KEY = /^[A-Za-z0-9_-]{6,200}$/;
const PAGE_TOKEN = /^[A-Za-z0-9_\-+/=]{1,2000}$/;
const IMAGE_ID = /^[A-Za-z0-9_-]{20,1000}$/;
const IMAGE_URL = /^https:\/\/lh3\.googleusercontent\.com\/pw\/([A-Za-z0-9_-]{20,1000})(?:=.*)?$/;

export class ProxyError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = "ProxyError";
    this.code = code;
    this.status = status;
  }
}

const invalidLink = () =>
  new ProxyError(
    "invalid_link",
    400,
    "That isn't a Google Photos shared album link. It should start with https://photos.app.goo.gl/ or https://photos.google.com/share/."
  );
const notFound = () =>
  new ProxyError("not_found", 404, "Google Photos has no shared album at that link. It may have been deleted or sharing was turned off.");
const privateAlbum = () =>
  new ProxyError("private_album", 403, "That album is private. In Google Photos, open it and choose Share, then Create link.");
const upstreamChanged = () =>
  new ProxyError("upstream_changed", 502, "Google Photos sent something this app doesn't understand.");

/** Parse and allowlist any URL before it is fetched. This is the SSRF guard. */
export function assertAllowedUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw invalidLink();
  }
  if (
    url.protocol !== "https:" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    !ALLOWED_HOSTS.includes(url.hostname)
  ) {
    throw new ProxyError("blocked_host", 400, "Only Google Photos shared albums can be loaded.");
  }
  return url;
}

/** @returns {{kind:"short",url:string}|{kind:"share",id:string,key:string}} */
export function parseAlbumLink(value) {
  if (typeof value !== "string" || value.length > 600) throw invalidLink();
  const url = assertAllowedUrl(value.trim());
  if (url.hostname === "photos.app.goo.gl") {
    const m = SHORT_PATH.exec(url.pathname);
    if (!m) throw invalidLink();
    return { kind: "short", url: `https://photos.app.goo.gl/${m[1]}` };
  }
  if (url.hostname === "photos.google.com") {
    if (/^\/(?:u\/\d+\/)?album\//.test(url.pathname)) throw privateAlbum();
    const m = SHARE_PATH.exec(url.pathname);
    const key = url.searchParams.get("key") || "";
    if (!m || !KEY.test(key)) throw invalidLink();
    return { kind: "share", id: m[1], key };
  }
  throw invalidLink();
}

export function shareUrl({ id, key }) {
  return `https://photos.google.com/share/${id}?key=${key}`;
}

async function allowedFetch(url, init, { fetchImpl, signal }) {
  const safe = assertAllowedUrl(url);
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    // Redirects are never followed automatically: each hop is re-checked.
    return await fetchImpl(safe.href, {
      ...init,
      redirect: "manual",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (err) {
    if (timeout.aborted) throw new ProxyError("upstream_timeout", 504, "Google Photos took too long to answer.");
    if (signal && signal.aborted) throw err;
    throw new ProxyError("upstream_error", 502, "Google Photos couldn't be reached.");
  }
}

function discard(res) {
  if (res.body) res.body.cancel().catch(() => {});
}

async function readText(res, maxBytes) {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new ProxyError("upstream_error", 502, "Google Photos sent an unexpectedly large answer.");
    }
    text += decoder.decode(value, { stream: true });
  }
}

function throwForStatus(status) {
  if (status === 404 || status === 410) throw notFound();
  if (status === 401 || status === 403) throw privateAlbum();
  if (status === 429) throw new ProxyError("upstream_busy", 503, "Google Photos is busy. Wait a minute, then try again.");
  throw new ProxyError("upstream_error", 502, "Google Photos had a problem. Try again shortly.");
}

async function resolveShortLink(startUrl, ctx) {
  let url = startUrl;
  for (let hop = 0; hop < MAX_REDIRECTS; hop++) {
    const res = await allowedFetch(url, {}, ctx);
    discard(res);
    if (res.status < 300 || res.status > 399) {
      if (res.status >= 400) throwForStatus(res.status);
      throw notFound();
    }
    const location = res.headers.get("location");
    if (!location) throw upstreamChanged();
    const next = new URL(location, url);
    if (next.hostname === "accounts.google.com") throw privateAlbum();
    const link = parseAlbumLink(next.href);
    if (link.kind === "share") return link;
    url = link.url;
  }
  throw upstreamChanged();
}

/** Turn Google's album array into the small shape the app needs. */
export function normaliseAlbum(data) {
  if (!Array.isArray(data) || !(data[1] === null || Array.isArray(data[1]))) throw upstreamChanged();
  const photos = [];
  let videos = 0;
  let unreadable = 0;
  for (const item of data[1] || []) {
    const media = Array.isArray(item) ? item[1] : null;
    const m = Array.isArray(media) && typeof media[0] === "string" ? IMAGE_URL.exec(media[0]) : null;
    if (!m) {
      unreadable++;
      continue;
    }
    const extra = item[item.length - 1];
    if (extra && typeof extra === "object" && !Array.isArray(extra) && VIDEO_KEY in extra) {
      videos++;
      continue;
    }
    photos.push({ id: m[1], w: Number(media[1]) || 0, h: Number(media[2]) || 0 });
  }
  if (photos.length === 0 && unreadable > 0) throw upstreamChanged();
  const title = Array.isArray(data[3]) && typeof data[3][1] === "string" ? data[3][1].slice(0, 200) : "";
  const next = typeof data[2] === "string" && PAGE_TOKEN.test(data[2]) ? data[2] : null;
  return { title, photos, videos, next };
}

/** Decode a batchexecute answer. */
export function parseRpcResponse(text) {
  const line = text.split("\n").find((l) => l.startsWith("[["));
  let entry;
  try {
    entry = JSON.parse(line).find((e) => Array.isArray(e) && e[0] === "wrb.fr" && e[1] === RPC_ID);
  } catch {
    throw upstreamChanged();
  }
  if (!entry) throw upstreamChanged();
  if (typeof entry[2] !== "string") {
    const code = Array.isArray(entry[5]) ? entry[5][0] : 0;
    if (code === 5) throw notFound();
    if (code === 7 || code === 16) throw privateAlbum();
    throw upstreamChanged();
  }
  try {
    return normaliseAlbum(JSON.parse(entry[2]));
  } catch (err) {
    throw err instanceof ProxyError ? err : upstreamChanged();
  }
}

/** Load one page (up to about 300 items) of a shared album. */
export async function fetchAlbumPage(link, pageToken, ctx) {
  let album = parseAlbumLink(link);
  if (pageToken && !PAGE_TOKEN.test(pageToken)) {
    throw new ProxyError("bad_request", 400, "That album page is not valid.");
  }
  if (album.kind === "short") album = await resolveShortLink(album.url, ctx);
  const request = JSON.stringify([album.id, pageToken || null, null, album.key]);
  const res = await allowedFetch(
    RPC_URL,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: new URLSearchParams({ "f.req": JSON.stringify([[[RPC_ID, request, null, "generic"]]]) }).toString(),
    },
    ctx
  );
  if (res.status !== 200) {
    discard(res);
    throwForStatus(res.status);
  }
  const page = parseRpcResponse(await readText(res, MAX_ALBUM_BYTES));
  return { url: shareUrl(album), ...page };
}

/** Stream one resized thumbnail. Only an image id is accepted, never a URL. */
export async function fetchImage(id, size, ctx) {
  if (!IMAGE_ID.test(id) || !IMAGE_SIZES.includes(size)) {
    throw new ProxyError("bad_request", 400, "That photo request is not valid.");
  }
  // -rw: WebP, about a third of the JPEG's bytes. Not cropped, so the app's own
  // face-friendly crop still decides what stays in the tile.
  const res = await allowedFetch(`https://lh3.googleusercontent.com/pw/${id}=w${size}-h${size}-rw`, {}, ctx);
  const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const length = Number(res.headers.get("content-length") || 0);
  if (res.status !== 200) {
    discard(res);
    throwForStatus(res.status);
  }
  if (!/^image\/(webp|jpeg|png|gif|avif)$/.test(type) || length > MAX_IMAGE_BYTES) {
    discard(res);
    throw upstreamChanged();
  }
  return { body: res.body, type };
}
