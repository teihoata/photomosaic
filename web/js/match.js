/**
 * Pure-JS tile matcher shared by the Web Worker and tests.
 *
 * Each photo and each tile's patch of the main photo is a small grid of CIELAB
 * colours (see signature.js). Tiles that matter most choose first; scores
 * balance likeness against usage, group fairness and closeness to the same
 * photo; then pairs of photos trade places wherever that helps.
 */

/** Lightness carries faces and edges, so it counts for more than colour. */
const L_WEIGHT = 1.25;
/**
 * The finish shifts a tile's average colour part of the way to the picture but
 * can't move its light and dark parts, so shape counts a little more. The average
 * still counts enough that the finish never has to push harder than it used to.
 */
const MEAN_WEIGHT = 1.4;
const SHAPE_WEIGHT = 1.5;
/** How much more likeness counts in the most important tiles. */
const IMPORTANT = 5;
/** How much of a use a small tile counts as, beside a usual one. */
const SMALL_LOAD = 0.15;
/** Penalty for the same photo touching itself; falls with distance squared. */
const NEAR_PENALTY = 400000;
/** Copies with under three tiles between them stand out, so that is a last resort. */
const TOO_NEAR = 4;
const TOO_NEAR_PENALTY = 150000;
/** Tries per tile at trading places. */
const TRADES = 60;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Split signatures into an average and what is left, weighted so that plain
 * squared differences give the distance. Nine sub-areas' worth, whatever the
 * signature's size, keeps it in step with the usage weights.
 */
function prepare(labs, count, dims) {
  const areas = dims / 3;
  const shapeScale = Math.sqrt((SHAPE_WEIGHT * 9) / areas);
  const meanScale = Math.sqrt(MEAN_WEIGHT * 9);
  const means = new Float32Array(count * 3);
  const shapes = new Float32Array(count * dims);
  for (let i = 0; i < count; i++) {
    for (let ch = 0; ch < 3; ch++) {
      const w = ch === 0 ? L_WEIGHT : 1;
      let sum = 0;
      for (let k = ch; k < dims; k += 3) sum += labs[i * dims + k];
      const mean = sum / areas;
      means[i * 3 + ch] = mean * w * meanScale;
      for (let k = ch; k < dims; k += 3) shapes[i * dims + k] = (labs[i * dims + k] - mean) * w * shapeScale;
    }
  }
  return { means, shapes, dims };
}

/** Distance between patch `c` and photo `t`, given up on once it passes `limit`. */
function distance(cells, c, photos, t, limit = Infinity) {
  let sum = 0;
  for (let k = 0; k < 3; k++) {
    const d = cells.means[c * 3 + k] - photos.means[t * 3 + k];
    sum += d * d;
  }
  const { dims } = cells;
  const a = c * dims;
  const b = t * dims;
  for (let k = 0; k < dims && sum < limit; k += 12) {
    for (let n = k; n < k + 12 && n < dims; n++) {
      const d = cells.shapes[a + n] - photos.shapes[b + n];
      sum += d * d;
    }
  }
  return sum;
}

/** Tile middles and half-sides, measured in usual tiles so penalties mean the same at any size. */
function places(tiling, cols, count) {
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const half = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const size = tiling ? tiling.sizes[i] / tiling.per : 1;
    half[i] = size / 2;
    x[i] = (tiling ? tiling.xs[i] / tiling.per : i % cols) + half[i];
    y[i] = (tiling ? tiling.ys[i] / tiling.per : Math.floor(i / cols)) + half[i];
  }
  return { x, y, half };
}

/**
 * How much of a "use" each tile is. A small tile shows its photo at a fraction
 * of the size, so it wears the photo out less; without this a face made of small
 * tiles would soon run out of photos that suit it.
 */
const loadOf = ({ half }) => Float32Array.from(half, (h) => (h < 0.5 ? SMALL_LOAD : 1));

/** What two tiles showing the same photo cost, by the room between them. Small ones measure it in their own size. */
function nearCost({ x, y, half }, a, b, minDist) {
  const size = Math.min(1, Math.max(half[a], half[b]) * 2);
  const d = Math.max(1, (Math.hypot(x[a] - x[b], y[a] - y[b]) - half[a] - half[b]) / size + 1);
  if (d > minDist) return 0;
  return NEAR_PENALTY / (d * d) + (d < TOO_NEAR ? TOO_NEAR_PENALTY : 0);
}

/**
 * The best photo for one tile of a finished mosaic, leaving every other tile
 * alone. Returns -1 when every photo is excluded.
 */
export function nextBestTile({ tilesCount, labs, cellLabs, cols, tiling, assigned, excluded, options = {} }, cell) {
  const minDist = options.minDist ?? 9;
  const usageWeight = options.usageWeight ?? 2200;
  const skip = new Set(excluded);
  const dims = labs.length / tilesCount;
  const photos = prepare(labs, tilesCount, dims);
  const cells = prepare(cellLabs.subarray(cell * dims, (cell + 1) * dims), 1, dims);
  const spots = places(tiling, cols, assigned.length);

  // Penalty for each photo already sitting near this tile.
  const near = new Float64Array(tilesCount);
  const loads = loadOf(spots);
  const used = new Float64Array(tilesCount);
  for (let i = 0; i < assigned.length; i++) {
    used[assigned[i]] += loads[i];
    if (i !== cell) near[assigned[i]] += nearCost(spots, i, cell, minDist);
  }

  let best = -1;
  let bestScore = Infinity;
  for (let t = 0; t < tilesCount; t++) {
    if (skip.has(t)) continue;
    const u = used[t];
    const extra = u * usageWeight + u * u * usageWeight * 0.45 + near[t];
    if (extra >= bestScore) continue;
    const score = extra + distance(cells, 0, photos, t, bestScore - extra);
    if (score < bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

/**
 * @param {object} input
 * @param {number} input.tilesCount
 * @param {Float32Array} input.labs - one signature per photo
 * @param {Int32Array} input.groupIdx - tilesCount
 * @param {Int32Array} input.groupCounts - number of groups
 * @param {Float32Array} input.cellLabs - one signature per tile, the same length each
 * @param {number} input.totalCells
 * @param {number} input.cols
 * @param {number} input.rows
 * @param {object} [input.tiling] - tile places and sizes (see tiling.js); an even cols x rows grid without
 * @param {Float32Array} [input.weights] - how much each tile matters, 0..1
 * @param {object} input.options - seed, minDist, usageWeight, fair, fairReuse, maxGroupShare
 * @param {Iterable<number>} [input.excluded] - tile indexes that must not be used
 * @param {Iterable<[number, number]>} [input.pinned] - [cell, tile] pairs fixed in advance
 * @param {(step: number, total: number) => void} [onProgress]
 */
export function solveMatch(input, onProgress) {
  const {
    tilesCount,
    labs,
    groupIdx,
    groupCounts: allGroupCounts,
    cellLabs,
    totalCells,
    cols,
    rows,
    tiling = null,
    weights = null,
    options = {},
  } = input;

  const seed = options.seed ?? 42;
  const minDist = options.minDist ?? 9;
  const usageWeight = options.usageWeight ?? 2200;
  const fair = options.fair ?? true;
  const fairReuse = Math.max(1, options.fairReuse ?? 4);

  if (!tilesCount || tilesCount < 1) {
    throw new Error("No usable photos to match.");
  }
  if ((tiling ? tiling.count : rows * cols) !== totalCells) {
    throw new Error("Grid dimensions do not match the cell count.");
  }

  const excluded = new Uint8Array(tilesCount);
  const groupCounts = Array.from(allGroupCounts);
  let usable = tilesCount;
  for (const t of input.excluded ?? []) {
    if (!(t >= 0 && t < tilesCount) || excluded[t]) continue;
    excluded[t] = 1;
    usable--;
    groupCounts[groupIdx[t]]--;
  }
  if (!usable) throw new Error("No usable photos to match.");

  const groupCount = groupCounts.length;
  const hasMultipleGroups = groupCount > 1;

  const spots = places(tiling, cols, totalCells);
  const loads = loadOf(spots);
  const totalLoad = loads.reduce((sum, n) => sum + n, 0);

  // --- Target share per branch -------------------------------------------
  const sqrtWeights = new Float64Array(groupCount);
  let sumSqrt = 0;
  for (let g = 0; g < groupCount; g++) {
    sqrtWeights[g] = Math.sqrt(groupCounts[g]);
    sumSqrt += sqrtWeights[g];
  }
  let targetPerGroup = new Float64Array(groupCount);
  for (let g = 0; g < groupCount; g++) {
    targetPerGroup[g] = (sqrtWeights[g] / Math.max(1, sumSqrt)) * totalLoad;
  }

  // Fair branch balance ("water-filling"): every branch gets the same share,
  // except branches too small to fill it within the repeat limit.
  // The repeat limit grows automatically if the library is small relative to
  // the grid, so a modest photo collection can still fill any mosaic.
  let effectiveMaxReuse = 99;
  let maxTilesByGroup = new Float64Array(groupCount).fill(totalLoad);
  let effectiveReuse = 0;

  if (fair && hasMultipleGroups) {
    let reuseLimit = fairReuse;
    let caps = Array.from(groupCounts, (c) => c * reuseLimit);
    let capSum = caps.reduce((a, c) => a + c, 0);
    if (capSum < totalLoad) {
      reuseLimit = Math.max(reuseLimit, Math.ceil(totalLoad / Math.max(1, usable)));
      caps = Array.from(groupCounts, (c) => c * reuseLimit);
    }
    let lo = 0;
    let hi = totalLoad;
    for (let it = 0; it < 60; it++) {
      const mid = (lo + hi) / 2;
      let sum = 0;
      for (let g = 0; g < groupCount; g++) sum += Math.min(caps[g], mid);
      if (sum < totalLoad) lo = mid;
      else hi = mid;
    }
    targetPerGroup = new Float64Array(groupCount);
    for (let g = 0; g < groupCount; g++) targetPerGroup[g] = Math.min(caps[g], hi);
    maxTilesByGroup = new Float64Array(groupCount);
    for (let g = 0; g < groupCount; g++) {
      maxTilesByGroup[g] = Math.min(caps[g], Math.ceil(targetPerGroup[g] * 1.03) + 2);
    }
    effectiveReuse = reuseLimit;
    effectiveMaxReuse = reuseLimit;
  } else if (hasMultipleGroups) {
    // Soft balance: strong quadratic penalty against target shares.
    effectiveReuse = 0;
    effectiveMaxReuse = 99;
  } else {
    effectiveReuse = 0;
    effectiveMaxReuse = 99;
  }

  const effectiveGroupWeight = hasMultipleGroups ? 22000 : 0;

  // --- Randomized cell visit order ---------------------------------------
  const rand = mulberry32(seed);
  let order = new Int32Array(totalCells);
  for (let i = 0; i < totalCells; i++) order[i] = i;
  for (let i = totalCells - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = order[i];
    order[i] = order[j];
    order[j] = tmp;
  }

  // Important tiles first, while every photo is still fresh. In steps, so
  // tiles that matter alike stay shuffled and no corner gets the leftovers.
  if (weights) {
    const step = (i) => Math.round(weights[i] * 8);
    order = order.sort((a, b) => step(b) - step(a));
  }
  const gain = Float32Array.from({ length: totalCells }, (_, i) => 1 + IMPORTANT * (weights ? weights[i] : 0));

  const dims = labs.length / tilesCount;
  const photos = prepare(labs, tilesCount, dims);
  const cells = prepare(cellLabs, totalCells, dims);

  const assigned = new Int32Array(totalCells).fill(-1);
  const usageCount = new Int32Array(tilesCount);
  const load = new Float64Array(tilesCount);
  const groupUsage = new Float64Array(groupCount);
  const tilePositions = new Array(tilesCount); // lazily created lists of the tiles showing each photo

  // Trading places is the last fifth of the bar.
  const placing = totalCells * 0.8;
  const reportEvery = Math.max(1, Math.floor(totalCells / 40));

  const place = (cellIdx, t) => {
    assigned[cellIdx] = t;
    usageCount[t]++;
    load[t] += loads[cellIdx];
    groupUsage[groupIdx[t]] += loads[cellIdx];
    (tilePositions[t] ??= []).push(cellIdx);
  };
  const pinned = new Uint8Array(totalCells);
  // Pinned cells go first, so everything else is balanced around them.
  for (const [cell, t] of input.pinned ?? []) {
    if (cell >= 0 && cell < totalCells && t >= 0 && t < tilesCount && !excluded[t] && assigned[cell] < 0) {
      place(cell, t);
      pinned[cell] = 1;
    }
  }

  for (let step = 0; step < totalCells; step++) {
    const cellIdx = order[step];

    let bestTile = -1;
    let bestScore = Infinity;

    for (let t = 0; t < tilesCount; t++) {
      if (assigned[cellIdx] >= 0) break;
      if (excluded[t]) continue;
      if (effectiveReuse > 0 && load[t] >= effectiveMaxReuse) continue;

      const gIdx = groupIdx[t];
      if (hasMultipleGroups && fair && groupUsage[gIdx] >= maxTilesByGroup[gIdx]) continue;

      const u = load[t];
      let score = u * usageWeight + u * u * (usageWeight * 0.45);

      if (effectiveGroupWeight > 0) {
        const ratio = groupUsage[gIdx] / Math.max(1, targetPerGroup[gIdx]);
        score += ratio * ratio * effectiveGroupWeight;
      }

      if (minDist > 0) {
        const positions = tilePositions[t];
        if (positions) {
          for (const other of positions) score += nearCost(spots, other, cellIdx, minDist);
        }
      }

      if (score >= bestScore) continue;
      score += distance(cells, cellIdx, photos, t, (bestScore - score) / gain[cellIdx]) * gain[cellIdx];

      if (score < bestScore) {
        bestScore = score;
        bestTile = t;
      }
    }

    if (assigned[cellIdx] < 0) {
      if (bestTile === -1) {
        throw new Error(
          `Not enough usable photos (${usable.toLocaleString()}) to fill ${totalCells.toLocaleString()} cells. Add more photos or reduce tiles per row.`
        );
      }
      place(cellIdx, bestTile);
    }

    if (onProgress && step % reportEvery === 0) onProgress(Math.floor(((step + 1) / totalCells) * placing), totalCells);
  }

  // --- Trading places -----------------------------------------------------
  // Photos already placed swap tiles wherever both together look better or sit
  // further from their copies. How often each photo is used never changes.
  const nearby = (t, cell, except) => {
    let sum = 0;
    for (const other of tilePositions[t]) if (other !== cell && other !== except) sum += nearCost(spots, other, cell, minDist);
    return sum;
  };
  const cost = Float64Array.from(assigned, (t, i) => distance(cells, i, photos, t) * gain[i]);
  const free = order.filter((i) => !pinned[i]);
  const tries = free.length > 1 ? free.length * TRADES : 0;
  const reportTrade = Math.max(1, Math.floor(tries / 10));
  for (let n = 0; n < tries; n++) {
    if (onProgress && n % reportTrade === 0) onProgress(Math.floor(placing + (n / tries) * (totalCells - placing)), totalCells);
    const a = free[n % free.length];
    const b = free[Math.floor(rand() * free.length)];
    const ta = assigned[a];
    const tb = assigned[b];
    if (ta === tb) continue;
    const before = cost[a] + cost[b] + nearby(ta, a, -1) + nearby(tb, b, -1);
    const nextA = distance(cells, a, photos, tb, before / gain[a]) * gain[a];
    if (nextA >= before) continue;
    const nextB = distance(cells, b, photos, ta, (before - nextA) / gain[b]) * gain[b];
    if (nextA + nextB >= before) continue;
    if (nextA + nextB + nearby(tb, a, b) + nearby(ta, b, a) >= before - 1e-3) continue;
    assigned[a] = tb;
    assigned[b] = ta;
    cost[a] = nextA;
    cost[b] = nextB;
    tilePositions[ta][tilePositions[ta].indexOf(a)] = b;
    tilePositions[tb][tilePositions[tb].indexOf(b)] = a;
  }
  onProgress?.(totalCells, totalCells);

  let uniqueUsed = 0;
  let maxReuse = 0;
  for (let t = 0; t < tilesCount; t++) {
    const u = usageCount[t];
    if (u > 0) uniqueUsed++;
    if (u > maxReuse) maxReuse = u;
  }

  return {
    assigned,
    usageCount,
    groupUsage,
    targetPerGroup,
    effectiveReuse,
    uniqueUsed,
    maxReuse,
  };
}
