/**
 * The colours a pattern can use. The names and values are our own: no maker's
 * range or colour name is copied. Each craft offers the ones its pieces are
 * commonly sold in; people match them to a shop's by eye or by sRGB value.
 *
 * Letters: s studs, b beads, d diamond dots, x thread.
 */
const COLOURS = `
Chalk white|#f7f6f1|sbdx
Oat milk|#eae0cb|sbdx
Pale mist|#d9dde0|sbdx
Pebble grey|#b9bcbd|sbdx
Rain grey|#969a9d|sbdx
Slate grey|#6f757a|sbdx
Storm grey|#50565c|sbdx
Charcoal|#34383d|sbdx
Ink black|#16171a|sbdx
Driftwood|#aca193|bdx
Mushroom|#857a6e|sbdx
Peat|#4b433c|dx
Shell pink|#fcd6ce|bdx
Porcelain skin|#f0c8ae|sbdx
Peach skin|#e9b999|sbdx
Honey skin|#d69f77|sbdx
Almond skin|#bd845c|sbdx
Chestnut skin|#9b6544|sbdx
Umber skin|#764731|sbdx
Cocoa skin|#54332a|sbdx
Espresso|#35231f|sbdx
Rosy tan|#cf9583|dx
Warm clay|#b06f5d|bdx
Sand dune|#dbc49a|sbdx
Wet sand|#b89e72|sbdx
Tussock|#94794c|dx
Bronze|#6d5530|sbdx
Butter|#f7e9a4|bdx
Lemon|#f6dd4f|sbdx
Kōwhai gold|#f2b81f|sbdx
Mustard|#c6962a|bdx
Apricot|#fbc48b|sbdx
Mandarin|#f58a2c|sbdx
Pumpkin|#d9641e|bdx
Rust|#a5451f|sbdx
Coral|#f3806a|sbdx
Tomato|#de3f2f|bdx
Pōhutukawa red|#b91f2b|sbdx
Cherry|#8a1a2b|sbdx
Mulberry|#571d2c|dx
Blush|#f4b9bd|sbdx
Rose|#e18197|bdx
Fuchsia|#d13f7f|sbdx
Plum|#8c2f62|sbdx
Orchid|#dba3d3|bdx
Heather|#a878b4|sbdx
Violet|#74449a|sbdx
Aubergine|#432a56|bdx
Lilac|#c9c0e6|sbdx
Bluebell|#8b8bd0|bdx
Indigo|#3f3d86|sbdx
Midnight|#1c2446|sbdx
Ice blue|#c2e2f3|sbdx
Clear sky|#97c8e8|sbdx
Harbour|#5399d0|sbdx
Cobalt|#2467b8|sbdx
Deep sea|#174479|sbdx
Denim|#6b89a8|sbdx
Tūī teal|#1d6f7c|sbdx
Dark lagoon|#0f3f4b|dx
Lagoon|#35a5b1|sbdx
Glacier|#9fd8d3|bdx
Mint|#bfe6c6|sbdx
Pounamu|#1f7a55|sbdx
Kawakawa|#174b38|sbdx
Jade|#4fb287|bdx
Fern|#4d9143|sbdx
Bush green|#2f5a2b|bdx
Apple|#8cc251|sbdx
Lime|#cbdc5e|sbdx
Olive|#7b8038|sbdx
Moss|#4d5227|dx
Lichen|#a9b48b|bdx
Sage|#7d9279|sbdx
`;

export const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

const ALL = COLOURS.trim().split("\n").map((line) => {
  const [name, hex, crafts] = line.split("|");
  return Object.freeze({ name, hex, rgb: Object.freeze(hexToRgb(hex)), crafts });
});

const of = (letter) => Object.freeze(ALL.filter((c) => c.crafts.includes(letter)));

export const PALETTES = Object.freeze({ studs: of("s"), beads: of("b"), dots: of("d"), stitch: of("x") });

const LINEAR = Float64Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

/** 8-bit sRGB to light, 0..1. */
export const toLinear = (v) => LINEAR[v];

/** Linear light to OKLab, where equal steps look equal. Writes L, a, b at `at`. */
export function linearToOklab(r, g, b, out, at = 0) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  out[at] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[at + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[at + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return out;
}

export const rgbToOklab = ([r, g, b]) => linearToOklab(LINEAR[r], LINEAR[g], LINEAR[b], [0, 0, 0]);
