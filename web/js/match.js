/**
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
 * @param {(step: number, total: number) => void} [onProgress]
 */
export function solveMatch(input, onProgress) {
  const {
    tilesCount,
    labs,
    groupIdx,
    groupCounts,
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
      reuseLimit = Math.max(reuseLimit, Math.ceil(totalCells / Math.max(1, tilesCount)));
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

  for (let step = 0; step < totalCells; step++) {
    const cellIdx = order[step];
    const row = Math.floor(cellIdx / cols);
    const col = cellIdx - row * cols;
    const cellBase = cellIdx * 27;

    let bestTile = -1;
    let bestScore = Infinity;

    for (let t = 0; t < tilesCount; t++) {
      if (effectiveReuse > 0 && usageCount[t] >= effectiveMaxReuse) continue;

      const gIdx = groupIdx[t];
      if (hasMultipleGroups && fair && groupUsage[gIdx] >= maxTilesByGroup[gIdx]) continue;

      const tileBase = t * 27;
      let score = 0;
      for (let i = 0; i < 27; i += 3) {
        const dL = (cellLabs[cellBase + i] - labs[tileBase + i]) * 1.25;
        const da = cellLabs[cellBase + i + 1] - labs[tileBase + i + 1];
        const db = cellLabs[cellBase + i + 2] - labs[tileBase + i + 2];
        score += dL * dL + da * da + db * db;
      }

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

    if (bestTile === -1) {
      throw new Error(
        `Not enough usable photos (${tilesCount.toLocaleString()}) to fill ${totalCells.toLocaleString()} cells. Add more photos or reduce tiles per row.`
      );
    }

    assigned[cellIdx] = bestTile;
    usageCount[bestTile]++;
    groupUsage[groupIdx[bestTile]]++;
    let positions = tilePositions[bestTile];
    if (!positions) {
      positions = [];
      tilePositions[bestTile] = positions;
    }
    positions.push(row, col);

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
