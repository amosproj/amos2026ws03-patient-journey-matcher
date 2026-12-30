import { branches, trunk, trunkDown } from "./branches.ts";
import { fullDate } from "./format.ts";
import type { Track } from "./journey.ts";
import { placeLabels } from "./labels.ts";
import {
  cutAt,
  eventPositions,
  lineThrough,
  type Point,
  pathThrough,
  pointAt,
  ROWS,
  TURNING_POINT,
  VISIT,
  yearMarks,
} from "./line.ts";
import {
  animate,
  byId,
  easeInOut,
  easeOut,
  h,
  isStill,
  rem,
  shape,
} from "./page.ts";
import { controlRing } from "./ring.ts";

/** The ring of a source in the list, which its branch leads to. */
interface End {
  ring: HTMLElement;
  /** From 0 to 1, how much of the branch is there. */
  grown: number;
}

const MOVE_MS = 420;
/** From where the ring was let go to its event. */
const DROP_MS = 240;
const UNFOLD_MS = 900;
const FLATTEN_MS = 620;
const GROW_MS = 620;
const GROW_DELAY_MS = 45;

/**
 * Draws the open journey as a line, the current event on it as a ring that can be moved, and
 * the branches from there to the sources. The picture spans both sides of the page, so all of
 * it is one SVG over them.
 */
export function createStage({ onMove }: { onMove: (event: number) => void }) {
  const picture = byId<SVGSVGElement>("lines");
  const map = byId("map");
  const handle = byId("now");
  const panel = byId("sources");
  const list = byId("list");

  const rowLines = shape("g", { class: "rows" });
  const years = shape("g", { class: "years" });
  const future = shape("path", { class: "line future" });
  const past = shape("path", { class: "line past" });
  const evidence = shape("path", { class: "line evidence" });
  const stations = shape("g", { class: "stations" });
  const labels = shape("g", { class: "labels" });
  const stem = shape("path", { class: "stem" });
  const signal = shape("path", { class: "signal", pathLength: 1 });
  const listArea = shape("rect");
  const clip = shape("clipPath", { id: "list-area" }, listArea);
  const twigs = shape("g", {
    class: "branches",
    "clip-path": "url(#list-area)",
  });
  const ring = shape("circle", { class: "now" });
  picture.append(
    ...[clip, rowLines, years, future, past, evidence, stations, labels],
    ...[stem, signal, twigs, ring],
  );

  let track: Track = { dates: [], labels: [], rows: [] };
  let now = 0;
  /** Where the events stand on their rows, and how far the line lies flat below the graph. */
  let raised: Point[] = [];
  let flat = 0;
  let stops: Point[] = [];
  let line: Point[] = [];
  /** The line as it stood on the start screen, while it unfolds from there. */
  let origin: Point[] | undefined;
  let unfolded = 1;
  /** Where the ring is; between two events while it moves. */
  let position = 0;
  let ends: End[] = [];
  let chosen: { end: number; events: number[] } | undefined;
  /** The earlier events that the sources build on. */
  let marked: readonly number[] = [];
  let stopMoving = () => {};
  let stopUnfolding = () => {};
  let stopFlattening = () => {};
  /** When the opened journey has unfolded and its sources may appear. */
  let ready = 0;
  let following = 0;

  /** Measures the page and sets what only changes with its size. */
  function layout() {
    if (track.dates.length === 0) return;
    const frame = picture.getBoundingClientRect();
    const area = map.getBoundingClientRect();
    const unit = rem();
    const names = byId("rows").getBoundingClientRect();
    const left = names.right - frame.left + 1.4 * unit;
    const right = area.right - frame.left - 1.2 * unit;
    const top = area.top - frame.top + 4 * unit;
    const bottom = area.bottom - frame.top - 4.6 * unit;
    const height = (row: number) =>
      top + ((bottom - top) * row) / (ROWS.length - 1);
    const xs = eventPositions(track.dates, left, right, 2.1 * unit);
    raised = xs.map((x, index) => ({ x, y: height(track.rows[index]) }));
    position = xs[now];

    byId("rows").replaceChildren(
      ...ROWS.map((name, row) => {
        const item = h("li", {}, name);
        item.style.top = `${height(row) - (area.top - frame.top)}px`;
        return item;
      }),
    );
    rowLines.replaceChildren(
      ...ROWS.map((_, row) =>
        shape("line", {
          x1: left - unit,
          x2: right,
          y1: height(row),
          y2: height(row),
        }),
      ),
    );
    years.replaceChildren(
      ...yearMarks(track.dates, xs)
        // a year without room for its number goes without
        .filter(
          ({ x }, index, all) =>
            index === 0 || x - all[index - 1].x > 2.8 * unit,
        )
        .map(({ year, x }) =>
          shape("text", { x, y: bottom + 2 * unit }, String(year)),
        ),
    );
    const least = Math.min(
      ...xs.slice(1).map((x, index) => x - xs[index]),
      unit,
    );
    // hundreds of events still show as a line and not as an area
    const weight = Math.max(1, Math.min(0.44 * unit, least * 0.5));
    picture.style.setProperty("--weight", `${weight}px`);
    stations.replaceChildren(
      ...raised.map(({ x, y }, index) => {
        const row = track.rows[index];
        const size =
          row === VISIT ? 0.14 * unit : Math.min(0.42 * unit, least * 0.42);
        const kind =
          row === VISIT ? "visit" : row === TURNING_POINT ? "turning" : "";
        return shape("circle", {
          class: `station ${kind}`,
          cx: x,
          cy: y,
          r: size,
        });
      }),
    );
    dress();
    line = lineThrough(raised);
    labels.replaceChildren(
      ...placeLabels(
        track.labels.map((label, index) => ({
          label,
          row: track.rows[index],
          at: raised[index],
        })),
        line,
        { left: left - unit, right: right + 0.6 * unit, unit },
      ).map(({ index, x, y, lines }) =>
        shape(
          "text",
          { "data-event": index, x, y },
          ...lines.map((text, row) =>
            shape("tspan", { x, y: y + row * 1.16 * unit }, text),
          ),
        ),
      ),
    );
    lay(height(VISIT));
  }

  /** Lays the line down as far as `flat` says; its lowest row stays where it is. */
  function lay(ground = Number(rowLines.lastElementChild?.getAttribute("y1"))) {
    stops = raised.map(({ x, y }) => ({ x, y: y + (ground - y) * flat }));
    line = lineThrough(stops);
    [...stations.children].forEach((station, index) => {
      station.setAttribute("cy", String(stops[index].y));
    });
    draw();
  }

  /** Shows on the events what the sources share with them. */
  function dress() {
    [...stations.children].forEach((station, index) => {
      station.classList.toggle("context", marked.includes(index));
      station.classList.toggle("lit", chosen?.events.includes(index) ?? false);
    });
  }

  function draw() {
    if (stops.length === 0) return;
    const unit = rem();
    const frame = picture.getBoundingClientRect();
    const area = map.getBoundingClientRect();
    const at = drawLine(unit);
    const [x, y] = [at.x + frame.left - area.left, at.y + frame.top - area.top];
    handle.style.transform = `translate(${x}px, ${y}px)`;
    drawBranches(at, frame, unit);
    if (chosen && chosen.events.length > 0) {
      const from = Math.min(...chosen.events.map((event) => stops[event].x));
      const [way] = cutAt(cutAt(line, from)[1], at.x);
      evidence.setAttribute("d", pathThrough(way, 0.5 * unit));
    }
  }

  /** Draws the line as far as it has unfolded and returns where the ring is. */
  function drawLine(unit: number): Point {
    let shown = line;
    let at = pointAt(line, position);
    if (origin && unfolded < 1) {
      const from = origin;
      const between = stops.map((stop, index) => ({
        x: from[index].x + (stop.x - from[index].x) * unfolded,
        y: from[index].y + (stop.y - from[index].y) * unfolded,
      }));
      shown = lineThrough(between);
      at = between[now];
    }
    const [before, after] = cutAt(shown, at.x);
    past.setAttribute("d", pathThrough(before, 0.5 * unit));
    future.setAttribute("d", pathThrough(after, 0.5 * unit));
    ring.setAttribute("cx", String(at.x));
    ring.setAttribute("cy", String(at.y));
    const isAhead = (event: number) => stops[event].x > at.x + 1;
    [...stations.children].forEach((station, event) => {
      station.classList.toggle("ahead", isAhead(event));
    });
    for (const label of labels.children) {
      const event = Number(label.getAttribute("data-event"));
      label.classList.toggle("ahead", isAhead(event));
    }
    return at;
  }

  /** Leads the way from the ring to the sources, which are beside the journey or below it. */
  function drawBranches(at: Point, frame: DOMRect, unit: number) {
    const space = panel.getBoundingClientRect();
    const area = list.getBoundingClientRect();
    const edge = { x: space.left - frame.left, y: space.top - frame.top };
    const isBelow = edge.y > 1;
    const bend = 0.8 * unit;
    const corner = 0.5 * unit;
    const last = stops[stops.length - 1].x;
    // With events ahead, the trunk leaves the line and takes the free lane below it.
    const ahead = isBelow
      ? 1
      : Math.min(1, Math.max(0, (last - at.x) / (2 * unit)));
    const free = Math.max(...stops.map(({ y }) => y)) + 3.5 * unit;
    const lane = at.y + (free - at.y) * ahead;
    for (const year of years.children) {
      const distance = Math.abs(Number(year.getAttribute("x")) - at.x);
      year.classList.toggle("covered", ahead > 0 && distance < 1.8 * unit);
    }
    const boxes = ends.map(({ ring }) => ring.getBoundingClientRect());
    const heights = boxes.map((box) => box.top + box.height / 2 - frame.top);
    let way: Point[];
    let paths: Point[][];
    if (isBelow) {
      const x = 2 * unit;
      way = trunkDown(at, lane, x, edge.y, bend);
      paths = heights.map((y) => [
        { x, y: edge.y },
        { x, y },
      ]);
    } else {
      way = trunk(at, lane, edge.x, bend);
      paths = branches(heights, {
        from: { x: edge.x, y: lane },
        to: (boxes[0]?.left ?? 0) - frame.left + 1,
        spacing: 0.62 * unit,
        bend,
      });
    }
    stem.setAttribute("d", pathThrough(way, corner));
    signal.setAttribute("d", pathThrough(way, corner));
    paths.forEach((points, index) => {
      const twig = twigs.children[index];
      twig.setAttribute("d", pathThrough(points, corner));
      twig.setAttribute("stroke-dashoffset", String(1 - ends[index].grown));
    });
    // rows that are scrolled away take their branches along
    listArea.setAttribute("x", String(edge.x));
    listArea.setAttribute(
      "y",
      String((isBelow ? space : area).top - frame.top),
    );
    listArea.setAttribute("width", String(space.width));
    listArea.setAttribute("height", String((isBelow ? space : area).height));
  }

  /** Draws again on every frame for `duration`, while the page moves the rings. */
  function follow(duration: number) {
    if (isStill()) return draw();
    const until = performance.now() + duration;
    if (following > 0) {
      following = Math.max(following, until);
      return;
    }
    following = until;
    requestAnimationFrame(function next(time) {
      draw();
      if (time < following) requestAnimationFrame(next);
      else following = 0;
    });
  }

  /** Moves the ring to an event; the line in between is not jumped over. */
  function moveTo(event: number, duration = MOVE_MS) {
    now = event;
    describe();
    stopMoving();
    const from = position;
    const to = stops[event].x;
    stopMoving = animate(duration, easeOut, (share) => {
      position = from + (to - from) * share;
      draw();
    });
  }

  function describe() {
    handle.setAttribute("aria-valuemax", String(track.dates.length));
    handle.setAttribute("aria-valuenow", String(now + 1));
    handle.setAttribute(
      "aria-valuetext",
      `${track.dates[now]}, ${track.labels[now]}`,
    );
  }

  function choose(event: number) {
    if (event === now || event < 0 || event >= stops.length) return;
    moveTo(event);
    onMove(event);
  }

  controlRing(
    {
      picture,
      stops: () => stops,
      now: () => now,
      holds: ({ clientY }) =>
        // while the line unfolds, a press is the second one of a double click on the patient
        origin === undefined &&
        (flat === 0 ||
          clientY > byId("graph").getBoundingClientRect().bottom + 0.4 * rem()),
      tipOf: (event) => ({
        about: fullDate(track.dates[event]),
        text: track.labels[event],
      }),
    },
    {
      choose,
      drag(x, event) {
        stopMoving();
        position = Math.min(stops[stops.length - 1].x, Math.max(stops[0].x, x));
        if (event !== now) {
          now = event;
          describe();
          onMove(now);
        }
        draw();
      },
      drop: () => moveTo(now, DROP_MS),
    },
  );

  new ResizeObserver(layout).observe(map);
  new ResizeObserver(() => draw()).observe(list);
  list.addEventListener("scroll", () => draw(), { passive: true });
  document.fonts.ready.then(layout);

  return {
    /** Shows a journey, unfolding from the line `start` of the start screen if it is there. */
    show(next: Track, event: number, start?: Point[]) {
      // a file of the visitor can have the ID of a listed patient and other events
      const from = start?.length === next.dates.length ? start : undefined;
      stopMoving();
      stopUnfolding();
      stopFlattening();
      flat = Math.round(flat);
      track = next;
      now = event;
      ends = [];
      marked = [];
      twigs.replaceChildren();
      this.choose(undefined);
      describe();
      origin = from;
      unfolded = from ? 0 : 1;
      picture.classList.toggle("unfolding", from !== undefined);
      layout();
      if (!from) return;
      ready = performance.now() + UNFOLD_MS;
      // on its own: a step to another event must not leave the line half unfolded
      stopUnfolding = animate(
        UNFOLD_MS,
        easeInOut,
        (share) => {
          unfolded = share;
          draw();
        },
        () => {
          origin = undefined;
          picture.classList.remove("unfolding");
          draw();
        },
      );
    },
    moveTo,
    /** Lays the line flat to make room for the graph, or raises it again. */
    flatten(down: boolean) {
      stopFlattening();
      picture.classList.toggle("flat", down);
      const from = flat;
      stopFlattening = animate(FLATTEN_MS, easeInOut, (share) => {
        flat = from + ((down ? 1 : 0) - from) * share;
        lay();
      });
    },
    choose(source: { end: number; events: number[] } | undefined) {
      chosen = source;
      picture.classList.toggle("chosen", source !== undefined);
      [...twigs.children].forEach((twig, index) => {
        twig.classList.toggle("on", index === source?.end);
      });
      dress();
      if (!source || source.events.length === 0) evidence.setAttribute("d", "");
      draw();
    },
    /** Marks the earlier events that the sources build on. */
    mark(events: readonly number[]) {
      marked = events;
      dress();
    },
    /** A light runs along the trunk while the matcher works. */
    wait(waiting: boolean) {
      picture.classList.toggle("waiting", waiting);
    },
    /** Leads a branch to each ring; rings that were there before keep theirs. */
    connect(rings: readonly HTMLElement[]) {
      const before = new Map(ends.map((end) => [end.ring, end.grown]));
      ends = rings.map((ring) => ({ ring, grown: before.get(ring) ?? 0 }));
      twigs.replaceChildren(
        ...ends.map(() =>
          shape("path", { pathLength: 1, "stroke-dasharray": "1 1" }),
        ),
      );
      const rest = Math.max(0, ready - performance.now());
      ends.forEach((end, index) => {
        if (end.grown === 1) return;
        const wait = isStill() ? 0 : rest + index * GROW_DELAY_MS;
        const share = wait / (GROW_MS + wait);
        const { grown } = end;
        animate(
          GROW_MS + wait,
          (time) => time,
          (time) => {
            const more = easeInOut(Math.max(0, (time - share) / (1 - share)));
            end.grown = grown + (1 - grown) * more;
          },
        );
      });
      follow(rest + GROW_MS + ends.length * GROW_DELAY_MS + 60);
    },
    follow,
    step: (by: number) => choose(now + by),
  };
}
