import { type Point, pointAt, TREATMENT, TURNING_POINT } from "./line.ts";

export interface Label {
  /** The place of the event in the journey. */
  index: number;
  /** The middle of the text, and the baseline of its first line. */
  x: number;
  y: number;
  lines: string[];
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const MOST = 6;
const LINES = 2;
const CHARACTERS = 21;
/** The width of an average letter and the height of a line, in rem. */
const LETTER = 0.47;
const LINE = 1.16;

/**
 * Names the turning points and treatments on the line, as far as there is room: no label covers
 * another one or the line. The others are named when the pointer is on them.
 */
export function placeLabels(
  events: readonly { label: string; row: number; at: Point }[],
  line: readonly Point[],
  { left, right, unit }: { left: number; right: number; unit: number },
): Label[] {
  const placed: { label: Label; box: Box }[] = [];
  const candidates = events
    .map((event, index) => ({ ...event, index }))
    .filter(({ row }) => row === TURNING_POINT || row === TREATMENT)
    // turning points first, then the latest treatments
    .sort((a, b) => a.row - b.row || b.index - a.index);
  for (const { label, at, index } of candidates) {
    if (placed.length === MOST) break;
    const lines = wrap(label);
    const width = Math.max(...lines.map((text) => text.length)) * LETTER * unit;
    const x = Math.min(right - width / 2, Math.max(left + width / 2, at.x));
    // clear of the ring, which is the largest mark on the line
    const bottom = at.y - 1.3 * unit;
    const top = bottom - lines.length * LINE * unit;
    const box = { left: x - width / 2, right: x + width / 2, top, bottom };
    const free =
      placed.every((other) => !overlap(box, other.box, 0.5 * unit)) &&
      !crosses(line, box, 0.3 * unit);
    if (!free) continue;
    placed.push({ label: { index, x, y: top + 0.92 * unit, lines }, box });
  }
  return placed.map(({ label }) => label);
}

/** The label on at most two lines, without what stands in brackets and shortened if need be. */
export function wrap(label: string): string[] {
  const words = label.replace(/\s*\([^)]*\)/g, "").split(/\s+/);
  const lines = [""];
  for (const word of words) {
    const last = lines[lines.length - 1];
    const longer = last ? `${last} ${word}` : word;
    if (longer.length <= CHARACTERS || !last) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  if (lines.length <= LINES) return lines;
  const kept = lines.slice(0, LINES);
  // "trotz", "mittels" or a dash say nothing at the end
  kept[LINES - 1] = `${kept[LINES - 1].replace(/([\s,:–-]+\p{Ll}*)+$/u, "")} …`;
  return kept;
}

function overlap(a: Box, b: Box, margin: number): boolean {
  return (
    a.left < b.right + margin &&
    b.left < a.right + margin &&
    a.top < b.bottom + margin / 2 &&
    b.top < a.bottom + margin / 2
  );
}

function crosses(line: readonly Point[], box: Box, margin: number): boolean {
  const [first, last] = [line[0].x, line[line.length - 1].x];
  for (
    let x = Math.max(first, box.left);
    x <= Math.min(last, box.right);
    x += 3
  ) {
    const { y } = pointAt(line, x);
    if (y > box.top - margin && y < box.bottom + margin) return true;
  }
  return false;
}
