import { expect, test } from "vitest";
import { placeLabels, wrap } from "./labels.ts";
import { lineThrough, TREATMENT, TURNING_POINT, VISIT } from "./line.ts";

test("a label takes two lines, without brackets and shortened if it is longer", () => {
  expect(wrap("Radikale Prostatektomie")).toEqual([
    "Radikale",
    "Prostatektomie",
  ]);
  expect(wrap("Begleitende ADT (Leuprorelin 6 Monate)")).toEqual([
    "Begleitende ADT",
  ]);
  expect(
    wrap("Progrediente Herzinsuffizienz trotz optimaler Therapie"),
  ).toEqual(["Progrediente", "Herzinsuffizienz …"]);
});

test("only turning points and treatments are named, and no label covers another", () => {
  const stops = [
    { x: 100, y: 400 },
    { x: 200, y: 200 },
    { x: 215, y: 200 },
    { x: 500, y: 100 },
  ];
  const labels = placeLabels(
    [
      { label: "Kontrolle", row: VISIT, at: stops[0] },
      { label: "Aufnahme zur Operation", row: TREATMENT, at: stops[1] },
      { label: "Operation", row: TREATMENT, at: stops[2] },
      { label: "Rezidiv", row: TURNING_POINT, at: stops[3] },
    ],
    lineThrough(stops),
    { left: 0, right: 600, unit: 16 },
  );
  expect(labels.map(({ index }) => index)).toEqual([3, 2]);
});

test("a label at the edge moves inwards", () => {
  const at = { x: 598, y: 100 };
  const [label] = placeLabels(
    [{ label: "Biochemisches Rezidiv", row: TURNING_POINT, at }],
    [{ x: 0, y: 100 }, at],
    { left: 0, right: 600, unit: 16 },
  );
  expect(label.x).toBeLessThan(530);
});
