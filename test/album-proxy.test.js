import { test } from "node:test";
import assert from "node:assert/strict";
import { ALLOWED_HOSTS, ProxyError, assertAllowedUrl, normaliseAlbum, parseAlbumLink, parseRpcResponse } from "../server/src/google-photos.js";
import { createHandler } from "../server/src/handler.js";
import { createMemoryLimiter } from "../server/src/rate-limit.js";
import { extractAlbumLink } from "../web/js/album.js";
import { ALBUM_ID, KEY, SHARE, SHORT, fakeGoogle, item, rpcBody } from "./helpers.js";

const code = (c) => (err) => err instanceof ProxyError && err.code === c;
const unlimited = { take: async () => ({ ok: true, retryAfter: 1 }) };
const handlerWith = (google, extra = {}) =>
  createHandler({ allowedOrigins: ["https://site.example"], limiters: { album: unlimited, image: unlimited }, fetchImpl: google.fetch, ...extra });
const get = (handler, path, headers) => handler(new Request(`https://proxy.example${path}`, { headers }), "client");
const albumPath = (link, page) => `/api/album?${new URLSearchParams(page ? { url: link, page } : { url: link })}`;

test("only three Google hosts are allowed, over plain https", () => {
  assert.deepEqual([...ALLOWED_HOSTS].sort(), ["lh3.googleusercontent.com", "photos.app.goo.gl", "photos.google.com"]);
  for (const url of [
    "http://photos.google.com/share/x",
    "https://photos.google.com:8443/share/x",
    "https://user:pw@photos.google.com/share/x",
    "https://photos.google.com@evil.example/share/x",
    "https://photos.google.com.evil.example/share/x",
    "https://evil.example/?u=https://photos.google.com/share/x",
    "https://lh4.googleusercontent.com/pw/x",
    "https://127.0.0.1/", "https://[::1]/", "https://169.254.169.254/latest/meta-data/",
    "file:///etc/passwd", "javascript:alert(1)",
  ]) {
    assert.throws(() => assertAllowedUrl(url), code("blocked_host"), url);
  }
});

test("the browser and the proxy agree on which links are good", () => {
  for (const link of [SHORT, SHARE]) {
    assert.equal(extractAlbumLink(link), link);
    assert.ok(parseAlbumLink(link));
  }
  assert.deepEqual(parseAlbumLink(`https://photos.google.com/u/1/share/${ALBUM_ID}?key=${KEY}&pli=1`), { kind: "share", id: ALBUM_ID, key: KEY });
  for (const link of ["https://photos.app.goo.gl/", `https://photos.google.com/share/${ALBUM_ID}`, "https://photos.google.com/album/abc", "https://lh3.googleusercontent.com/pw/abc", "nonsense", ""]) {
    assert.throws(() => extractAlbumLink(link), undefined, link);
    assert.throws(() => parseAlbumLink(link), ProxyError, link);
  }
});

test("albums are reduced to photo ids and sizes, with videos counted", () => {
  const page = normaliseAlbum([null, [item("a"), item("v", { video: true }), item("b", { w: 3000, h: 4000 }), ["junk"]], "next+/=", [ALBUM_ID, "Trip"]]);
  assert.equal(page.title, "Trip");
  assert.equal(page.videos, 1);
  assert.equal(page.next, "next+/=");
  assert.deepEqual(page.photos.map((p) => [p.w, p.h]), [[4000, 3000], [3000, 4000]]);
});

test("Google's error codes and unknown answers are told apart", () => {
  const status = (n) => `)]}'\n\n${JSON.stringify([["wrb.fr", "snAcKc", null, null, null, [n], "generic"]])}`;
  assert.throws(() => parseRpcResponse(status(5)), code("not_found"));
  assert.throws(() => parseRpcResponse(status(7)), code("private_album"));
  assert.throws(() => parseRpcResponse("<html>hello</html>"), code("upstream_changed"));
  assert.throws(() => parseRpcResponse(rpcBody({ surprise: true })), code("upstream_changed"));
  assert.throws(() => normaliseAlbum([null, [["id", ["https://elsewhere.example/x", 1, 1]]], "", []]), code("upstream_changed"));
});

test("a short link is resolved and every page can be read", async () => {
  const google = fakeGoogle({ pages: [{ items: [item("a"), item("b")], next: "p2" }, { items: [item("c")] }] });
  const handler = handlerWith(google);
  const first = await (await get(handler, albumPath(SHORT))).json();
  assert.equal(first.url, SHARE);
  assert.equal(first.photos.length, 2);
  const second = await (await get(handler, albumPath(first.url, first.next))).json();
  assert.equal(second.photos.length, 1);
  assert.equal(second.next, null);
  for (const call of google.calls) assert.ok(ALLOWED_HOSTS.includes(new URL(call.url).hostname));
  assert.ok(google.calls.every((c) => c.init.redirect === "manual"));
});

test("redirects are re-checked and never leave the allowlist", async () => {
  const cases = [
    ["https://169.254.169.254/latest", "blocked_host"],
    ["http://photos.google.com/share/x", "blocked_host"],
    ["https://accounts.google.com/signin", "private_album"],
    ["https://photos.google.com/album/private", "private_album"],
  ];
  for (const [location, expected] of cases) {
    const google = fakeGoogle({ redirectTo: location });
    const res = await get(handlerWith(google), albumPath(SHORT));
    assert.equal((await res.json()).error.code, expected, location);
    assert.equal(google.calls.length, 1, "the redirect target is not fetched");
  }
  const loop = fakeGoogle({ redirectTo: SHORT });
  assert.equal((await get(handlerWith(loop), albumPath(SHORT))).status, 502);
  assert.ok(loop.calls.length <= 4);
});

test("missing albums and unreachable Google give clear errors", async () => {
  const missing = await get(handlerWith(fakeGoogle({ shortStatus: 404 })), albumPath(SHORT));
  assert.equal(missing.status, 404);
  const down = createHandler({ allowedOrigins: [], limiters: { album: unlimited, image: unlimited }, fetchImpl: async () => { throw new TypeError("refused"); } });
  const res = await get(down, albumPath(SHARE));
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error.code, "upstream_error");
});

test("images: only an id and a listed size, always resized, never an odd type", async () => {
  const google = fakeGoogle();
  const handler = handlerWith(google);
  const id = "I".repeat(40);
  const ok = await get(handler, `/api/image/${id}?s=320`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "image/webp");
  assert.equal(google.calls[0].url, `https://lh3.googleusercontent.com/pw/${id}=w320-h320-rw`);
  for (const path of [`/api/image/${id}?s=9999`, "/api/image/short?s=320", `/api/image/${encodeURIComponent("https://evil.example/aaaaaaaaaaaaaaaa")}?s=320`, `/api/image/${id}=d?s=320`]) {
    assert.equal((await get(handler, path)).status, 400, path);
  }
  assert.equal(google.calls.length, 1);
  const html = handlerWith(fakeGoogle({ imageType: "text/html" }));
  assert.equal((await get(html, `/api/image/${id}?s=320`)).status, 502);
  const svg = handlerWith(fakeGoogle({ imageType: "image/svg+xml" }));
  assert.equal((await get(svg, `/api/image/${id}?s=320`)).status, 502);
});

test("only listed sites may call from a browser", async () => {
  const handler = handlerWith(fakeGoogle());
  const good = await get(handler, "/api/health", { origin: "https://site.example" });
  assert.equal(good.headers.get("access-control-allow-origin"), "https://site.example");
  const bad = await get(handler, "/api/health", { origin: "https://evil.example" });
  assert.equal(bad.status, 403);
  assert.equal(bad.headers.get("access-control-allow-origin"), null);
  assert.equal((await get(handler, "/api/health", { origin: "http://proxy.example" })).status, 200, "same site behind a TLS proxy");
  assert.equal((await get(handler, "/api/health", { origin: "null" })).status, 403);
  const post = await handler(new Request("https://proxy.example/api/album", { method: "POST" }), "c");
  assert.equal(post.status, 405);
});

test("rate limits are per visitor and reset", async () => {
  let t = 0;
  const limiter = createMemoryLimiter({ limit: 2, windowMs: 1000, maxClients: 2, now: () => t });
  const take = async (k) => (await limiter.take(k)).ok;
  assert.deepEqual([await take("a"), await take("a"), await take("a"), await take("b")], [true, true, false, true]);
  t = 1000;
  assert.equal(await take("a"), true);
  const handler = handlerWith(fakeGoogle(), { limiters: { album: createMemoryLimiter({ limit: 1 }), image: unlimited } });
  await get(handler, albumPath(SHARE));
  const limited = await get(handler, albumPath(SHARE));
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
});

test("logs never contain the album link", async () => {
  const lines = [];
  const handler = handlerWith(fakeGoogle({ rpcText: "changed" }), { log: (l) => lines.push(l) });
  assert.equal((await get(handler, albumPath(SHARE))).status, 502);
  assert.deepEqual(lines, [{ level: "warn", code: "upstream_changed" }]);
});
