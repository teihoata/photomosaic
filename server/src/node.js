#!/usr/bin/env node
/**
 * Node / Docker entry point. Serves the API and, when STATIC_DIR is set, the
 * web app from the same origin, so no CORS or API address has to be set up.
 *
 *   PORT              default 8787
 *   HOST              default 0.0.0.0
 *   STATIC_DIR        folder to serve, e.g. ./web (default: API only)
 *   ALLOWED_ORIGINS   comma-separated sites on other origins that may call the API
 *   CLIENT_IP_HEADER  header holding the visitor's address, e.g. cf-connecting-ip.
 *                     Set it only when a proxy you control always overwrites it.
 *   GIFT_LINKS        "on" to store presents behind private links (default off)
 *   GIFT_DIR          where they are kept, default ./gift-data
 *   GIFT_MAX_TOTAL_MB most space they may use, default 2000
 *   GIFT_PAYMENTS     "pretend" or "stripe" for the supporter unlock (default off;
 *                     needs GIFT_LINKS=on)
 *   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET   for "stripe"
 *   PUBLIC_URL        this site's address, for Stripe's return link
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { createHandler, parseOrigins, DEFAULT_LIMITS } from "./handler.js";
import { createMemoryLimiter } from "./rate-limit.js";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

async function serveStatic(root, req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405).end();
    return;
  }
  let name;
  try {
    name = decodeURIComponent(new URL(req.url, "http://x").pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (name.endsWith("/")) name += "index.html";
  const file = path.resolve(root, `.${name}`);
  const type = TYPES[path.extname(file)];
  const inside = file.startsWith(root + path.sep) && !name.split("/").some((s) => s.startsWith("."));
  const stat = inside && type ? await fs.promises.stat(file).catch(() => null) : null;
  if (!stat || !stat.isFile()) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
    return;
  }
  res.writeHead(200, {
    "content-type": type,
    "content-length": stat.size,
    "cache-control": "no-cache",
    "last-modified": stat.mtime.toUTCString(),
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
  });
  if (req.method === "HEAD") res.end();
  else await pipeline(fs.createReadStream(file), res);
}

/** @param {object} options gifts: a createGiftService(), or null while links are off */
export function createServer({ staticDir = "", allowedOrigins = [], clientIpHeader = "", limits = DEFAULT_LIMITS, fetchImpl, log, gifts = null } = {}) {
  const root = staticDir ? path.resolve(staticDir) : "";
  const handle = createHandler({
    allowedOrigins,
    fetchImpl,
    log,
    limiters: {
      album: createMemoryLimiter({ limit: limits.album }),
      image: createMemoryLimiter({ limit: limits.image }),
    },
  });
  const ipHeader = clientIpHeader.toLowerCase();

  return http.createServer(async (req, res) => {
    try {
      const client = String((ipHeader && req.headers[ipHeader]) || req.socket.remoteAddress || "unknown");
      if (req.url === "/api/config" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify(gifts ? gifts.config() : {}));
        return;
      }
      if (gifts && (await gifts.handle(req, res, client))) return;
      if (!req.url.startsWith("/api/")) {
        if (root) await serveStatic(root, req, res);
        else res.writeHead(404).end();
        return;
      }
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      const headers = new Headers();
      if (req.headers.origin) headers.set("origin", req.headers.origin);
      const request = new Request(new URL(req.url, `http://${req.headers.host || "localhost"}`), {
        method: req.method,
        headers,
        signal: abort.signal,
      });
      const response = await handle(request, client);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) await pipeline(Readable.fromWeb(response.body), res);
      else res.end();
    } catch {
      // The visitor went away mid-download, or sent a malformed request.
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
}

/** The gift code is loaded only when links are switched on. */
export async function giftsFromEnv(env, { log } = {}) {
  if (env.GIFT_LINKS !== "on") return null;
  const { createGiftService } = await import("./gifts.js");
  const gifts = createGiftService({
    dir: env.GIFT_DIR || "gift-data",
    allowedOrigins: parseOrigins(env.ALLOWED_ORIGINS),
    publicUrl: env.PUBLIC_URL,
    maxTotalBytes: Number(env.GIFT_MAX_TOTAL_MB || 2000) * 1024 * 1024,
    payments: { mode: env.GIFT_PAYMENTS, secretKey: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET },
    log,
  });
  await gifts.sweep();
  setInterval(() => gifts.sweep().catch(() => log?.({ level: "error", code: "sweep_failed" })), 3600000).unref();
  return gifts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 8787);
  const log = (line) => console.log(JSON.stringify(line));
  const gifts = await giftsFromEnv(process.env, { log });
  const server = createServer({
    gifts,
    staticDir: process.env.STATIC_DIR,
    allowedOrigins: parseOrigins(process.env.ALLOWED_ORIGINS),
    clientIpHeader: process.env.CLIENT_IP_HEADER,
    log,
  });
  // A present can be tens of MB from a phone on a slow connection.
  server.requestTimeout = gifts ? 600000 : 30000;
  server.listen(port, process.env.HOST || "0.0.0.0", () => console.log(`Mosaic listening on port ${port}`));
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
      server.closeAllConnections();
    });
  }
}
