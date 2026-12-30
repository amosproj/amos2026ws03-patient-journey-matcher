import { expect, test } from "vitest";
import {
  cutAt,
  eventPositions,
  lineThrough,
  pathThrough,
  pointAt,
  ROWS,
  rowOf,
  yearMarks,
} from "./line.ts";

test.each([
  ["progression", "Turning points"],
  ["emergency_admission", "Turning points"],
  ["adverse_drug_reaction", "Turning points"],
  ["surgery", "Treatment"],
  ["hospital_admission", "Treatment"],
  ["medication_change", "Treatment"],
  ["nuclear_medicine", "Treatment"],
  ["tumor_board", "Decisions"],
  ["treatment_decision", "Decisions"],
  ["diagnostic_procedure", "Tests"],
  ["cardiac_catheterization", "Tests"],
  ["followup", "Visits"],
  ["hospital_discharge", "Visits"],
  ["something new", "Visits"],
])("an event of type %s stands on the row %s", (type, row) => {
  expect(ROWS[rowOf(type)]).toBe(row);
});

test("the last event stands at the right end and a longer gap takes more room", () => {
  const xs = eventPositions(
    ["2027-01-01", "2027-01-08", "2028-01-08", "2028-01-08"],
    100,
    900,
  );
  const [week, year, sameDay] = xs.slice(1).map((x, index) => x - xs[index]);
  expect([xs[0], xs[3]]).toEqual([100, expect.closeTo(900)]);
  expect(year).toBeGreaterThan(week);
  expect(sameDay).toBeGreaterThan(0);
});

test("events on one day share the room evenly, and a single one stands at the end", () => {
  const day = "2027-01-01";
  expect(eventPositions([day, day, day], 0, 100)).toEqual([0, 50, 100]);
  expect(eventPositions([day], 0, 100)).toEqual([100]);
});

test("a year starts between the events around it", () => {
  const dates = ["2026-07-02", "2027-07-02", "2029-01-01"];
  expect(yearMarks(dates, [0, 100, 200])).toEqual([
    { year: 2027, x: expect.closeTo(50, 0) },
    { year: 2028, x: expect.closeTo(133, 0) },
    { year: 2029, x: 200 },
  ]);
  expect(yearMarks(["2027-01-01"], [0])).toEqual([]);
});

test("the line keeps its height until shortly before the next event", () => {
  const line = lineThrough([
    { x: 0, y: 100 },
    { x: 200, y: 0 },
    { x: 300, y: 0 },
  ]);
  expect(line).toHaveLength(4);
  expect(line[1].y).toBe(100);
  expect(line[1].x).toBeGreaterThan(100);
  expect(pointAt(line, 100)).toEqual({ x: 100, y: 100 });
  expect(pointAt(line, 250)).toEqual({ x: 250, y: 0 });
});

test("outside of the line its ends count", () => {
  const line = [
    { x: 10, y: 1 },
    { x: 20, y: 2 },
  ];
  expect(pointAt(line, 0)).toEqual(line[0]);
  expect(pointAt(line, 99)).toEqual(line[1]);
});

test("both parts of a cut line hold the point of the cut", () => {
  const line = [
    { x: 0, y: 0 },
    { x: 10, y: 10 },
  ];
  const cut = { x: 4, y: 4 };
  expect(cutAt(line, 4)).toEqual([
    [line[0], cut],
    [cut, line[1]],
  ]);
});

test("a corner is rounded only as far as its sides are long", () => {
  const corner = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 4 },
  ];
  expect(pathThrough(corner, 8)).toBe("M0 0L8 0Q10 0 10 2L10 4");
  expect(pathThrough([], 8)).toBe("");
});
