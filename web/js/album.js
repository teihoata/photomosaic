/**
 * Google Photos shared albums, from the browser's side: checks the pasted link
 * and talks to the small proxy in /server. Google's album pages can't be read
 * directly from another website, which is why the proxy exists.
 */

export const MAX_ALBUM_PHOTOS = 5000;
const SERVICE = "mosaic-album-proxy";
const SIZES = [256, 320, 400, 640, 800];
const MIN_SHORT_SIDE = 200; // tiles are prepared at 200 px

export class AlbumError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AlbumError";
    this.code = code;
  }
}

/** Find a shared album link in pasted text, which may be a whole share message. */
export function extractAlbumLink(text) {
  const value = String(text || "").trim();
  if (!value) throw new AlbumError("empty", "Paste a Google Photos shared album link first.");
  const found = /(?:https?:\/\/)?(?:photos\.app\.goo\.gl|photos\.google\.com)\/[^\s<>"']+/i.exec(value);
  if (found) {
    const raw = found[0].replace(/[).,;!]+$/, "");
    let url = null;
    try {
      url = new URL(/^https?:/i.test(raw) ? raw.replace(/^http:/i, "https:") : `https://${raw}`);
    } catch {
      /* handled below */
    }
    if (url && url.hostname === "photos.app.goo.gl" && /^\/[A-Za-z0-9]{6,64}\/?$/.test(url.pathname)) {
      return `https://photos.app.goo.gl${url.pathname.replace(/\/$/, "")}`;
    }
    if (url && url.hostname === "photos.google.com") {
      const share = /^\/(?:u\/\d+\/)?share\/([A-Za-z0-9_-]{10,200})/.exec(url.pathname);
      const key = url.searchParams.get("key") || "";
      if (share && /^[A-Za-z0-9_-]{6,200}$/.test(key)) {
        return `https://photos.google.com/share/${share[1]}?key=${key}`;
      }
      if (/^\/(?:u\/\d+\/)?(?:album|albums|photo|share)(?:\/|$)/.test(url.pathname)) {
        throw new AlbumError(
          "private_album",
          "That is the album's private address, which only you can open. In Google Photos choose Share, then Create link, and paste that link."
        );
      }
    }
  }
  throw new AlbumError(
    "invalid_link",
    "That isn't a Google Photos shared album link. It should start with https://photos.app.goo.gl/ or https://photos.google.com/share/."
  );
}

/** Turn the site setting into a base URL, or null when albums are switched off. */
export function resolveApiBase(setting, pageUrl) {
  const value = String(setting ?? "auto").trim();
  if (!value || value === "off") return null;
  const page = new URL(pageUrl);
  if (value === "auto") return /^https?:$/.test(page.protocol) ? `${page.origin}/api` : null;
  let url;
  try {
    url = new URL(value, page);
  } catch {
    return null;
  }
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
  if (url.protocol !== "https:" && !local && url.origin !== page.origin) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "").replace(/\/api$/, "")}/api`;
}

/** Smallest download whose short side still fills a tile. */
export function pickSize({ w, h }) {
  const ratio = w > 0 && h > 0 ? Math.min(w, h) / Math.max(w, h) : 0.6;
  return SIZES.find((s) => s * ratio >= MIN_SHORT_SIDE) || SIZES[SIZES.length - 1];
}

function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function createAlbumClient(base, { fetchImpl = (...a) => fetch(...a), sleep = abortableSleep } = {}) {
  /** One request, waiting and retrying when the proxy is busy or hiccups. */
  async function request(path, { signal, onWait } = {}) {
    for (let attempt = 0; ; attempt++) {
      let res = null;
      try {
        res = await fetchImpl(`${base}${path}`, { signal, credentials: "omit", referrerPolicy: "no-referrer" });
      } catch (err) {
        if (signal && signal.aborted) throw err;
      }
      if (res && res.ok) return res;
      const retryable = !res || res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= 2) {
        if (!res) throw new AlbumError("offline", "Couldn't reach the album service. Check your connection and try again.");
        const body = await res.json().catch(() => null);
        const error = (body && body.error) || {};
        throw new AlbumError(error.code || "failed", error.message || "The album service had a problem. Try again shortly.");
      }
      const limited = res && res.status === 429;
      const seconds = limited ? Math.min(60, Number(res.headers.get("retry-after")) || 10) : attempt + 1;
      if (limited && onWait) onWait(seconds);
      await sleep(seconds * 1000, signal);
    }
  }

  return {
    /** Is the proxy really there? A static site may answer any address with a page. */
    async check() {
      try {
        const res = await fetchImpl(`${base}/health`, { credentials: "omit", signal: AbortSignal.timeout(8000) });
        const body = res.ok ? await res.json() : null;
        return Boolean(body && body.service === SERVICE);
      } catch {
        return false;
      }
    },

    /** List every photo in the album, one page at a time. */
    async list(link, { signal, onProgress, onWait, max = MAX_ALBUM_PHOTOS } = {}) {
      const photos = new Map();
      let title = "";
      let videos = 0;
      let url = link;
      let page = null;
      do {
        const query = new URLSearchParams(page ? { url, page } : { url });
        const data = await (await request(`/album?${query}`, { signal, onWait })).json();
        const before = photos.size;
        for (const photo of data.photos) photos.set(photo.id, photo);
        title = title || data.title;
        videos += data.videos;
        url = data.url;
        // A page that adds nothing would loop for ever.
        page = photos.size > before || data.videos > 0 ? data.next : null;
        if (page && page === query.get("page")) page = null;
        if (onProgress) onProgress(photos.size);
      } while (page && photos.size < max);
      if (photos.size === 0) {
        throw new AlbumError("empty_album", videos ? "That album only has videos. Mosaic needs photos." : "That album has no photos in it yet.");
      }
      const all = [...photos.values()];
      return { title: title || "Google Photos album", videos, truncated: Boolean(page) || all.length > max, photos: all.slice(0, max) };
    },

    /** Download one small thumbnail. */
    async photo(photo, { signal, onWait } = {}) {
      return (await request(`/image/${photo.id}?s=${pickSize(photo)}`, { signal, onWait })).blob();
    },
  };
}
