/** The "find this photo" game's choices. Pure maths, no DOM. */

/** Which stored photo to ask for next: any one in the picture but the last. */
export function chooseGoal(count, previous = -1, random = Math.random) {
  if (count <= 1) return 0;
  const i = Math.floor(random() * (count - (previous >= 0 ? 1 : 0)));
  return previous >= 0 && i >= previous ? i + 1 : i;
}

/** The tiles showing a photo. */
export const tilesShowing = (cells, photo) => cells.flatMap((p, i) => (p === photo ? [i] : []));

/**
 * A gentle hint: a circle that holds the tile without centring on it, smaller
 * each time asked. Positions and radius are fractions of the mosaic's width
 * (`y` of its height); `level` is 1 or 2.
 */
export function hintCircle({ x, y }, level, aspect, random = Math.random) {
  const r = level >= 2 ? 0.09 : 0.2;
  const angle = random() * Math.PI * 2;
  const off = random() * r * 0.6;
  return { x: x + Math.cos(angle) * off, y: y + Math.sin(angle) * off * aspect, r };
}

/** How a wrong guess was: distance to the nearest copy, as a share of the width. */
export function warmth(distance) {
  if (distance < 0.08) return "Very close!";
  if (distance < 0.2) return "Warm.";
  if (distance < 0.4) return "Getting cooler.";
  return "Cold.";
}
