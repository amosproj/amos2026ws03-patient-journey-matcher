import type { Point } from "./line.ts";
import { byId, rem } from "./page.ts";
import { hideTip, showTip, type TipText } from "./tip.ts";

/** The line as the ring needs it, in the coordinates of its picture. */
export interface RingLine {
  picture: Element;
  stops: () => readonly Point[];
  now: () => number;
  /** Whether a point of the window is on the line and not on the graph above it. */
  holds: (point: { clientY: number }) => boolean;
  tipOf: (event: number) => TipText;
}

/** Moves the ring with the pointer on the line and with the keys on the ring itself. */
export function controlRing(
  { picture, stops, now, holds, tipOf }: RingLine,
  on: {
    choose: (event: number) => void;
    /** The ring follows the pointer at `x`, next to `event`. */
    drag: (x: number, event: number) => void;
    drop: () => void;
  },
) {
  const map = byId("map");
  let isDragging = false;

  const xOf = (event: PointerEvent) =>
    event.clientX - picture.getBoundingClientRect().left;

  function nearest(x: number): number {
    const distances = stops().map((stop) => Math.abs(stop.x - x));
    return distances.lastIndexOf(Math.min(...distances));
  }

  function hover(event: PointerEvent) {
    const index = nearest(xOf(event));
    const at = stops()[index];
    const y = event.clientY - picture.getBoundingClientRect().top;
    const isNear =
      Math.abs(xOf(event) - at.x) < 1.4 * rem() &&
      Math.abs(y - at.y) < 2.4 * rem();
    if (isNear && index !== now()) showTip(picture, at, tipOf(index));
    else hideTip();
  }

  map.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || stops().length === 0 || !holds(event)) return;
    isDragging = true;
    map.setPointerCapture(event.pointerId);
    hideTip();
    on.choose(nearest(xOf(event)));
  });
  map.addEventListener("pointermove", (event) => {
    if (stops().length === 0) return;
    if (isDragging) on.drag(xOf(event), nearest(xOf(event)));
    else if (event.pointerType === "mouse" && holds(event)) hover(event);
  });
  for (const end of ["pointerup", "pointercancel"] as const) {
    map.addEventListener(end, () => {
      if (isDragging) on.drop();
      isDragging = false;
    });
  }
  map.addEventListener("pointerleave", hideTip);

  byId("now").addEventListener("keydown", (event) => {
    const steps: Record<string, number> = {
      ArrowLeft: now() - 1,
      ArrowDown: now() - 1,
      ArrowRight: now() + 1,
      ArrowUp: now() + 1,
      Home: 0,
      End: stops().length - 1,
    };
    if (!(event.key in steps)) return;
    event.preventDefault();
    // the page has the arrow keys too, for a presenter who clicked elsewhere
    event.stopPropagation();
    on.choose(steps[event.key]);
  });
}
