import type { PatientSummary } from "../patients.ts";
import { counted } from "./format.ts";
import {
  eventPositions,
  lineThrough,
  type Point,
  pathThrough,
  ROWS,
  rowOf,
} from "./line.ts";
import { byId, h, rem, shape } from "./page.ts";

interface Strand {
  patient: PatientSummary;
  picture: SVGSVGElement;
}

/** The start screen: every synthetic patient as the line of their journey. */
export function createStart({ onOpen }: { onOpen: (id: string) => void }) {
  const box = byId("patients");
  const areaChoice = byId("areas");
  let strands: Strand[] = [];

  function chooseArea(area: string) {
    for (const section of box.children) {
      const name = section.querySelector("h2")?.textContent;
      (section as HTMLElement).hidden = area !== "" && area !== name;
    }
    box.classList.toggle("one-area", area !== "");
    box.scrollTop = 0;
    draw();
  }

  function stopsOf({ patient, picture }: Strand): Point[] {
    const unit = rem();
    const { width, height } = picture.getBoundingClientRect();
    const margin = 0.5 * unit;
    const xs = eventPositions(
      patient.events.map(({ date }) => date),
      margin,
      width - margin,
      0.9 * unit,
    );
    return patient.events.map(({ type }, index) => ({
      x: xs[index],
      y: margin + ((height - 2 * margin) * rowOf(type)) / (ROWS.length - 1),
    }));
  }

  function draw() {
    const unit = rem();
    for (const strand of strands) {
      if (strand.picture.clientWidth === 0) continue;
      const stops = stopsOf(strand);
      const { x, y } = stops[stops.length - 1];
      strand.picture.replaceChildren(
        shape("path", { d: pathThrough(lineThrough(stops), 0.12 * unit) }),
        shape("circle", { cx: x, cy: y, r: 0.36 * unit }),
      );
    }
  }

  new ResizeObserver(draw).observe(box);

  return {
    show(patients: readonly PatientSummary[]) {
      const areas = [...new Set(patients.map(({ area }) => area))];
      strands = [];
      for (const area of ["", ...areas]) {
        const input = {
          type: "radio",
          name: "area",
          checked: area === "",
          onchange: () => chooseArea(area),
        };
        areaChoice.append(
          h("label", {}, h("input", input), h("span", {}, area || "All")),
        );
      }
      box.replaceChildren(
        ...areas.map((area) =>
          h(
            "section",
            {},
            h("h2", {}, area),
            h(
              "ul",
              {},
              ...patients
                .filter((patient) => patient.area === area)
                .map((patient) => {
                  const picture = shape("svg", { "aria-hidden": "true" });
                  strands.push({ patient, picture });
                  return h(
                    "li",
                    {},
                    h(
                      "a",
                      {
                        href: `?patient=${encodeURIComponent(patient.id)}`,
                        onclick: (event: MouseEvent) => {
                          if (event.ctrlKey || event.metaKey || event.shiftKey)
                            return;
                          event.preventDefault();
                          onOpen(patient.id);
                        },
                      },
                      h(
                        "span",
                        {},
                        h("b", {}, patient.title),
                        h(
                          "small",
                          {},
                          `${patient.id}, ${counted(patient.events.length, "event")}`,
                        ),
                      ),
                      picture,
                    ),
                  );
                }),
            ),
          ),
        ),
      );
      draw();
    },
    /** Puts the focus back on a patient after a visit to their journey. */
    focus(id: string) {
      const index = strands.findIndex(({ patient }) => patient.id === id);
      box.querySelectorAll("a")[index]?.focus();
    },
    /** The stops of a patient's line in the coordinates of `frame`, for it to unfold from there. */
    stopsIn(frame: Element, id: string): Point[] | undefined {
      const strand = strands.find(({ patient }) => patient.id === id);
      if (!strand) return undefined;
      const at = strand.picture.getBoundingClientRect();
      const outer = frame.getBoundingClientRect();
      if (at.width === 0) return undefined;
      return stopsOf(strand).map(({ x, y }) => ({
        x: x + at.left - outer.left,
        y: y + at.top - outer.top,
      }));
    },
  };
}
