/**
 * FROZEN COPY of web/js/match.js as it was before mixed tile sizes, kept only so
 * sharpness.test.js can measure the new solver against it. Do not improve it.
 *
 * Pure-JS tile matcher shared by the Web Worker and tests.
 * Mirrors scripts/build-mosaic.mjs: randomized cell order, 3x3 CIELAB
 * signatures, quadratic usage balancing, group fairness with water-filling,
 * and spatial anti-repeat penalties.
 */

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

function colourDistance(cellLabs, cellBase, labs, tileBase) {
  let sum = 0;
  for (let i = 0; i < 27; i += 3) {
    const dL = (cellLabs[cellBase + i] - labs[tileBase + i]) * 1.25;
    const da = cellLabs[cellBase + i + 1] - labs[tileBase + i + 1];
    const db = cellLabs[cellBase + i + 2] - labs[tileBase + i + 2];
    sum += dL * dL + da * da + db * db;
  }
  return sum;
}

/**
 * The best photo for one cell of a finished mosaic, leaving every other cell
 * alone. Returns -1 when every photo is excluded.
 */
export function nextBestTile({ tilesCount, labs, cellLabs, cols, assigned, usageCount, excluded, options = {} }, cell) {
  const minDist = options.minDist ?? 9;
  const usageWeight = options.usageWeight ?? 2200;
  const skip = new Set(excluded);
  const row = Math.floor(cell / cols);
  const col = cell % cols;

  // Penalty for each photo already sitting near this cell.
  const near = new Map();
  const reach = Math.floor(minDist);
  for (let dr = -reach; dr <= reach; dr++) {
    for (let dc = -reach; dc <= reach; dc++) {
      const d2 = dr * dr + dc * dc;
      const c = col + dc;
      const i = (row + dr) * cols + c;
      if (!d2 || d2 > minDist * minDist || c < 0 || c >= cols || i < 0 || i >= assigned.length) continue;
      near.set(assigned[i], (near.get(assigned[i]) ?? 0) + 180000 / d2);
    }
  }

  let best = -1;
  let bestScore = Infinity;
  for (let t = 0; t < tilesCount; t++) {
    if (skip.has(t)) continue;
    const u = usageCount[t];
    const score = colourDistance(cellLabs, cell * 27, labs, t * 27) + u * usageWeight + u * u * usageWeight * 0.45 + (near.get(t) ?? 0);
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
 * @param {Float32Array} input.labs - tilesCount * 27
 * @param {Int32Array} input.groupIdx - tilesCount
 * @param {Int32Array} input.groupCounts - number of groups
 * @param {Float32Array} input.cellLabs - totalCells * 27
 * @param {number} input.totalCells
 * @param {number} input.cols
 * @param {number} input.rows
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
  if (rows * cols !== totalCells) {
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

  // --- Target share per branch -------------------------------------------
  const sqrtWeights = new Float64Array(groupCount);
  let sumSqrt = 0;
  for (let g = 0; g < groupCount; g++) {
    sqrtWeights[g] = Math.sqrt(groupCounts[g]);
    sumSqrt += sqrtWeights[g];
  }
  let targetPerGroup = new Float64Array(groupCount);
  for (let g = 0; g < groupCount; g++) {
    targetPerGroup[g] = (sqrtWeights[g] / Math.max(1, sumSqrt)) * totalCells;
  }

  // Fair branch balance ("water-filling"): every branch gets the same share,
  // except branches too small to fill it within the repeat limit.
  // The repeat limit grows automatically if the library is small relative to
  // the grid, so a modest photo collection can still fill any mosaic.
  let effectiveMaxReuse = 99;
  let maxTilesByGroup = new Float64Array(groupCount).fill(totalCells);
  let effectiveReuse = 0;

  if (fair && hasMultipleGroups) {
    let reuseLimit = fairReuse;
    let caps = Array.from(groupCounts, (c) => c * reuseLimit);
    let capSum = caps.reduce((a, c) => a + c, 0);
    if (capSum < totalCells) {
      reuseLimit = Math.max(reuseLimit, Math.ceil(totalCells / Math.max(1, usable)));
      caps = Array.from(groupCounts, (c) => c * reuseLimit);
    }
    let lo = 0;
    let hi = totalCells;
    for (let it = 0; it < 60; it++) {
      const mid = (lo + hi) / 2;
      let sum = 0;
      for (let g = 0; g < groupCount; g++) sum += Math.min(caps[g], mid);
      if (sum < totalCells) lo = mid;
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
  const order = new Int32Array(totalCells);
  for (let i = 0; i < totalCells; i++) order[i] = i;
  for (let i = totalCells - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = order[i];
    order[i] = order[j];
    order[j] = tmp;
  }

  const assigned = new Int32Array(totalCells).fill(-1);
  const usageCount = new Int32Array(tilesCount);
  const groupUsage = new Int32Array(groupCount);
  const tilePositions = new Array(tilesCount); // lazily created [ [row, col], ... ]
  const minDistSq = minDist * minDist;

  const reportEvery = Math.max(1, Math.floor(totalCells / 50));

  const place = (cellIdx, t) => {
    assigned[cellIdx] = t;
    usageCount[t]++;
    groupUsage[groupIdx[t]]++;
    (tilePositions[t] ??= []).push(Math.floor(cellIdx / cols), cellIdx % cols);
  };
  // Pinned cells go first, so everything else is balanced around them.
  for (const [cell, t] of input.pinned ?? []) {
    if (cell >= 0 && cell < totalCells && t >= 0 && t < tilesCount && !excluded[t] && assigned[cell] < 0) place(cell, t);
  }

  for (let step = 0; step < totalCells; step++) {
    const cellIdx = order[step];
    const row = Math.floor(cellIdx / cols);
    const col = cellIdx - row * cols;
    const cellBase = cellIdx * 27;

    let bestTile = -1;
    let bestScore = Infinity;

    for (let t = 0; t < tilesCount; t++) {
      if (assigned[cellIdx] >= 0) break;
      if (excluded[t]) continue;
      if (effectiveReuse > 0 && usageCount[t] >= effectiveMaxReuse) continue;

      const gIdx = groupIdx[t];
      if (hasMultipleGroups && fair && groupUsage[gIdx] >= maxTilesByGroup[gIdx]) continue;

      let score = colourDistance(cellLabs, cellBase, labs, t * 27);

      const u = usageCount[t];
      score += u * usageWeight + u * u * (usageWeight * 0.45);

      if (effectiveGroupWeight > 0) {
        const ratio = groupUsage[gIdx] / Math.max(1, targetPerGroup[gIdx]);
        score += ratio * ratio * effectiveGroupWeight;
      }

      if (minDist > 0) {
        const positions = tilePositions[t];
        if (positions) {
          for (let p = 0; p < positions.length; p += 2) {
            const dr = positions[p] - row;
            const dc = positions[p + 1] - col;
            const d2 = dr * dr + dc * dc;
            if (d2 <= minDistSq) score += 180000 / Math.max(1, d2);
          }
        }
      }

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

    if (onProgress && (step % reportEvery === 0 || step === totalCells - 1)) {
      onProgress(step + 1, totalCells);
    }
  }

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
