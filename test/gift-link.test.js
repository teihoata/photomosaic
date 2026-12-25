import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, giftsFromEnv } from "../server/src/node.js";
import { createGiftService } from "../server/src/gifts.js";
import { paymentMode, verifySignature } from "../server/src/payments.js";

const DAY = 86400000;
const jpeg = "data:image/jpeg;base64,AAAA";
const upload = (over = {}) => ({
  consent: true,
  manifest: {
    v: 1, title: "<script>", caption: "", cols: 2, rows: 2, tiling: null, cells: [0, 1, 0, 0], blend: 0.4, tint: 0.4,
    page: { width: 100, height: 100, style: "none", inner: { x: 0, y: 0, w: 100, h: 100 }, caption: null },
    photos: [{ t: jpeg }, { t: jpeg }],
  },
  still: jpeg,
  target: jpeg,
  gift: { to: "Zebedee", message: "<b>hello</b>", moments: [{ photo: 1, caption: "Beach" }] },
  ...over,
});

async function start(t, options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "gifts-"));
  const logs = [];
  const clock = { at: Date.UTC(2026, 11, 24) };
  const gifts = createGiftService({ dir, now: () => clock.at, log: (l) => logs.push(l), ...options });
  const server = createServer({ gifts });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (url, { method = "GET", key, body, headers = {} } = {}) =>
    fetch(base + url, {
      method,
      body: body === undefined || typeof body === "string" ? body : JSON.stringify(body),
      headers: { ...(key ? { "x-delete-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    });
  const make = async () => (await call("/api/gifts", { method: "POST", body: upload() })).json();
  return { dir, gifts, call, make, clock, logs };
}

test("with links off there is no gift code, route or setting", async (t) => {
  for (const env of [{}, { GIFT_LINKS: "off" }, { GIFT_LINKS: "yes", GIFT_PAYMENTS: "pretend" }]) assert.equal(await giftsFromEnv(env), null);
  const server = createServer({});
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await (await fetch(`${base}/api/config`)).json(), {});
  for (const [method, url] of [["POST", "/api/gifts"], ["GET", "/g/manage"], ["GET", "/g/AAAAAAAAAAAAAAAAAAAAAA"], ["POST", "/api/stripe/webhook"]]) {
    const res = await fetch(base + url, { method });
    assert.ok([404, 405].includes(res.status), `${method} ${url} ${res.status}`);
  }
});

test("a stored present has an unguessable id, a secret key and 30 days", async (t) => {
  const { call, make, clock, dir } = await start(t);
  assert.deepEqual(await (await call("/api/config")).json(), { giftLinks: { days: 30, maxBytes: 30 * 1024 * 1024 } });
  const a = await make();
  const b = await make();
  assert.match(a.id, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(a.id, b.id);
  assert.ok(a.deleteKey.length >= 32 && !a.deleteKey.includes(a.id));
  assert.equal(a.expiresAt, clock.at + 30 * DAY);
  const meta = await readFile(path.join(dir, `${a.id}.json`), "utf8");
  assert.ok(!meta.includes(a.deleteKey), "only the key's hash is kept");

  const res = await call(`/g/${a.id}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow, noarchive");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.match(res.headers.get("cache-control"), /no-store/);
  assert.match(res.headers.get("content-security-policy"), /default-src 'none'.*frame-ancestors 'none'/);
  const html = await res.text();
  assert.ok(html.includes("For Zebedee") && html.includes("until 23/01/2027"));
  assert.ok(html.includes("&lt;b&gt;hello&lt;/b&gt;") && !html.includes("<b>hello</b>"));
  assert.match(html, /<title>A present for you<\/title>/);
  assert.match(html, /@font-face\{font-family:"Newsreader";src:url\(data:font\/woff2;base64,/, "the typeface travels with the page");
  assert.match(res.headers.get("content-security-policy"), /font-src data:;/);
});

test("uploads need consent and may only hold what a present holds", async (t) => {
  const { call, dir } = await start(t, { limits: { upload: 50, view: 50, manage: 50 }, maxBytes: 4000 });
  const status = async (body, headers) => (await call("/api/gifts", { method: "POST", body, headers })).status;
  assert.equal(await status(upload({ consent: false })), 400);
  const bad = (change) => {
    const u = upload();
    change(u);
    return status(u);
  };
  assert.equal(await bad((u) => (u.manifest.photos[0].t = "https://example.com/x.jpg")), 400);
  assert.equal(await bad((u) => (u.manifest.photos[0].t = 'data:image/jpeg;base64,AA"><script>')), 400);
  assert.equal(await bad((u) => (u.manifest.cells = [0, 1, 2, 0])), 400);
  assert.equal(await bad((u) => (u.manifest.page.width = "100")), 400);
  assert.equal(await bad((u) => (u.still = "<html>")), 400);
  assert.equal(await status("not json"), 400);
  assert.equal(await status(upload({ still: `data:image/jpeg;base64,${"A".repeat(5000)}` })), 413);
  assert.equal(await status(upload(), { "content-type": "text/plain" }), 415);
  assert.equal(await status(upload(), { origin: "https://evil.example" }), 403);
  assert.deepEqual(await readdir(dir).catch(() => []), []);
});

test("only the delete key deletes, and the files really go", async (t) => {
  const { call, make, dir } = await start(t);
  const { id, deleteKey } = await make();
  assert.equal((await call(`/api/gifts/${id}`, { method: "DELETE" })).status, 403);
  assert.equal((await call(`/api/gifts/${id}`, { method: "DELETE", key: "wrong" })).status, 403);
  assert.equal((await call(`/api/gifts/${id}`, { method: "DELETE", key: deleteKey })).status, 200);
  assert.deepEqual(await readdir(dir), []);
  assert.equal((await call(`/g/${id}`)).status, 404);
  assert.equal((await call("/g/..%2F..%2Fetc")).status, 404);
});

test("an expired present is deleted when asked for, and by the sweep", async (t) => {
  const { call, make, clock, dir, gifts } = await start(t);
  const first = await make();
  await make();
  clock.at += 30 * DAY - 1;
  assert.equal((await call(`/g/${first.id}`)).status, 200);
  clock.at += 1;
  assert.equal((await call(`/g/${first.id}`)).status, 404);
  assert.equal((await readdir(dir)).length, 2);
  await gifts.sweep();
  assert.deepEqual(await readdir(dir), []);
});

test("rate and space limits hold, and logs never name a present", async (t) => {
  const { call, make, logs } = await start(t, { limits: { upload: 2, view: 3, manage: 3 } });
  const { id } = await make();
  await make();
  const refused = await call("/api/gifts", { method: "POST", body: upload() });
  assert.equal(refused.status, 429);
  assert.ok(Number(refused.headers.get("retry-after")) > 0);
  for (let i = 0; i < 3; i++) await call(`/g/${id}`);
  assert.equal((await call(`/g/${id}`)).status, 429);
  assert.ok(!JSON.stringify(logs).includes(id) && !JSON.stringify(logs).includes("Zebedee"));

  const full = await start(t, { maxTotalBytes: 100 });
  assert.equal((await full.call("/api/gifts", { method: "POST", body: upload() })).status, 507);
});

test("payments are off unless asked for, and stripe needs both keys", async (t) => {
  assert.equal(paymentMode({}), "off");
  assert.equal(paymentMode({ mode: "on" }), "off");
  assert.equal(paymentMode({ mode: "stripe", secretKey: "sk" }), "off");
  assert.equal(paymentMode({ mode: "pretend" }), "pretend");
  const { call, make } = await start(t);
  const { id, deleteKey } = await make();
  for (const action of ["checkout", "pretend-pay"]) {
    assert.equal((await call(`/api/gifts/${id}/${action}`, { method: "POST", key: deleteKey })).status, 404);
  }
  assert.notEqual((await call("/api/stripe/webhook", { method: "POST", body: "{}" })).status, 200);
  assert.equal("payments" in (await (await call("/api/config")).json()), false);
});

test("pretend payments keep the present a year, only for its maker", async (t) => {
  const { call, make, clock } = await start(t, { payments: { mode: "pretend" } });
  const made = clock.at;
  const { id, deleteKey } = await make();
  assert.equal((await (await call("/api/config")).json()).payments.cents, 900);
  assert.equal((await call(`/api/gifts/${id}/pretend-pay`, { method: "POST" })).status, 403);
  assert.deepEqual(await (await call(`/api/gifts/${id}/checkout`, { method: "POST", key: deleteKey })).json(), { pretend: true });
  const paid = await (await call(`/api/gifts/${id}/pretend-pay`, { method: "POST", key: deleteKey })).json();
  assert.deepEqual(paid, { expiresAt: made + 365 * DAY, paid: true });
  clock.at = made + 100 * DAY;
  assert.match(await (await call(`/g/${id}`)).text(), /until 24\/12\/2027/);
});

test("stripe: checkout hides the address, and only a signed webhook unlocks", async (t) => {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, init });
    return Response.json({ url: "https://checkout.stripe.com/c/test" });
  };
  const secret = "whsec_test";
  const { call, make, clock } = await start(t, {
    payments: { mode: "stripe", secretKey: "sk_test_fake", webhookSecret: secret }, publicUrl: "https://mosaic.example", fetchImpl,
  });
  const { id, deleteKey } = await make();
  assert.deepEqual(await (await call(`/api/gifts/${id}/checkout`, { method: "POST", key: deleteKey })).json(), { url: "https://checkout.stripe.com/c/test" });
  const form = new URLSearchParams(sent[0].init.body);
  assert.equal(sent[0].url, "https://api.stripe.com/v1/checkout/sessions");
  assert.equal(form.get("line_items[0][price_data][unit_amount]"), "900");
  assert.equal(form.get("line_items[0][price_data][currency]"), "nzd");
  assert.ok(!sent[0].init.body.includes(id) && !sent[0].init.body.includes(deleteKey));
  assert.equal((await call(`/api/gifts/${id}/pretend-pay`, { method: "POST", key: deleteKey })).status, 404);

  const event = (over = {}) =>
    JSON.stringify({
      type: "checkout.session.completed",
      data: { object: { payment_status: "paid", amount_total: 900, currency: "nzd", metadata: { ref: form.get("metadata[ref]") }, ...over } },
    });
  const sign = (body, key = secret, at = clock.at) => {
    const s = Math.floor(at / 1000);
    return `t=${s},v1=${createHmac("sha256", key).update(`${s}.${body}`).digest("hex")}`;
  };
  const hook = async (body, signature) => (await call("/api/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": signature } })).status;
  const paid = async () => (await (await call(`/api/gifts/${id}`, { key: deleteKey })).json()).paid;

  assert.equal(await hook(event(), "t=1,v1=00"), 400);
  assert.equal(await hook(event(), sign(event(), "whsec_wrong")), 400);
  assert.equal(await hook(event(), sign(event(), secret, clock.at - 3600000)), 400);
  assert.equal(await hook(event({ amount_total: 900 }) + " ", sign(event())), 400);
  for (const over of [{ payment_status: "unpaid" }, { amount_total: 1 }, { currency: "usd" }]) {
    assert.equal(await hook(event(over), sign(event(over))), 200);
  }
  assert.equal(await paid(), false);
  assert.equal(await hook(event(), sign(event())), 200);
  assert.equal(await paid(), true);
  assert.equal(verifySignature("x", undefined, secret), false);
});

test("a shape mosaic's outline is checked on upload, and junk is refused", async () => {
  const { checkUpload } = await import("../server/src/gift-payload.js");
  const jpeg = "data:image/jpeg;base64,AAAA";
  const shape = { polys: [[0, 0, 0.5, 0, 0.5, 1, 0, 1]], mode: "natural", colours: ["#000000"], outside: "white", soft: "#ffffff" };
  const manifest = {
    cols: 2, rows: 1, tiling: null, cells: [0, 0], photos: [{ t: jpeg }], caption: "", blend: 0, tint: 0, shape,
    page: { width: 200, height: 100, style: "none", inner: { x: 0, y: 0, w: 200, h: 100 }, caption: null },
  };
  const ok = checkUpload({ consent: true, manifest, still: jpeg, target: jpeg });
  assert.deepEqual(ok.manifest.shape, shape);
  // The blank right half uses no photo.
  assert.deepEqual(ok.manifest.uses, [1]);
  assert.throws(() => checkUpload({ consent: true, manifest: { ...manifest, shape: { ...shape, soft: "</script>" } }, still: jpeg, target: jpeg }), /couldn't be read/);
});

/** An upload of a shape mosaic on an even grid. */
function shapeUpload(shape, cols, rows) {
  const jpeg = "data:image/jpeg;base64,AAAA";
  const manifest = {
    cols, rows, tiling: null, cells: new Array(cols * rows).fill(0), photos: [{ t: jpeg }], caption: "", blend: 0, tint: 0, shape,
    page: { width: 200, height: 100, style: "none", inner: { x: 0, y: 0, w: 200, h: 100 }, caption: null },
  };
  return { consent: true, manifest, still: jpeg, target: jpeg };
}

/** Time this thread spent working: other programs on a busy machine don't count. */
function cpuMs() {
  const { user, system } = (process.threadCpuUsage ?? process.cpuUsage).call(process);
  return (user + system) / 1000;
}

test("an outline built to stall the server is refused quickly", async () => {
  const { checkUpload } = await import("../server/src/gift-payload.js");
  // Every edge crosses every row.
  for (const numbers of [60000, 30000, 20000]) {
    const polys = [Array.from({ length: numbers }, (_, i) => (i % 2 ? (i >> 1) % 2 : ((i * 7919) % 10007) / 10007))];
    const shape = { polys, mode: "natural", colours: ["#000000"], outside: "white", soft: "#ffffff" };
    for (const [cols, rows] of [[40, 40], [100, 100], [400, 30]]) {
      const body = shapeUpload(shape, cols, rows);
      const began = cpuMs();
      assert.throws(() => checkUpload(body), /couldn't be read/);
      assert.ok(cpuMs() - began < 500, `${numbers} on ${cols} x ${rows}`);
    }
  }
});

test("the busiest shapes the studio draws still upload", async () => {
  const { checkUpload } = await import("../server/src/gift-payload.js");
  const { FONTS, SHAPE_DEFAULTS, boundsOf, figurePolys, loadFont, makeLook, textPolys } = await import("../web/js/shape.js");
  const outlines = [["nz", figurePolys("nz")]];
  for (const { id } of FONTS) {
    const font = await loadFont(id);
    const size = (c) => textPolys(font, c).reduce((n, p) => n + p.length, 0);
    const busiest = Object.keys(font.glyphs).filter((c) => c.trim()).reduce((a, b) => (size(b) > size(a) ? b : a));
    outlines.push([`${id} one line`, textPolys(font, busiest.repeat(14))]);
    outlines.push([`${id} two lines`, textPolys(font, `${busiest.repeat(7)} ${busiest.repeat(6)}`)]);
  }
  for (const [name, polys] of outlines) {
    const box = boundsOf(polys);
    // Its own shape, and frames far taller and wider than it.
    for (const aspect of [box.w / box.h, 0.1, 10]) {
      const shape = makeLook(SHAPE_DEFAULTS, polys, aspect);
      assert.doesNotThrow(() => checkUpload(shapeUpload(shape, 100, 120)), `${name} at ${aspect}`);
    }
  }
});
