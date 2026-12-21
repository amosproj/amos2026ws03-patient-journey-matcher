// Small helpers for the page: elements, SVG shapes and animations.

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

const isThere = (child: Child): child is Node | string =>
  child !== null && child !== undefined && child !== false;

/** Listeners (`onclick`), flags (`hidden: true`) and attributes; `null` and `false` leave one out. */
function assign(element: Element, props: Props): void {
  for (const [name, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (typeof value === "function") {
      element.addEventListener(name.slice(2), value as EventListener);
    } else {
      element.setAttribute(name, value === true ? "" : String(value));
    }
  }
}

export function h<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[Tag] {
  const element = document.createElement(tag);
  assign(element, props);
  element.append(...children.filter(isThere));
  return element;
}

export function shape<Tag extends keyof SVGElementTagNameMap>(
  tag: Tag,
  props: Props = {},
  ...children: Child[]
): SVGElementTagNameMap[Tag] {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  assign(element, props);
  element.append(...children.filter(isThere));
  return element;
}

/** The element with this id, which `index.html` has. */
export function byId<Type extends Element = HTMLElement>(id: string): Type {
  const element = document.getElementById(id);
  if (!element) throw new Error(`index.html has no #${id}`);
  return element as unknown as Type;
}

/** The size of 1rem, which grows with the width of the window. */
export function rem(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

const stillness = matchMedia("(prefers-reduced-motion: reduce)");
/** Whether the visitor asked for no motion: everything then goes straight to its result. */
export const isStill = (): boolean => stillness.matches;

export const EASE_OUT = "cubic-bezier(.22, 1, .36, 1)";
export const easeOut = (time: number): number => 1 - (1 - time) ** 4;
export const easeInOut = (time: number): number =>
  time < 0.5 ? 8 * time ** 4 : 1 - (-2 * time + 2) ** 4 / 2;

/** Runs `step` with 0 to 1 over `duration` milliseconds; the returned function stops it. */
export function animate(
  duration: number,
  ease: (time: number) => number,
  step: (share: number) => void,
  done?: () => void,
): () => void {
  if (isStill() || duration === 0) {
    step(1);
    done?.();
    return () => {};
  }
  const started = performance.now();
  let frame = requestAnimationFrame(function next(now) {
    const time = Math.min(1, Math.max(0, (now - started) / duration));
    step(ease(time));
    if (time < 1) frame = requestAnimationFrame(next);
    else done?.();
  });
  return () => cancelAnimationFrame(frame);
}
