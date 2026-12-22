import { expect, test } from "vitest";
import { branches, trunk, trunkDown } from "./branches.ts";
import type { Point } from "./line.ts";

const space = { from: { x: 0, y: 300 }, to: 90, spacing: 10, bend: 12 };

/** The vertical and horizontal parts of a branch after it has left the trunk. */
function parts(branch: Point[]) {
  const [, , top, bottom, turn, end] = branch;
  return {
    x: top.x,
    from: Math.min(top.y, bottom.y),
    to: Math.max(top.y, bottom.y),
    y: end.y,
    turn: turn.x,
  };
}

test("every branch ends at its ring, in the order of the sources", () => {
  const heights = [80, 190, 310, 480];
  const ends = branches(heights, space).map((points) => points.at(-1));
  expect(ends).toEqual(heights.map((y) => ({ x: 90, y })));
});

test("no branch crosses another one", () => {
  const all = branches([40, 120, 200, 280, 350, 420, 500], space).map(parts);
  for (const a of all) {
    for (const b of all) {
      const crosses =
        a !== b && a.x > b.turn && a.from < b.y && a.to > b.y && a.x < 90;
      expect(crosses).toBe(false);
    }
  }
});

test("many branches run closer together instead of past their rings", () => {
  const heights = Array.from({ length: 30 }, (_, index) => 310 + index * 20);
  for (const { turn } of branches(heights, space).map(parts)) {
    expect(turn).toBeLessThanOrEqual(90);
  }
});

test("without events ahead the trunk goes straight on", () => {
  const now = { x: 100, y: 300 };
  const heights = trunk(now, 300, 400, 12).map(({ y }) => y);
  expect(new Set(heights)).toEqual(new Set([300]));
});

test("with events ahead the trunk goes down to the free lane first", () => {
  expect(trunk({ x: 100, y: 50 }, 300, 400, 12)).toEqual([
    { x: 100, y: 50 },
    { x: 100, y: 288 },
    { x: 112, y: 300 },
    { x: 400, y: 300 },
  ]);
});

test("on a narrow page the trunk runs down on the left", () => {
  const way = trunkDown({ x: 200, y: 50 }, 100, 30, 400, 10);
  expect(way.at(0)).toEqual({ x: 200, y: 50 });
  expect(way.slice(-2)).toEqual([
    { x: 30, y: 110 },
    { x: 30, y: 400 },
  ]);
});
