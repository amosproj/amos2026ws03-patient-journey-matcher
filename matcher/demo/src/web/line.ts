// The geometry of a patient journey drawn as one line: time runs from left to right, and the
// height says what kind of event it is. Nothing here touches the page.

export interface Point {
  x: number;
  y: number;
}

/**
 * The rows of the line, from the top. The line lies low while the patient only has visits and
 * rises when something happens.
 */
export const ROWS = [
  "Turning points",
  "Treatment",
  "Decisions",
  "Tests",
  "Visits",
] as const;
export const TURNING_POINT = 0;
export const TREATMENT = 1;
export const VISIT = 4;

// The type of an event is free text in the contract, so its words decide, the first match wins.
const ROW_WORDS: [RegExp, number][] = [
  [
    /diagnos(is|e)\b|progress|relapse|recurrence|emergency|adverse|exacerbation|complication/,
    TURNING_POINT,
  ],
  [/board|decision|conference/, 2],
  [
    /test|lab|diagnostic|imaging|biops|patholog|scop|catheter|workup|staging|screening|study|analysis/,
    3,
  ],
  [
    /therap|treatment|surg|operation|procedure|medic|radiation|chemo|transplant|thromb|admission|palliative|rehabilitation/,
    TREATMENT,
  ],
];

/** The row of an event type such as `tumor_board`; a type it does not know counts as a visit. */
export function rowOf(type: string): number {
  const words = type.toLowerCase();
  return ROW_WORDS.find(([pattern]) => pattern.test(words))?.[1] ?? VISIT;
}

const DAY_MS = 86_400_000;
const dayOf = (date: string) => Date.parse(date) / DAY_MS;

/**
 * Where the events stand between `from` and `to`. A gap grows with the square root of its days:
 * the busy weeks around a diagnosis stay readable next to years of follow-up.
 */
export function eventPositions(
  dates: readonly string[],
  from: number,
  to: number,
  closest = 34,
): number[] {
  if (dates.length < 2) return dates.map(() => to);
  const gaps = dates
    .slice(1)
    .map((date, index) =>
      Math.sqrt(Math.max(0, dayOf(date) - dayOf(dates[index]))),
    );
  const width = to - from;
  const least = Math.min(closest, (width / gaps.length) * 0.62);
  const total = gaps.reduce((sum, gap) => sum + gap, 0);
  const rest = width - least * gaps.length;
  const positions = [from];
  for (const gap of gaps) {
    const share = total > 0 ? gap / total : 1 / gaps.length;
    positions.push(positions[positions.length - 1] + least + rest * share);
  }
  return positions;
}

/** Where each new year starts between the events, on the same uneven scale. */
export function yearMarks(
  dates: readonly string[],
  positions: readonly number[],
): { year: number; x: number }[] {
  if (dates.length < 2) return [];
  const first = Number(dates[0].slice(0, 4));
  const last = Number(dates[dates.length - 1].slice(0, 4));
  return Array.from({ length: last - first }, (_, index) => {
    const year = first + index + 1;
    const start = dayOf(`${year}-01-01`);
    const next = dates.findIndex((date) => dayOf(date) >= start);
    const before = dayOf(dates[next - 1]);
    const share = (start - before) / (dayOf(dates[next]) - before);
    const from = positions[next - 1];
    return { year, x: from + (positions[next] - from) * share };
  });
}

/** The line through the stops: it stays on the row of an event until shortly before the next one. */
export function lineThrough(stops: readonly Point[]): Point[] {
  return stops.flatMap((stop, index) => {
    const before = stops[index - 1];
    if (!before || before.y === stop.y) return [stop];
    const climb = Math.max(10, Math.abs(stop.y - before.y) * 0.42);
    const run = Math.min((stop.x - before.x) * 0.84, climb);
    return [{ x: stop.x - run, y: before.y }, stop];
  });
}

/** The point of the line at `x`; its ends count for what lies outside of it. */
export function pointAt(line: readonly Point[], x: number): Point {
  const next = line.findIndex((point) => point.x >= x);
  if (next === 0) return line[0];
  if (next === -1) return line[line.length - 1];
  const [a, b] = [line[next - 1], line[next]];
  const share = b.x === a.x ? 1 : (x - a.x) / (b.x - a.x);
  return { x, y: a.y + (b.y - a.y) * share };
}

/** The line before and after `x`; both parts hold the point where it is cut. */
export function cutAt(line: readonly Point[], x: number): [Point[], Point[]] {
  const cut = pointAt(line, x);
  return [
    [...line.filter((point) => point.x < cut.x), cut],
    [cut, ...line.filter((point) => point.x > cut.x)],
  ];
}

const round = (value: number) => Math.round(value * 100) / 100;

/** The SVG path along `points`, with corners rounded by `radius` where there is room. */
export function pathThrough(points: readonly Point[], radius: number): string {
  if (points.length === 0) return "";
  const at = ({ x, y }: Point) => `${round(x)} ${round(y)}`;
  const towards = (from: Point, to: Point, distance: number): Point => {
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    return {
      x: from.x + ((to.x - from.x) / length) * distance,
      y: from.y + ((to.y - from.y) / length) * distance,
    };
  };
  let path = `M${at(points[0])}`;
  for (let index = 1; index < points.length - 1; index++) {
    const [before, corner, after] = points.slice(index - 1, index + 2);
    const room = Math.min(
      radius,
      Math.hypot(corner.x - before.x, corner.y - before.y) / 2,
      Math.hypot(after.x - corner.x, after.y - corner.y) / 2,
    );
    path += `L${at(towards(corner, before, room))}Q${at(corner)} ${at(towards(corner, after, room))}`;
  }
  return `${path}L${at(points[points.length - 1])}`;
}
