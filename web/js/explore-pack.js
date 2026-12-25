/**
 * Packs the explorable mosaic into one self-contained HTML file: which photos
 * it stores, how big it will be, and the page itself. No DOM.
 */
import { packTiling } from "./tiling.js";
import { hiddenTiles } from "./shape-paint.js";

/** `large` is the side of the extra copy shown on tap, where the original is still to hand. */
export const QUALITIES = Object.freeze([
  Object.freeze({ id: "small", label: "Small file", side: 96, q: 0.7, large: 0 }),
  Object.freeze({ id: "standard", label: "Standard", side: 144, q: 0.78, large: 0 }),
  Object.freeze({ id: "best", label: "Best", side: 200, q: 0.84, large: 480 }),
]);

/** Most email services take attachments up to 25 MB, and an older iPhone opens that. */
export const MAX_FILE_BYTES = 24 * 1024 * 1024;
export const MIN_SIDE = 48;

/**
 * The name shown in the file. It takes only the caption, never a file name:
 * photo names stay out of a file that gets passed around.
 */
export const exploreTitle = (caption) => String(caption ?? "").trim() || "Our family mosaic";

/** Data URIs are base64: four characters for every three bytes. */
export const base64Bytes = (bytes) => Math.ceil(bytes / 3) * 4;

/**
 * Store each photo once, however often the mosaic uses it.
 * @param {ArrayLike<number>} assigned library index for every tile
 * @returns {{photos:number[], cells:number[]}} library indices in order of first
 *   use, and for every tile the position of its photo in that list
 */
export function dedupeAssigned(assigned) {
  const at = new Map();
  const photos = [];
  const cells = Array.from(assigned, (tile) => {
    let i = at.get(tile);
    if (i === undefined) {
      i = photos.push(tile) - 1;
      at.set(tile, i);
    }
    return i;
  });
  return { photos, cells };
}

/**
 * How big the file will be.
 * @param {object} p photos: how many are stored; thumbBytes: average JPEG size;
 *   larges: how many also get a large copy; largeBytes: its average size;
 *   fixedBytes: the page's own code, picture and data
 */
export function estimateBytes({ photos, thumbBytes, larges = 0, largeBytes = 0, fixedBytes }) {
  return Math.round(fixedBytes + photos * base64Bytes(thumbBytes) + larges * base64Bytes(largeBytes));
}

/**
 * Shrink a quality until the file fits the ceiling: large copies go first, then
 * the thumbnails get smaller. JPEG size is taken to follow the area.
 * @returns {{side:number,q:number,large:number,bytes:number,reduced:boolean,fits:boolean}}
 */
export function fitQuality(quality, sample, { photos, originals = 0, fixedBytes, max = MAX_FILE_BYTES }) {
  let { side, large } = quality;
  const bytes = () =>
    estimateBytes({
      photos,
      thumbBytes: sample.thumbBytes * (side / quality.side) ** 2,
      larges: large ? originals : 0,
      largeBytes: sample.largeBytes,
      fixedBytes,
    });
  if (large && bytes() > max) large = 0;
  while (side > MIN_SIDE && bytes() > max) side = Math.max(MIN_SIDE, Math.floor((side * 0.9) / 4) * 4);
  const total = bytes();
  return { side, q: quality.q, large, bytes: total, reduced: side !== quality.side || large !== quality.large, fits: total <= max };
}

/**
 * Everything the file's viewer needs apart from the two full pictures.
 * Rectangles are in page pixels.
 */
export function buildManifest({ title, caption, page, tiling, cells, photos, blend, tint, shape = null }) {
  if (cells.length !== tiling.count) throw new Error("Every tile needs a photo.");
  if (cells.some((i) => !photos[i])) throw new Error("A tile points at a photo that isn't in the file.");
  const uses = new Array(photos.length).fill(0);
  const hidden = shape ? hiddenTiles(shape, tiling) : null;
  cells.forEach((photo, i) => {
    if (!hidden?.[i]) uses[photo]++;
  });
  return {
    v: 1,
    title,
    caption,
    page: { width: page.width, height: page.height, style: page.style, inner: page.inner, caption: page.caption },
    cols: tiling.cols,
    rows: tiling.rows,
    tiling: packTiling(tiling),
    cells,
    uses,
    blend,
    tint,
    ...(shape ? { shape } : {}),
    photos: photos.map((p) => (p.large ? { t: p.thumb, l: p.large } : { t: p.thumb })),
  };
}

export const EXPLORE_MODULES = Object.freeze([
  "color.js", "signature.js", "crop.js", "viewer.js", "tiling.js", "layout.js", "shape-paint.js",
  "imaging.js", "gestures.js", "explore-game.js", "explore-runtime.js",
]);

const moduleVar = (file) => `__${file.replace(/\W/g, "_")}`;

/**
 * Join plain ES modules into one classic script, each in its own scope. Only
 * named `import {…} from "./x.js"` and `export const|function|class` are used.
 * @param {{name:string, source:string}[]} modules in dependency order
 */
export function bundleModules(modules) {
  const seen = new Set();
  const parts = modules.map(({ name, source }) => {
    const exported = [];
    let body = source.replace(/^import\s*\{([^}]*)\}\s*from\s*"\.\/([^"]+)";?/gm, (_, names, file) => {
      if (!seen.has(file)) throw new Error(`${name} needs ${file} before it.`);
      return `const {${names.replace(/\s+as\s+/g, ": ")}} = ${moduleVar(file)};`;
    });
    body = body.replace(/^export\s+((?:async\s+)?function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm, (_, kind, id) => {
      exported.push(id);
      return `${kind} ${id}`;
    });
    if (/^\s*(import|export)\b/m.test(body)) throw new Error(`${name} has an import or export that can't be bundled.`);
    seen.add(name);
    return `const ${moduleVar(name)} = (() => {\n${body}\nreturn { ${exported.join(", ")} };\n})();`;
  });
  return `"use strict";\n${parts.join("\n")}`;
}

export const escapeText = (text) =>
  String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Nothing may be fetched: the browser itself enforces this inside the file. */
export const CSP = "default-src 'none'; img-src data: blob:; font-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const SERIF = '"Newsreader","Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif';

/**
 * The typeface, carried inside the file with its credit. `font` is a data URI,
 * or "" when it couldn't be loaded. Its length is what it adds to the file.
 */
export const fontCss = (font) =>
  font
    ? `/* Newsreader font. Copyright 2020 The Newsreader Project Authors (https://github.com/productiontype/Newsreader). SIL Open Font License 1.1: https://openfontlicense.org */
@font-face{font-family:"Newsreader";src:url(${font}) format("woff2");font-weight:400 600}
`
    : "";

const STYLE = `
*{box-sizing:border-box}
[hidden]{display:none !important}
html,body{margin:0;background:#141414;color:#f6f1e7;font-family:${SERIF}}
/* Newsreader's small letters are short: keep running text and buttons as easy to read. */
body{font-size-adjust:.5}
h1,h2{font-weight:400;margin:0;font-size-adjust:none}
button{white-space:nowrap;font:inherit;font-size:.95rem;min-height:2.75rem;min-width:2.75rem;padding:.4rem .9rem;border:1px solid #6b655a;background:#1d1b18;color:#f6f1e7;cursor:pointer}
#outBtn,#inBtn{font-size:1.4rem;line-height:1}
button.primary{background:#a8441f;border-color:#a8441f;color:#fff}
button:disabled{opacity:.4;cursor:default}
:focus-visible{outline:2px solid #f0a283;outline-offset:2px}
#still{display:block;max-width:100%;height:auto;margin:0 auto}
.note{padding:.75rem 1rem;margin:0;text-align:center;font-size:.9rem;color:#cfc6b4}
body.live{position:fixed;inset:0;overflow:hidden;display:flex;flex-direction:column}
header{display:flex;gap:.5rem;align-items:center;justify-content:space-between;padding:.5rem .75rem;padding-top:max(.5rem,env(safe-area-inset-top))}
header h1{font-size:1.05rem;line-height:1.4;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}
#stage{flex:1;min-height:0;position:relative}
#view{position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
footer{padding:.5rem .75rem;padding-bottom:max(.5rem,env(safe-area-inset-bottom))}
.bar{display:flex;gap:.4rem;justify-content:center;flex-wrap:wrap;align-items:center}
#hintText{margin:0 0 .4rem;text-align:center;font-size:.85rem;color:#cfc6b4}
#game{display:flex;gap:.75rem;align-items:center;justify-content:center;flex-wrap:wrap;margin-bottom:.5rem}
#goal{width:72px;height:72px;border:2px solid #f6f1e7;flex:0 0 auto}
#game p{margin:0;font-size:.95rem;flex:1 1 12rem;max-width:22rem}
dialog{border:1px solid #6b655a;background:#1d1b18;color:#f6f1e7;padding:1rem;width:min(30rem,calc(100vw - 1.5rem));max-height:calc(100vh - 1.5rem);text-align:center}
dialog::backdrop{background:rgba(0,0,0,.75)}
dialog img{display:block;width:100%;max-height:60vh;object-fit:contain;margin:0 auto .75rem}
dialog h2{font-size:1.15rem;margin-bottom:.75rem}
header{flex-wrap:wrap}
header h1{flex:1 1 8rem;min-width:0}
header button{flex:0 0 auto;max-width:100%;white-space:normal}
#view:focus-visible{outline-offset:-3px}
body.live{overflow:auto}
header,footer{flex:none}
#stage{min-height:40vh}
`;

const BODY = `
<header hidden><h1 id="title"></h1><button type="button" id="findBtn" class="primary">Find this photo</button></header>
<div id="stage" hidden><canvas id="view" tabindex="0" role="application" aria-label="The mosaic. Arrow keys move, plus and minus zoom, 0 shows it all, Enter opens the photo in the middle."></canvas></div>
<footer hidden>
<div id="game" hidden><img id="goal" alt="The photo to find" width="72" height="72"><p id="gameText" role="status"></p>
<div class="bar"><button type="button" id="helpBtn">Hint</button><button type="button" id="nextBtn">Another photo</button><button type="button" id="stopBtn">Stop</button></div></div>
<p id="hintText">Pinch or scroll to zoom. Tap a photo to see it.</p>
<div class="bar"><button type="button" id="outBtn" aria-label="Zoom out">−</button><button type="button" id="inBtn" aria-label="Zoom in">+</button><button type="button" id="fitBtn">Whole picture</button></div>
</footer>
<dialog id="card" aria-labelledby="cardText"><img id="cardImage" alt="A photo from the mosaic"><h2 id="cardText"></h2><button type="button" id="closeBtn">Close</button></dialog>
`;

const NOTE = "To zoom into the photos and play, open this file in a web browser with JavaScript. Some file and email previews only show the picture.";

/**
 * The whole file. `still` (the finished page) shows even where scripts don't
 * run; `target` is the main photo, small, for finishing tiles when zoomed in.
 */
export function buildHtml({ manifest, still, target, script, gift, font = "" }) {
  const data = JSON.stringify({ ...manifest, target }).replace(/</g, "\\u003c");
  const code = script.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
  const title = escapeText(manifest.title);
  return `<!DOCTYPE html>
<html lang="en-NZ">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>${title}</title>
<style>${fontCss(font)}${STYLE}${gift?.style ?? ""}</style>
</head>
<body>
${gift ? gift.cover : `<p id="note" class="note">${NOTE}</p>`}
<img id="still" src="${still}" alt="${title}"${gift ? " hidden" : ""}>
${BODY}
<script type="application/json" id="data">${data}</script>
<script>
${code}
__explore_runtime_js.startExplorer(document);${gift ? "\n__gift_runtime_js.startGift(document);" : ""}
</script>
</body>
</html>
`;
}
