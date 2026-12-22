/**
 * HTTP surface of the shared-album proxy. Request in, Response out.
 *
 *   GET /api/health
 *   GET /api/album?url=<shared album link>[&page=<token>]
 *   GET /api/image/<image id>?s=320
 *
 * Nothing is written to disk or cached here, and links are never logged.
 */
import { ProxyError, fetchAlbumPage, fetchImage } from "./google-photos.js";

export const SERVICE = "mosaic-album-proxy";
export const DEFAULT_LIMITS = Object.freeze({ album: 30, image: 1500 });

export function parseOrigins(value) {
  return String(value || "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

/** Hosts only: a proxy in front may turn https into http on the way here. */
function sameHost(origin, url) {
  return URL.canParse(origin) && new URL(origin).host === url.host;
}

/**
 * @param {object} options
 * @param {string[]} options.allowedOrigins other sites allowed to call this one
 * @param {{album:{take:Function},image:{take:Function}}} options.limiters
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(line: object) => void} [options.log]
 */
export function createHandler({ allowedOrigins, limiters, fetchImpl = (...a) => fetch(...a), log = () => {} }) {
  return async function handle(request, clientId) {
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    const originOk = !origin || allowedOrigins.includes(origin) || sameHost(origin, url);
    const base = {
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
      "referrer-policy": "no-referrer",
      vary: "Origin",
    };
    if (origin && originOk) {
      base["access-control-allow-origin"] = origin;
      base["cross-origin-resource-policy"] = "cross-origin";
      base["access-control-expose-headers"] = "Retry-After";
    }
    const json = (status, body, extra = {}) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { ...base, "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
      });
    const fail = (err, extra) => json(err.status, { error: { code: err.code, message: err.message } }, extra);

    try {
      if (!originOk) throw new ProxyError("origin_not_allowed", 403, "This site isn't allowed to use this service.");
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: { ...base, "access-control-allow-methods": "GET", "access-control-max-age": "86400" },
        });
      }
      if (request.method !== "GET") throw new ProxyError("method_not_allowed", 405, "Only GET is supported.");
      if (url.pathname === "/api/health") return json(200, { ok: true, service: SERVICE });

      const image = /^\/api\/image\/([^/]+)$/.exec(url.pathname);
      const isAlbum = url.pathname === "/api/album";
      if (!image && !isAlbum) throw new ProxyError("no_such_route", 404, "Not found.");

      const { ok, retryAfter } = await limiters[isAlbum ? "album" : "image"].take(clientId);
      if (!ok) {
        return fail(new ProxyError("rate_limited", 429, "Too many requests. Wait a minute, then try again."), {
          "retry-after": String(retryAfter),
        });
      }

      const ctx = { fetchImpl, signal: request.signal };
      if (isAlbum) {
        const page = await fetchAlbumPage(url.searchParams.get("url") || "", url.searchParams.get("page") || "", ctx);
        return json(200, page);
      }
      const { body, type } = await fetchImage(image[1], Number(url.searchParams.get("s") || 320), ctx);
      return new Response(body, {
        status: 200,
        headers: { ...base, "content-type": type, "cache-control": "private, max-age=3600" },
      });
    } catch (err) {
      if (err instanceof ProxyError) {
        // Code only: the album link is the person's secret.
        if (err.status >= 500) log({ level: "warn", code: err.code });
        return fail(err);
      }
      if (request.signal && request.signal.aborted) return new Response(null, { status: 499 });
      log({ level: "error", code: "internal", name: err && err.name });
      return fail(new ProxyError("internal", 500, "Something went wrong. Try again shortly."));
    }
  };
}
