/**
 * Private gift links. Loaded only when the site's server says it offers them,
 * so nothing here can upload on a site with links off. Uploading takes its own
 * tick, and the delete key stays in this browser.
 */
import { linkLasts, giftDate } from "./gift-pack.js";

const STORE = "mosaic.giftLinks";
const DAY = 86400000;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

/** The links made in this browser that haven't expired. */
function saved() {
  try {
    return JSON.parse(localStorage.getItem(STORE) || "[]").filter((r) => r.expiresAt > Date.now());
  } catch {
    return [];
  }
}
function keep(list) {
  try {
    localStorage.setItem(STORE, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

async function call(path, { method = "GET", key, body } = {}) {
  const headers = {};
  if (key) headers["x-delete-key"] = key;
  if (body) headers["content-type"] = "application/json";
  const res = await fetch(path, { method, headers, body }).catch(() => null);
  const data = res && (await res.json().catch(() => null));
  if (res?.ok) return data;
  throw Object.assign(new Error(data?.error?.message || "Couldn't reach the server. Try again."), { status: res?.status });
}

const linkFor = (id) => new URL(`g/${id}`, location.href).href;
const manageFor = (r) => new URL(`g/manage#${r.id}.${r.key}`, location.href).href;

/** The privacy table must stay true once photos can be uploaded. */
function updatePrivacy(days) {
  const cell = document.getElementById("privacyDevice");
  if (!cell) return;
  cell.textContent = "They stay on it, with one exception: if you make a private gift link and tick the box to upload, the present and its photos are stored on this site's server. Otherwise your main photo, files, folders and ZIPs are only read and processed in this browser tab.";
  cell.closest("tbody").append(
    el("tr", {},
      el("th", { scope: "row", textContent: "Private gift links" }),
      el("td", { textContent: `Only if you ask. The photos in your mosaic, your message, names and captions are stored for ${days} days, then deleted. Anyone who has the link can see them, and search engines are asked not to list it. You can delete it sooner. Your delete key is kept in this browser.` }))
  );
  const note = document.getElementById("stayNote");
  if (note) note.textContent = "These stay on your device unless you upload a gift";
}

export function createGiftLinks(config, hooks) {
  const { days } = config.giftLinks;
  updatePrivacy(days);
  const extras = config.payments ? import("./gift-pay.js").then((m) => m.createExtras(config.payments, { call, hooks })) : null;

  function mount(slot, { getBuilt, address, fail }) {
    const agree = el("input", { type: "checkbox", id: "giftConsent" });
    const until = el("span");
    const upload = el("button", { type: "button", id: "giftUploadBtn", textContent: "Upload and make the link", disabled: true });
    const consent = el("div", {},
      el("p", { className: "sub", textContent: "Or put it on this site and send a link." }),
      el("label", { className: "check", htmlFor: "giftConsent" }, agree, until),
      el("div", { className: "btns" }, upload));
    const result = el("div");
    const list = el("div");
    slot.replaceChildren(el("section", { className: "print-shop" }, el("h3", { textContent: "A private link" }), consent, result, list));
    let latest = null;

    async function destroy(record) {
      if (!confirm("Delete this present from the server? Its link stops working at once.")) return;
      try {
        await call(`api/gifts/${record.id}`, { method: "DELETE", key: record.key });
      } catch (err) {
        if (err.status !== 404) return fail(err.message);
      }
      keep(saved().filter((r) => r.id !== record.id));
      if (latest?.id === record.id) {
        latest = null;
        address.value = "";
        result.replaceChildren(el("p", { className: "sub", role: "status", textContent: "Deleted. That link no longer works." }));
        consent.hidden = false;
      }
      listLinks();
    }

    /** One link: its address, date, delete button and (if offered) the extras. */
    function describe(record) {
      const url = linkFor(record.id);
      const copy = el("button", { type: "button", textContent: "Copy link" });
      copy.addEventListener("click", async () => {
        await navigator.clipboard?.writeText(url).then(() => (copy.textContent = "Copied"), () => {});
      });
      const remove = el("button", { type: "button", className: "ghost", textContent: "Delete it" });
      remove.addEventListener("click", () => destroy(record));
      const when = el("p", { className: "sub", textContent: linkLasts(record.expiresAt) });
      const box = el("div", {},
        el("p", { className: "gift-link" }, el("a", { href: url, target: "_blank", rel: "noopener", textContent: url })),
        when,
        el("div", { className: "btns" }, copy, remove),
        el("p", { className: "sub" }, "To delete it from another device, keep this private address: ",
          el("a", { href: manageFor(record), target: "_blank", rel: "noopener", textContent: "delete link" }), ". Don't send it to them."));
      extras?.then((x) => x.attach(box, record, (next) => {
        record.expiresAt = next.expiresAt;
        when.textContent = linkLasts(next.expiresAt);
        keep(saved().map((r) => (r.id === record.id ? { ...r, expiresAt: next.expiresAt } : r)));
      }, fail));
      return box;
    }

    function listLinks() {
      const others = saved().filter((r) => r.id !== latest?.id);
      list.replaceChildren();
      if (!others.length) return;
      const items = others.map((r) => el("li", {}, el("details", { className: "help" },
        el("summary", { textContent: `${r.to ? `For ${r.to}` : "A present"}, until ${giftDate(r.expiresAt)}` }), describe(r))));
      list.append(el("p", { className: "sub", textContent: "Links made in this browser:" }), el("ul", {}, ...items));
    }

    function reset() {
      latest = null;
      agree.checked = false;
      upload.disabled = true;
      consent.hidden = false;
      result.replaceChildren();
      until.textContent = `Store this present, with its photos, on this site's server until ${giftDate(Date.now() + days * DAY)} (${days} days). Anyone who has the link can see them.`;
      listLinks();
    }

    agree.addEventListener("change", () => (upload.disabled = !agree.checked));
    upload.addEventListener("click", async () => {
      const built = getBuilt();
      if (!built || !agree.checked) return;
      upload.disabled = true;
      upload.textContent = "Uploading…";
      fail("");
      try {
        const { manifest, still, target, gift } = built;
        const body = JSON.stringify({ consent: true, manifest, still, target, gift });
        if (body.length > config.giftLinks.maxBytes) throw new Error("This present is too big to store. Send the file instead, or choose fewer tiles.");
        const made = await call("api/gifts", { method: "POST", body });
        latest = { id: made.id, key: made.deleteKey, expiresAt: made.expiresAt, to: gift.to };
        const stored = keep([latest, ...saved()]);
        consent.hidden = true;
        address.value = linkFor(made.id);
        result.replaceChildren(describe(latest));
        if (!stored) result.append(el("p", { className: "warning", textContent: "This browser wouldn't save your delete key. Copy the delete link above now." }));
        listLinks();
      } catch (err) {
        fail(err.message);
      } finally {
        upload.textContent = "Upload and make the link";
        upload.disabled = !agree.checked;
      }
    });

    reset();
    return {
      reset,
      refresh: listLinks,
      /** What the card may say about how long this address works. */
      lastsFor: (url) => {
        const found = [latest, ...saved()].find((r) => r && linkFor(r.id) === url);
        return found ? linkLasts(found.expiresAt) : "";
      },
    };
  }

  return { mount };
}
