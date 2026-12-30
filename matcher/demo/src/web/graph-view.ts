import { fullDate } from "./format.ts";
import {
  type GraphNode,
  placeNodes,
  type Side,
  type Spot,
  shortName,
} from "./graph.ts";
import { type Point, pathThrough, TURNING_POINT } from "./line.ts";
import { animate, byId, easeOut, rem, shape } from "./page.ts";
import { hideTip, showTip } from "./tip.ts";

const MOVE_MS = 620;

interface Drawn {
  item: SVGGElement;
  link: SVGPathElement;
  ring: SVGCircleElement;
  name: SVGTextElement;
  way: Point[];
  shown: number;
}

/** Draws the patient graph on the current day; its nodes drift outwards as time goes by. */
export function createGraphView() {
  const picture = byId<SVGSVGElement>("graph");
  const links = shape("g", { class: "links" });
  const items = shape("g");
  const patient = shape("circle", { class: "patient" });
  const more: Record<Side, SVGTextElement> = {
    found: shape("text", { class: "more-facts" }),
    done: shape("text", { class: "more-facts", "text-anchor": "end" }),
  };
  picture.append(links, items, more.found, more.done, patient);

  let nodes: GraphNode[] = [];
  let firstDay = "";
  let day = "";
  const drawn = new Map<string, Drawn>();
  let lit: ReadonlySet<string> | undefined;
  let stop = () => {};

  function create(node: GraphNode, center: Point): Drawn {
    const link = shape("path");
    const ring = shape("circle", {
      class: node.row === TURNING_POINT ? "turning" : "",
    });
    const name = shape("text", {}, shortName(node.name));
    const item = shape(
      "g",
      {
        class: "node",
        onpointerenter: () => describe(node),
        onpointerleave: hideTip,
      },
      ring,
      name,
    );
    links.append(link);
    items.append(item);
    return { item, link, ring, name, way: Array(6).fill(center), shown: 0 };
  }

  function describe(node: GraphNode) {
    const facts = node.facts.filter((fact) => fact.day <= day);
    const last = facts.at(-1);
    const at = drawn.get(node.id)?.way.at(-1);
    if (!last || !at) return;
    showTip(picture, at, {
      about: `${node.kind}, ${fullDate(last.day)}`,
      title: node.name,
      text: last.text,
      note: facts.length > 1 ? `${facts.length} facts so far` : "",
    });
  }

  function dress() {
    for (const [id, { item, link }] of drawn) {
      for (const element of [item, link]) {
        element.classList.toggle("lit", lit?.has(id) ?? false);
      }
    }
  }

  /** Moves every node to its place on the current day, from where it is now. */
  function draw(duration: number) {
    if (nodes.length === 0) return;
    stop();
    const unit = rem();
    const { width, height } = picture.getBoundingClientRect();
    const oneSided = width < 46 * unit;
    const center = { x: oneSided ? 2 * unit : width / 2, y: height / 2 };
    patient.setAttribute("cx", String(center.x));
    patient.setAttribute("cy", String(center.y));
    const { spots, left } = placeNodes(nodes, day, firstDay, {
      center,
      oneSided,
      width: width - center.x,
      height: height / 2 - 0.6 * unit,
      names: 15 * unit,
      unit,
    });
    for (const side of ["found", "done"] as const) {
      more[side].textContent = left[side] > 0 ? `and ${left[side]} older` : "";
      more[side].setAttribute("x", String(side === "found" ? 0 : width));
      more[side].setAttribute("y", String(height + 0.75 * unit));
    }
    const targets = new Map(spots.map((spot) => [spot.node.id, spot]));
    const moves = nodes.flatMap((node) => {
      const spot = targets.get(node.id);
      const element = drawn.get(node.id) ?? (spot && create(node, center));
      if (!element) return [];
      drawn.set(node.id, element);
      if (spot) dressAs(element, spot, unit);
      const from = { way: element.way, shown: element.shown };
      // what is not known yet on this day goes back into the patient
      const to = {
        way: spot?.way ?? element.way.map(() => center),
        shown: spot ? 1 - 0.45 * spot.age : 0,
      };
      return [{ element, from, to }];
    });
    dress();
    stop = animate(
      duration,
      easeOut,
      (share) => {
        for (const { element, from, to } of moves) {
          element.way = from.way.map(({ x, y }, index) => ({
            x: x + (to.way[index].x - x) * share,
            y: y + (to.way[index].y - y) * share,
          }));
          element.shown = from.shown + (to.shown - from.shown) * share;
          place(element, unit);
        }
      },
      () => {
        for (const [id, { shown }] of drawn) if (shown === 0) remove(id);
      },
    );
  }

  /** The size and side that a node has on the current day. */
  function dressAs({ ring, name }: Drawn, { side, count }: Spot, unit: number) {
    const size = Math.min(0.66, 0.36 + 0.09 * Math.log2(count));
    ring.setAttribute("r", String(size * unit));
    name.setAttribute("text-anchor", side === "found" ? "end" : "start");
    name.setAttribute("dx", String((side === "found" ? -1 : 1) * 1.05 * unit));
  }

  function place({ item, link, ring, name, way, shown }: Drawn, unit: number) {
    const { x, y } = way[way.length - 1];
    link.setAttribute("d", pathThrough(way, 0.4 * unit));
    for (const part of [link, item]) {
      part.style.setProperty("--shown", `${100 * shown}%`);
    }
    ring.setAttribute("cx", String(x));
    ring.setAttribute("cy", String(y));
    name.setAttribute("x", String(x));
    name.setAttribute("y", String(y + 0.34 * unit));
  }

  function remove(id: string) {
    const { item, link } = drawn.get(id) ?? {};
    item?.remove();
    link?.remove();
    drawn.delete(id);
  }

  new ResizeObserver(() => draw(0)).observe(picture);

  return {
    show(next: GraphNode[], days: readonly string[], current: string) {
      stop();
      for (const id of [...drawn.keys()]) remove(id);
      nodes = next;
      firstDay = days[0];
      day = current;
      draw(MOVE_MS);
    },
    moveTo(next: string) {
      day = next;
      hideTip();
      draw(MOVE_MS);
    },
    /** Shows which nodes share a term with the sources. */
    light(ids: Iterable<string>) {
      lit = new Set(ids);
      dress();
    },
    clear() {
      nodes = [];
    },
  };
}
