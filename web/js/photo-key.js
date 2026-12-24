/**
 * Which photo sits where, as grid references. Pure maths, no DOM.
 *
 * References follow the usual tile grid: letters across, numbers down. Small
 * tiles add a quarter (B7a top left, b top right, c bottom left, d bottom
 * right) and large ones give the squares they cover (B7–C8).
 */

/** 0 → A, 25 → Z, 26 → AA. */
export function columnName(index) {
  let name = "";
  for (let n = index; n >= 0; n = Math.floor(n / 26) - 1) name = String.fromCharCode(65 + (n % 26)) + name;
  return name;
}

export function tileRef({ per, xs, ys, sizes }, i) {
  const at = (x, y) => `${columnName(Math.floor(x / per))}${Math.floor(y / per) + 1}`;
  const [x, y, s] = [xs[i], ys[i], sizes[i]];
  if (s < per) return `${at(x, y)}${"abcd"[(y % per) * 2 + (x % per)]}`;
  if (s > per) return `${at(x, y)}–${at(x + s - 1, y + s - 1)}`;
  return at(x, y);
}

/**
 * Every photo used, numbered from the top left of the mosaic.
 *
 * @returns {{photos:{number:number,tile:number,uses:number,refs:string[]}[], numberAt:Int32Array}}
 *   numberAt gives the photo number on each placed tile, 0 on one that doesn't show
 */
export function photoIndex(tiling, assigned, hidden = null) {
  const order = Array.from({ length: tiling.count }, (_, i) => i).sort(
    (a, b) => tiling.ys[a] - tiling.ys[b] || tiling.xs[a] - tiling.xs[b]
  );
  const byTile = new Map();
  const numberAt = new Int32Array(tiling.count);
  for (const i of order) {
    if (hidden?.[i]) continue;
    let photo = byTile.get(assigned[i]);
    if (!photo) {
      photo = { number: byTile.size + 1, tile: assigned[i], uses: 0, refs: [] };
      byTile.set(assigned[i], photo);
    }
    photo.uses++;
    photo.refs.push(tileRef(tiling, i));
    numberAt[i] = photo.number;
  }
  return { photos: [...byTile.values()], numberAt };
}

/** Split the grid into pages of at most maxCols × maxRows usual tiles, evenly. */
export function sections(cols, rows, maxCols = 14, maxRows = 19) {
  const across = Math.ceil(cols / maxCols);
  const down = Math.ceil(rows / maxRows);
  const edge = (length, parts, n) => Math.round((length * n) / parts);
  const out = [];
  for (let r = 0; r < down; r++) {
    for (let c = 0; c < across; c++) {
      out.push({ c0: edge(cols, across, c), c1: edge(cols, across, c + 1), r0: edge(rows, down, r), r1: edge(rows, down, r + 1) });
    }
  }
  return out;
}
