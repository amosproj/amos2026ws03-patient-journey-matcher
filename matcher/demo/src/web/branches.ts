import type { Point } from "./line.ts";

// The way from the current event to its sources: one trunk to the edge of the journey, then one
// branch for each source, bent at 45 degrees like the ones of the logo.

/** From the current event down to the free lane at `lane`, then to the right until `edge`. */
export function trunk(
  now: Point,
  lane: number,
  edge: number,
  bend: number,
): Point[] {
  const drop = lane - now.y;
  const corner = Math.min(bend, Math.abs(drop) / 2, edge - now.x);
  return [
    now,
    { x: now.x, y: lane - Math.sign(drop) * corner },
    { x: now.x + corner, y: lane },
    { x: edge, y: lane },
  ];
}

/** Where the sources are below the journey: down to the free lane, to the left and on down. */
export function trunkDown(
  now: Point,
  lane: number,
  left: number,
  end: number,
  bend: number,
): Point[] {
  return [
    now,
    { x: now.x, y: lane - bend },
    { x: now.x - bend, y: lane },
    { x: left + bend, y: lane },
    { x: left, y: lane + bend },
    { x: left, y: end },
  ];
}

export interface BranchSpace {
  /** Where the trunk ends, and the height it ends at. */
  from: Point;
  /** Where the rings of the sources are. */
  to: number;
  /** The distance between two branches that run side by side. */
  spacing: number;
  bend: number;
}

/**
 * One branch to each ring height, in the order of `heights`. Next to the trunk's end they run
 * side by side: the farther a ring, the sooner its branch turns, so none crosses another.
 */
export function branches(
  heights: readonly number[],
  { from, to, spacing, bend }: BranchSpace,
): Point[][] {
  const order = heights.map((height, index) => ({ height, index }));
  const above = order.filter(({ height }) => height < from.y);
  const below = order.filter(({ height }) => height >= from.y);
  above.sort((a, b) => a.height - b.height);
  below.sort((a, b) => b.height - a.height);
  const paths: Point[][] = heights.map(() => []);
  for (const side of [above, below]) {
    // the branches share the room: many of them run closer together
    const room = to - from.x - 2 * bend;
    const step = Math.min(spacing, room / Math.max(1, side.length));
    side.forEach(({ height, index }, place) => {
      const x = from.x + bend + place * step;
      const rise = height - from.y;
      const corner = Math.min(bend, Math.abs(rise) / 2);
      const up = Math.sign(rise) * corner;
      paths[index] = [
        from,
        { x: x - corner, y: from.y },
        { x, y: from.y + up },
        { x, y: height - up },
        { x: x + corner, y: height },
        { x: to, y: height },
      ];
    });
  }
  return paths;
}
