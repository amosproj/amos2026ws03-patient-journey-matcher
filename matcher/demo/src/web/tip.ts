import type { Point } from "./line.ts";
import { byId, h, rem } from "./page.ts";

export interface TipText {
  /** A quiet line above the text. */
  about: string;
  title?: string;
  text?: string;
  /** A quiet line below it. */
  note?: string;
}

/** Shows a text below the point `at` of `picture`, inside of the map. */
export function showTip(
  picture: Element,
  at: Point,
  { about, title, text, note }: TipText,
) {
  const tip = byId("tip");
  const quiet = (line: string) => h("small", {}, line);
  tip.replaceChildren(quiet(about));
  if (title) tip.append(h("b", {}, title));
  if (text) tip.append(h("span", {}, text));
  if (note) tip.append(quiet(note));
  tip.hidden = false;
  const frame = picture.getBoundingClientRect();
  const area = byId("map").getBoundingClientRect();
  const width = tip.offsetWidth;
  const left = at.x + frame.left - area.left - width / 2;
  tip.style.left = `${Math.min(area.width - width, Math.max(0, left))}px`;
  tip.style.top = `${at.y + frame.top - area.top + 1.1 * rem()}px`;
}

export function hideTip() {
  byId("tip").hidden = true;
}
