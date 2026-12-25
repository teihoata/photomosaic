/**
 * Private gift links. Off unless GIFT_LINKS=on (see node.js, which only then
 * loads this file).
 *
 *   POST   /api/gifts                 store a present: {id, deleteKey, expiresAt}
 *   GET    /g/<id>                    the present
 *   GET    /g/manage#<id>.<key>       the maker's delete page
 *   GET    /api/gifts/<id>            expiry and paid state  (x-delete-key)
 *   DELETE /api/gifts/<id>            delete it              (x-delete-key)
 *   POST   /api/gifts/<id>/checkout   the optional unlock    (x-delete-key)
 *   POST   /api/gifts/<id>/pretend-pay                       (x-delete-key)
 *   POST   /api/stripe/webhook
 *
 * Ids and keys are never logged. Expired presents are deleted from disk.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { bundleModules, CSP } from "../../web/js/explore-pack.js";
import { GIFT_MODULES, LINK_DAYS, PAID_DAYS, buildGiftHtml, linkLasts } from "../../web/js/gift-pack.js";
import { GiftError, checkUpload } from "./gift-payload.js";
import { CURRENCY, PRICE_CENTS, createCheckout, paidReference, paymentMode, verifySignature } from "./payments.js";
import { createMemoryLimiter } from "./rate-limit.js";

const DAY = 86400000;
const ID = /^[A-Za-z0-9_-]{22}$/; // 16 random bytes: 128 bits
export const GIFT_LIMITS = Object.freeze({ upload: 6, view: 120, manage: 60 });
export const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
const MAX_WEBHOOK_BYTES = 256 * 1024;
const MAX_UPLOADS_AT_ONCE = 3;

const hash = (key) => createHash("sha256").update(String(key)).digest();

const PRIVATE = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow, noarchive",
};

const PLAIN = (title, body, script = "") => `<!DOCTYPE html><html lang="en-NZ"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>${title}</title>
<style>body{font-family:Georgia,serif;background:#f6f1e7;color:#1d1b18;max-width:32rem;margin:0 auto;padding:2rem 1.25rem;line-height:1.6}button{font:inherit;min-height:2.75rem;padding:.4rem 1rem;background:#a8441f;border:0;color:#fff}h1{font-weight:400}</style></head><body><h1>${title}</h1>${body}${script}</body></html>`;

const GONE = PLAIN("This present isn't here", "<p>The link has expired, the person who made it deleted it, or part of the address is missing.</p><p><a href=\"/\">Make one for someone</a></p>");

const MANAGE = PLAIN(
  "Delete a present",
  `<p id="say">This deletes the present and its photos from the server. The link stops working at once.</p><button id="go" type="button">Delete it now</button>`,
  `<script>
const [id, key] = location.hash.slice(1).split(".");
const say = document.getElementById("say"), go = document.getElementById("go");
if (!id || !key) { say.textContent = "This address is incomplete. Use the whole delete link you saved."; go.hidden = true; }
go.onclick = async () => {
  if (!confirm("Delete this present? This can't be undone.")) return;
  go.disabled = true;
  const res = await fetch("/api/gifts/" + encodeURIComponent(id), { method: "DELETE", headers: { "x-delete-key": key } }).catch(() => null);
  if (res && (res.ok || res.status === 404)) { say.textContent = res.ok ? "Deleted. The link no longer works." : "It was already gone."; go.hidden = true; }
  else { say.textContent = "That didn't work. Check the link and try again."; go.disabled = false; }
};
</script>`
);

const THANKS = PLAIN("Thank you", "<p>You can close this tab and go back to your mosaic. It shows the new date once the payment is confirmed.</p>");

async function readBody(req, max) {
  const tooBig = () => new GiftError("too_big", 413, "That present is too big to store.");
  if (Number(req.headers["content-length"] || 0) > max) throw tooBig();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > max) throw tooBig();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * @param {object} options dir: where presents are kept; payments: {mode,
 *   secretKey, webhookSecret}; publicUrl: this site's address, for Stripe's
 *   return link; allowedOrigins, limits, maxBytes, maxTotalBytes, now, fetchImpl, log
 */
export function createGiftService({
  dir, payments = {}, publicUrl = "", allowedOrigins = [], limits = GIFT_LIMITS, maxBytes = MAX_UPLOAD_BYTES,
  maxTotalBytes = 2000 * 1024 * 1024, now = Date.now, fetchImpl = (...a) => fetch(...a), log = () => {},
} = {}) {
  const root = path.resolve(dir);
  const mode = paymentMode(payments);
  if (payments.mode === "stripe" && mode === "off") log({ level: "warn", code: "stripe_keys_missing" });
  const limiters = Object.fromEntries(Object.entries(limits).map(([k, limit]) => [k, createMemoryLimiter({ limit, windowMs: k === "upload" ? 3600000 : 60000, now })]));
  const metaPath = (id) => path.join(root, `${id}.json`);
  const dataPath = (id) => path.join(root, `${id}.data`);
  let uploading = 0;
  let script = null;
  let font = null;

  const config = () => ({
    giftLinks: { days: LINK_DAYS, maxBytes },
    ...(mode === "off" ? {} : { payments: { mode, cents: PRICE_CENTS, currency: CURRENCY, days: PAID_DAYS } }),
  });

  async function write(file, text) {
    await fs.writeFile(`${file}.tmp`, text, { mode: 0o600 });
    await fs.rename(`${file}.tmp`, file);
  }

  async function remove(id) {
    await Promise.all([metaPath(id), dataPath(id)].map((f) => fs.rm(f, { force: true })));
  }

  async function readMeta(id) {
    if (!ID.test(id)) return null;
    const meta = await fs.readFile(metaPath(id), "utf8").then(JSON.parse).catch(() => null);
    if (meta && meta.expiresAt <= now()) {
      await remove(id);
      return null;
    }
    return meta;
  }

  /** Every stored present, deleting those past their date and any half-written files. */
  async function sweep() {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const names = await fs.readdir(root);
    const live = [];
    for (const name of names.filter((n) => n.endsWith(".json"))) {
      const id = name.slice(0, -5);
      const meta = await readMeta(id);
      if (meta) live.push({ id, ...meta });
    }
    const kept = new Set(live.map((m) => m.id));
    for (const name of names) {
      const [id, ext] = [name.slice(0, 22), name.slice(22)];
      // A data file with no record, or a leftover, older than an hour.
      if (!ID.test(id) || (kept.has(id) && !ext.endsWith(".tmp"))) continue;
      const stat = await fs.stat(path.join(root, name)).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > 3600000) await fs.rm(path.join(root, name), { force: true });
    }
    return live;
  }

  async function authorise(id, req) {
    const meta = await readMeta(id);
    if (!meta) throw new GiftError("gone", 404, "That present isn't here any more.");
    if (!timingSafeEqual(hash(req.headers["x-delete-key"]), Buffer.from(meta.keyHash, "hex"))) {
      throw new GiftError("wrong_key", 403, "That delete key doesn't match.");
    }
    return meta;
  }

  async function unlock(id, meta) {
    if (meta.paid) return meta;
    const next = { ...meta, paid: true, expiresAt: meta.createdAt + PAID_DAYS * DAY };
    await write(metaPath(id), JSON.stringify(next));
    return next;
  }

  const state = (meta) => ({ expiresAt: meta.expiresAt, paid: Boolean(meta.paid) });

  async function store(req) {
    if (!/^application\/json\b/.test(req.headers["content-type"] || "")) throw new GiftError("bad_type", 415, "Send JSON.");
    if (uploading >= MAX_UPLOADS_AT_ONCE) throw new GiftError("busy", 503, "Lots of presents are being stored. Try again in a minute.");
    uploading++;
    try {
      const raw = await readBody(req, maxBytes);
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        throw new GiftError("bad_gift", 400, "That present couldn't be read.");
      }
      const data = JSON.stringify(checkUpload(body));
      const used = (await sweep()).reduce((n, m) => n + m.bytes, 0);
      if (used + data.length > maxTotalBytes) throw new GiftError("full", 507, "There's no room for more presents just now. Send the file instead.");
      const id = randomBytes(16).toString("base64url");
      const deleteKey = randomBytes(24).toString("base64url");
      const createdAt = now();
      const meta = {
        createdAt, expiresAt: createdAt + LINK_DAYS * DAY, bytes: data.length, paid: false,
        keyHash: hash(deleteKey).toString("hex"), ref: randomBytes(16).toString("hex"),
      };
      await write(dataPath(id), data);
      await write(metaPath(id), JSON.stringify(meta));
      return { id, deleteKey, expiresAt: meta.expiresAt };
    } finally {
      uploading--;
    }
  }

  async function page(id) {
    const meta = await readMeta(id);
    if (!meta) return null;
    script ??= bundleModules(
      await Promise.all(GIFT_MODULES.map(async (name) => ({ name, source: await fs.readFile(new URL(`../../web/js/${name}`, import.meta.url), "utf8") })))
    );
    // Without the typeface the present still opens, in a fallback.
    font ??= await fs.readFile(new URL("../../web/fonts/newsreader.woff2", import.meta.url))
      .then((bytes) => `data:font/woff2;base64,${bytes.toString("base64")}`)
      .catch(() => null);
    const data = JSON.parse(await fs.readFile(dataPath(id), "utf8"));
    return buildGiftHtml({ ...data, font: font ?? "", script, lasts: linkLasts(meta.expiresAt), makeUrl: "/" });
  }

  async function webhook(req) {
    const raw = await readBody(req, MAX_WEBHOOK_BYTES);
    if (!verifySignature(raw, req.headers["stripe-signature"], payments.webhookSecret, now())) {
      throw new GiftError("bad_signature", 400, "Bad signature.");
    }
    const ref = paidReference(JSON.parse(raw));
    if (ref) {
      const found = (await sweep()).find((m) => m.ref === ref);
      if (found) {
        const { id, ...meta } = found;
        await unlock(id, meta);
      } else log({ level: "warn", code: "paid_but_gone" }); // needs a refund by hand
    }
    return { received: true };
  }

  async function checkout(id, meta, req) {
    if (meta.paid) return state(meta);
    if (mode === "pretend") return { pretend: true };
    const origin = publicUrl || `${req.headers["x-forwarded-proto"] === "https" ? "https" : "http"}://${req.headers.host}`;
    const returnUrl = new URL("/g/thanks", origin).href;
    return { url: await createCheckout({ secretKey: payments.secretKey, ref: meta.ref, returnUrl, fetchImpl }) };
  }

  const originOk = (req) => {
    const origin = req.headers.origin;
    return !origin || allowedOrigins.includes(origin) || (URL.canParse(origin) && new URL(origin).host === req.headers.host);
  };

  /** @returns {Promise<boolean>} false when the request isn't about presents. */
  async function handle(req, res, clientId) {
    const { pathname } = new URL(req.url, "http://x");
    const shown = /^\/g\/([^/]*)$/.exec(pathname);
    const api = /^\/api\/gifts(?:\/([^/]+)(?:\/(checkout|pretend-pay))?)?$/.exec(pathname);
    const hook = mode === "stripe" && pathname === "/api/stripe/webhook";
    if (!shown && !api && !hook) return false;

    const send = (status, body, type = "application/json; charset=utf-8", extra = {}) => {
      res.writeHead(status, { ...PRIVATE, "content-type": type, ...extra });
      res.end(req.method === "HEAD" ? undefined : typeof body === "string" ? body : JSON.stringify(body));
    };
    const html = (status, body, csp) =>
      send(status, body, "text/html; charset=utf-8", { "content-security-policy": `${csp}; frame-ancestors 'none'` });
    const limit = async (kind) => {
      const { ok, retryAfter } = await limiters[kind].take(clientId);
      if (ok) return;
      const err = new GiftError("rate_limited", 429, "Too many tries. Wait a while, then try again.");
      err.retryAfter = retryAfter;
      throw err;
    };

    try {
      if (hook) {
        if (req.method !== "POST") throw new GiftError("method_not_allowed", 405, "POST only.");
        send(200, await webhook(req));
      } else if (shown) {
        if (req.method !== "GET" && req.method !== "HEAD") throw new GiftError("method_not_allowed", 405, "GET only.");
        await limit("view");
        const inline = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'";
        if (shown[1] === "manage") html(200, MANAGE, inline);
        else if (shown[1] === "thanks") html(200, THANKS, inline);
        else {
          const body = await page(shown[1]);
          if (body) html(200, body, CSP);
          else html(404, GONE, inline);
        }
      } else {
        const [, id, action] = api;
        if (!originOk(req)) throw new GiftError("origin_not_allowed", 403, "This site isn't allowed to use this service.");
        if (!id && req.method === "POST") {
          await limit("upload");
          send(201, await store(req));
          return true;
        }
        await limit("manage");
        if (id && !action && req.method === "GET") send(200, state(await authorise(id, req)));
        else if (id && !action && req.method === "DELETE") {
          await authorise(id, req);
          await remove(id);
          send(200, { deleted: true });
        } else if (action === "checkout" && req.method === "POST" && mode !== "off") {
          send(200, await checkout(id, await authorise(id, req), req));
        } else if (action === "pretend-pay" && req.method === "POST" && mode === "pretend") {
          send(200, state(await unlock(id, await authorise(id, req))));
        } else throw new GiftError("no_such_route", 404, "Not found.");
      }
    } catch (err) {
      const known = err instanceof GiftError;
      // Codes only: never an address, an id or anything from the present.
      if (!known) log({ level: "error", code: "gift_failed", name: err?.name });
      else if (err.status >= 500) log({ level: "warn", code: err.code });
      if (!res.headersSent) {
        const error = known ? { code: err.code, message: err.message } : { code: "internal", message: "Something went wrong. Try again shortly." };
        // An unread upload would otherwise be taken for the next request.
        send(known ? err.status : 500, { error }, undefined, { connection: "close", ...(err.retryAfter ? { "retry-after": String(err.retryAfter) } : {}) });
      } else res.end();
    }
    return true;
  }

  return { handle, config, sweep };
}
