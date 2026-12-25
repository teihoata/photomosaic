/**
 * The gift page: what may go in it, how long it lasts and the page itself. No
 * DOM. The studio uses it to make the offline file, and server/src/gifts.js to
 * build the page behind a private link, so the two can't drift apart.
 */
import { EXPLORE_MODULES, buildHtml, escapeText } from "./explore-pack.js";

export const MAX_MOMENTS = 10;
export const TEXT_LIMITS = Object.freeze({ to: 60, from: 60, message: 600, caption: 80 });
export const SITE_URL = "https://mosaic.marcusball.nz/";
export const LINK_DAYS = 30;
export const PAID_DAYS = 365;

export const GIFT_MODULES = Object.freeze([...EXPLORE_MODULES, "gift-motion.js", "gift-runtime.js"]);

/** dd/mm/yyyy at GMT+12. */
export const giftDate = (ms) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "Etc/GMT-12", day: "2-digit", month: "2-digit", year: "numeric" }).format(ms);

export const FILE_LASTS = "This present is a file. It works for as long as you keep it, with no internet.";
export const linkLasts = (expiresAt) => `This link works until ${giftDate(expiresAt)}. After that the present is deleted.`;

const line = (value, max) =>
  Array.from(String(value ?? "").replace(/\s+/g, " ").trim()).slice(0, max).join("");

/** The message keeps its line breaks. */
const paragraphs = (value, max) =>
  Array.from(String(value ?? "").replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()).slice(0, max).join("");

/**
 * The maker's words and choices, trimmed to the limits.
 * @param {object} gift to, from, message, start (tile), moments [{photo, caption}]
 * @param {{photos:number, tiles:number}} counts what the mosaic holds
 */
export function cleanGift(gift, { photos, tiles }) {
  const seen = new Set();
  const moments = [];
  for (const m of Array.isArray(gift?.moments) ? gift.moments : []) {
    if (moments.length >= MAX_MOMENTS) break;
    if (!Number.isInteger(m?.photo) || m.photo < 0 || m.photo >= photos || seen.has(m.photo)) continue;
    seen.add(m.photo);
    moments.push({ photo: m.photo, caption: line(m.caption, TEXT_LIMITS.caption) });
  }
  const start = Number.isInteger(gift?.start) && gift.start >= 0 && gift.start < tiles ? gift.start : Math.floor(tiles / 2);
  return {
    to: line(gift?.to, TEXT_LIMITS.to),
    from: line(gift?.from, TEXT_LIMITS.from),
    message: paragraphs(gift?.message, TEXT_LIMITS.message),
    start,
    moments,
  };
}

/** The tile showing `photo` that is nearest the middle of the picture, or -1. */
export function tileFor(cells, photo, tiling, hidden = null) {
  let best = -1;
  let near = Infinity;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] !== photo || hidden?.[i]) continue;
    const half = tiling.sizes[i] / 2;
    // A little above the middle, where a portrait's face usually is.
    const d = Math.hypot(tiling.xs[i] + half - tiling.ucols / 2, tiling.ys[i] + half - tiling.urows * 0.42);
    if (d < near) [best, near] = [i, d];
  }
  return best;
}

const STYLE = `
#gift{position:fixed;inset:0;z-index:5;background:#141414;display:flex;flex-direction:column;overflow:auto;text-align:center}
#gift>section{margin:auto;width:100%;max-width:34rem;padding:1.25rem;padding-bottom:max(1.25rem,env(safe-area-inset-bottom))}
#gift h2{font-size:clamp(1.8rem,8vw,2.6rem);line-height:1.15;overflow-wrap:anywhere}
.giftMessage{white-space:pre-line;overflow-wrap:anywhere;font-size:1.1rem;line-height:1.5;margin:.8rem 0}
.giftFrom{margin:.4rem 0 0;color:#cfc6b4;overflow-wrap:anywhere}
.lasts{font-size:.85rem;color:#cfc6b4;margin:1rem 0 0}
#present{display:block;margin:1.25rem auto;border:0;background:none;padding:0;width:min(56vw,14rem);min-height:0}
#present svg{display:block;width:100%;height:auto;overflow:visible}
#present .lid{transition:transform .6s ease-in,opacity .6s ease-in;transform-origin:50% 100%}
#present.open .lid{transform:translateY(-60px) rotate(-14deg);opacity:0}
#momentImage{display:block;width:min(100%,56vh);aspect-ratio:1;object-fit:cover;margin:0 auto;border:6px solid #f6f1e7}
#momentCaption{min-height:1.6em;font-size:1.25rem;margin:.8rem 0 .4rem;overflow-wrap:anywhere;font-size-adjust:none}
#momentCount{font-size:.85rem;color:#cfc6b4;margin:0 0 .8rem}
#flight{position:absolute;inset:0;width:100%;height:100%}
#skipBtn{position:absolute;right:.75rem;bottom:max(.75rem,env(safe-area-inset-bottom));background:rgba(20,20,20,.75)}
#gift.fading{opacity:0;transition:opacity .5s}
.giftEnd{display:flex;gap:.4rem;justify-content:center;align-items:center;flex-wrap:wrap;margin-top:.4rem}
.giftEnd a{display:inline-flex;align-items:center;min-height:2.75rem;color:#f0a283;padding:0 .5rem}
footer .lasts{margin:.3rem 0 0;text-align:center}
#greeting .bar{margin-top:1.25rem}
#gift button{white-space:normal;max-width:100%}
@media(prefers-reduced-motion:reduce){#present .lid,#gift.fading{transition:none}}
`;

const PRESENT = `<svg viewBox="0 0 200 200" aria-hidden="true">
<rect x="24" y="84" width="152" height="100" fill="#a8441f"/><rect x="88" y="84" width="24" height="100" fill="#f0d9cd"/>
<g class="lid"><rect x="14" y="60" width="172" height="30" fill="#c2552c"/><rect x="88" y="60" width="24" height="30" fill="#f6e5da"/>
<path d="M100 60C70 10 30 28 52 50c10 10 30 12 48 10zM100 60c30-50 70-32 48-10-10 10-30 12-48 10z" fill="#f0d9cd"/></g></svg>`;

/** The wrapped present and the steps after it. Every word of the maker's is escaped. */
function cover(gift, lasts) {
  const to = gift.to ? `For ${escapeText(gift.to)}` : "For you";
  return `<div id="gift">
<section id="wrapped"><h2>${to}</h2>
<button type="button" id="present" aria-label="Unwrap your present">${PRESENT}</button>
<button type="button" id="unwrapBtn" class="primary">Unwrap your present</button>
<p class="lasts">${escapeText(lasts)}</p>
<noscript><p class="lasts">Open this in a web browser with JavaScript to unwrap it. Some file and email previews can't.</p></noscript></section>
<section id="greeting" hidden><h2 tabindex="-1">${to}</h2>
${gift.message ? `<p class="giftMessage">${escapeText(gift.message)}</p>` : ""}
${gift.from ? `<p class="giftFrom">With love from ${escapeText(gift.from)}</p>` : ""}
<div class="bar"><button type="button" id="goBtn" class="primary">${gift.moments.length ? "See the moments" : "See your picture"}</button></div></section>
<section id="moments" hidden><img id="momentImage" alt="A favourite photo"><p id="momentCaption" aria-live="polite"></p><p id="momentCount"></p>
<div class="bar"><button type="button" id="momentNext" class="primary">Next</button><button type="button" id="momentSkip">Skip to the picture</button></div></section>
<canvas id="flight" role="img" aria-label="The photos fly in and make one big picture" hidden></canvas>
<button type="button" id="skipBtn" hidden>Skip</button>
</div>`;
}

/**
 * The whole gift page.
 * @param {object} p manifest, still, target, script as for buildHtml (script
 *   bundles GIFT_MODULES); gift from cleanGift(); lasts: how long it works;
 *   font: the typeface as a data URI, as for buildHtml; makeUrl: where "make one for someone" goes
 */
export function buildGiftHtml({ manifest, still, target, script, gift, lasts, makeUrl = SITE_URL, font = "" }) {
  const html = buildHtml({
    // The tab title has no name in it: titles end up in histories and previews.
    manifest: { ...manifest, title: "A present for you", gift: { start: gift.start, moments: gift.moments, lasts, makeUrl } },
    still,
    target,
    script,
    font,
    gift: { style: STYLE, cover: cover(gift, lasts) },
  });
  return html.replace('<meta name="referrer"', '<meta name="robots" content="noindex, nofollow">\n<meta name="referrer"');
}
