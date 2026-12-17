#!/usr/bin/env node
/**
 * Synology Photos People Downloader
 *
 * Connects to your Synology NAS over LAN using the Synology Photos API (DSM 7+),
 * lists recognized People from Personal Space and/or Shared Space, lets you pick
 * people, and downloads their photos (deduplicated across group shots) into
 * photos/synology/.
 *
 * Usage:
 *   npm run synology
 *   node scripts/synology-pull.mjs --url https://192.168.1.50:5001 --insecure
 *   node scripts/synology-pull.mjs --space shared --original
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "photos", "synology");

function parseArgs(argv) {
  const args = {
    url: "",
    user: "",
    space: "both", // personal | shared | both
    insecure: false,
    original: false,
    concurrency: 6,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--url" && argv[i + 1]) args.url = argv[++i];
    else if (a === "--user" && argv[i + 1]) args.user = argv[++i];
    else if (a === "--space" && argv[i + 1]) args.space = argv[++i];
    else if (a === "--insecure") args.insecure = true;
    else if (a === "--original") args.original = true;
    else if (a === "--concurrency" && argv[i + 1])
      args.concurrency = Math.max(1, Number(argv[++i]) || 6);
  }
  return args;
}

function ask(question) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) =>
    rl.question(question, (ans) => {
      rl.close();
      resolve(ans.trim());
    })
  );
}

function askHidden(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(question);
    let value = "";
    const wasRaw = stdin.isRaw;
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");

    const onData = (ch) => {
      if (ch === "\r" || ch === "\n" || ch === "\u0004") {
        stdin.removeListener("data", onData);
        if (stdin.isTTY) stdin.setRawMode(wasRaw);
        stdin.pause();
        stdout.write("\n");
        resolve(value);
      } else if (ch === "\u0003") {
        stdout.write("\n");
        process.exit(130);
      } else if (ch === "\u007f" || ch === "\b") {
        if (value.length > 0) value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function synoGet(baseUrl, params, sid) {
  const url = new URL("/webapi/entry.cgi", baseUrl);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  if (sid) url.searchParams.set("_sid", sid);

  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  const data = await res.json();
  if (!data.success) {
    const code = data?.error?.code ?? "unknown";
    throw new Error(`Synology API error (code ${code}) for ${params.api}`);
  }
  return data.data;
}

async function login(baseUrl, account, passwd, otpCode) {
  const params = {
    api: "SYNO.API.Auth",
    version: 6,
    method: "login",
    account,
    passwd,
    session: "PhotoMosaic",
    format: "sid",
  };
  if (otpCode) params.otp_code = otpCode;

  const url = new URL("/webapi/entry.cgi", baseUrl);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, String(v));
  }
  const res = await fetch(url);
  const data = await res.json();
  if (!data.success) {
    const code = data?.error?.code;
    if (code === 403 || code === 404) {
      return { needsOtp: true, code };
    }
    throw new Error(`Login failed (Synology error code ${code})`);
  }
  return { sid: data.data.sid };
}

async function logout(baseUrl, sid) {
  try {
    await synoGet(baseUrl, {
      api: "SYNO.API.Auth",
      version: 6,
      method: "logout",
      session: "PhotoMosaic",
    }, sid);
  } catch {
    // ignore logout errors
  }
}

async function listPeople(baseUrl, sid, isShared) {
  const api = isShared ? "SYNO.FotoTeam.Browse.Person" : "SYNO.Foto.Browse.Person";
  const all = [];
  let offset = 0;
  const limit = 200;
  while (true) {
    try {
      const data = await synoGet(
        baseUrl,
        {
          api,
          version: 1,
          method: "list",
          offset,
          limit,
          show_hidden: false,
        },
        sid
      );
      const list = data.list || [];
      for (const p of list) {
        all.push({
          id: p.id,
          name: p.name || `(Unnamed #${p.id})`,
          itemCount: p.item_count ?? 0,
          space: isShared ? "shared" : "personal",
        });
      }
      if (list.length < limit) break;
      offset += limit;
    } catch (err) {
      if (offset === 0) {
        console.warn(`  [info] Could not list ${isShared ? "Shared" : "Personal"} Space people: ${err.message}`);
      }
      break;
    }
  }
  return all;
}

async function listPersonItems(baseUrl, sid, person) {
  const api =
    person.space === "shared"
      ? "SYNO.FotoTeam.Browse.Item"
      : "SYNO.Foto.Browse.Item";
  const items = [];
  let offset = 0;
  const limit = 500;
  while (true) {
    const data = await synoGet(
      baseUrl,
      {
        api,
        version: 1,
        method: "list",
        person_id: person.id,
        type: "photo",
        offset,
        limit,
        additional: JSON.stringify(["thumbnail"]),
      },
      sid
    );
    const list = data.list || [];
    for (const item of list) {
      if (item.type === "photo") {
        items.push({
          id: item.id,
          filename: item.filename,
          space: person.space,
          cacheKey: item.additional?.thumbnail?.cache_key || "",
        });
      }
    }
    if (list.length < limit) break;
    offset += limit;
  }
  return items;
}

async function downloadItem(baseUrl, sid, item, outPath, useOriginal) {
  const url = new URL("/webapi/entry.cgi", baseUrl);
  if (useOriginal) {
    url.searchParams.set(
      "api",
      item.space === "shared" ? "SYNO.FotoTeam.Download" : "SYNO.Foto.Download"
    );
    url.searchParams.set("version", "2");
    url.searchParams.set("method", "download");
    url.searchParams.set("unit_id", `[${item.id}]`);
    url.searchParams.set("_sid", sid);
  } else {
    url.searchParams.set(
      "api",
      item.space === "shared"
        ? "SYNO.FotoTeam.Thumbnail"
        : "SYNO.Foto.Thumbnail"
    );
    url.searchParams.set("version", "2");
    url.searchParams.set("method", "get");
    url.searchParams.set("mode", "download");
    url.searchParams.set("id", String(item.id));
    url.searchParams.set("type", "unit");
    url.searchParams.set("size", "m");
    if (item.cacheKey) url.searchParams.set("cache_key", item.cacheKey);
    url.searchParams.set("_sid", sid);
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const err = await res.json();
    throw new Error(`API error ${err?.error?.code ?? "unknown"}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1024) {
    throw new Error("Downloaded file too small / invalid");
  }
  await fs.promises.writeFile(outPath, buf);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log("=== Synology Photos People Downloader ===\n");

  let baseUrl = args.url;
  if (!baseUrl) {
    baseUrl = await ask("Synology NAS URL (e.g. http://192.168.1.50:5000 or https://nas.local:5001): ");
  }
  if (!/^https?:\/\//i.test(baseUrl)) {
    baseUrl = `http://${baseUrl}`;
  }
  baseUrl = baseUrl.replace(/\/+$/, "");

  if (baseUrl.startsWith("https://") && !args.insecure) {
    const ans = await ask("Allow self-signed HTTPS certificate for local NAS? (Y/n): ");
    if (ans.toLowerCase() !== "n") {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    }
  } else if (args.insecure) {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  }

  const user = args.user || (await ask("Synology username: "));
  const pass = await askHidden("Synology password: ");

  console.log("\nSigning in...");
  let auth = await login(baseUrl, user, pass);
  if (auth.needsOtp) {
    const otp = await ask("2FA / OTP code: ");
    auth = await login(baseUrl, user, pass, otp);
  }
  const sid = auth.sid;
  console.log("Signed in successfully.\n");

  try {
    const people = [];
    if (args.space === "personal" || args.space === "both") {
      people.push(...(await listPeople(baseUrl, sid, false)));
    }
    if (args.space === "shared" || args.space === "both") {
      people.push(...(await listPeople(baseUrl, sid, true)));
    }

    if (people.length === 0) {
      console.log("No recognized people found in Synology Photos.");
      return;
    }

    // Sort named people first, then by photo count descending
    people.sort((a, b) => {
      const aNamed = !a.name.startsWith("(Unnamed");
      const bNamed = !b.name.startsWith("(Unnamed");
      if (aNamed !== bNamed) return aNamed ? -1 : 1;
      return b.itemCount - a.itemCount;
    });

    console.log(`Found ${people.length} people:\n`);
    people.forEach((p, idx) => {
      const tag = p.space === "shared" ? "[Shared]" : "[Personal]";
      console.log(`  ${String(idx + 1).padStart(3)}. ${p.name} — ${p.itemCount} photos ${tag}`);
    });

    console.log("\nEnter the numbers of people to download (comma-separated, e.g. 1,2,3):");
    const selection = await ask("Selection: ");
    const indices = selection
      .split(/[,\s]+/)
      .map((s) => Number(s.trim()) - 1)
      .filter((i) => Number.isInteger(i) && i >= 0 && i < people.length);

    if (indices.length === 0) {
      console.log("No valid people selected. Exiting.");
      return;
    }

    const chosen = [...new Set(indices)].map((i) => people[i]);
    console.log(`\nSelected: ${chosen.map((p) => p.name).join(", ")}\n`);

    // Gather unique photos across all selected people
    const uniqueItems = new Map();
    for (const person of chosen) {
      process.stdout.write(`Fetching photo list for ${person.name}... `);
      const items = await listPersonItems(baseUrl, sid, person);
      let added = 0;
      for (const item of items) {
        const key = `${item.space}_${item.id}`;
        if (!uniqueItems.has(key)) {
          uniqueItems.set(key, item);
          added++;
        }
      }
      console.log(`${items.length} photos (${added} new unique)`);
    }

    const allItems = [...uniqueItems.values()];
    console.log(`\nTotal unique photos to download: ${allItems.length}`);
    console.log(`Saving to: ${OUT_DIR}\n`);

    let completed = 0;
    let skipped = 0;
    let failed = 0;
    let cursor = 0;

    async function worker() {
      while (cursor < allItems.length) {
        const item = allItems[cursor++];
        const ext = args.original
          ? path.extname(item.filename) || ".jpg"
          : ".jpg";
        const outPath = path.join(OUT_DIR, `${item.space}_${item.id}${ext}`);
        if (fs.existsSync(outPath)) {
          skipped++;
          completed++;
          continue;
        }
        try {
          await downloadItem(baseUrl, sid, item, outPath, args.original);
        } catch {
          failed++;
        }
        completed++;
        if (completed % 25 === 0 || completed === allItems.length) {
          process.stdout.write(
            `\rProgress: ${completed}/${allItems.length} (skipped: ${skipped}, failed: ${failed})`
          );
        }
      }
    }

    await Promise.all(
      Array.from({ length: args.concurrency }, () => worker())
    );
    console.log(`\n\nDone! Downloaded ${completed - skipped - failed} new photos (${skipped} already existed, ${failed} failed).`);
    console.log("Next step: run `npm run prepare-tiles`");
  } finally {
    await logout(baseUrl, sid);
  }
}

main().catch((err) => {
  console.error("\nError:", err.message);
  process.exit(1);
});
