import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { readInput } from "../input.ts";
import {
  nameOfDay,
  placeNodes,
  readNodes,
  rowsOfDays,
  shortName,
} from "./graph.ts";
import { TREATMENT, TURNING_POINT, VISIT } from "./line.ts";

const node = (uuid: string, name: string, type: string) => ({
  uuid,
  name,
  labels: ["Entity", type],
});
const edge = (uuid: string, source: string, target: string, day: string) => ({
  uuid,
  source_node_uuid: source,
  target_node_uuid: target,
  valid_at: `${day}T00:00:00`,
  fact: `Fact ${uuid}.`,
});
const graph = {
  nodes: [
    node("p", "Patient-1", "Patient"),
    node("m", "Olaparib", "Medication"),
    node("d", "C61 Prostatakarzinom (Fortgeschritten)", "Diagnosis"),
    node("dr", "Dr. med. Arzt-1", "Provider"),
    node("w", "Weight", "SomethingNew"),
  ],
  edges: [
    edge("1", "p", "d", "2027-01-01"),
    edge("2", "p", "m", "2027-03-01"),
    edge("3", "m", "d", "2027-03-01"),
    edge("4", "p", "dr", "2027-04-01"),
    edge("5", "p", "w", "2028-01-01"),
  ],
};
const days = ["2027-01-01", "2027-03-01", "2028-01-01"];
const nodes = readNodes(graph);
const space = {
  center: { x: 400, y: 150 },
  oneSided: false,
  width: 400,
  height: 140,
  names: 200,
  unit: 16,
};

test("diagnoses come first, and who treated the patient is left out", () => {
  expect(nodes.map(({ id, kind, side }) => [id, kind, side])).toEqual([
    ["d", "Diagnosis", "found"],
    ["m", "Medicine", "done"],
    ["w", "SomethingNew", "done"],
  ]);
  expect(nodes[0].facts).toEqual([
    { day: "2027-01-01", text: "Fact 1." },
    { day: "2027-03-01", text: "Fact 3." },
  ]);
});

test("a day stands out by what is new on it", () => {
  expect(rowsOfDays(nodes, days)).toEqual([TURNING_POINT, TREATMENT, VISIT]);
  expect(nameOfDay(nodes, "2027-01-01")).toBe("C61 Prostatakarzinom");
  expect(nameOfDay(nodes, "2027-03-01")).toBe("Olaparib");
});

test("only what is known on the day is shown, and older facts stand farther away", () => {
  const distances = (day: string) =>
    Object.fromEntries(
      placeNodes(nodes, day, days[0], space).spots.map(({ node, way }) => [
        node.id,
        Math.abs(way[way.length - 1].x - space.center.x),
      ]),
    );
  expect(Object.keys(distances("2027-01-01"))).toEqual(["d"]);
  const later = distances("2028-01-01");
  expect(Object.keys(later).sort()).toEqual(["d", "m", "w"]);
  expect(later.m).toBeGreaterThan(later.w);
  expect(later.m).toBeGreaterThan(distances("2027-03-01").m);
});

test("findings stand on the left, treatments on the right", () => {
  const { spots } = placeNodes(nodes, days[2], days[0], space);
  for (const { side, way } of spots) {
    const isLeft = way[way.length - 1].x < space.center.x;
    expect(isLeft).toBe(side === "found");
  }
  const narrow = { ...space, oneSided: true };
  const all = placeNodes(nodes, days[2], days[0], narrow).spots;
  expect(all.map(({ side }) => side)).toEqual(["done", "done", "done"]);
});

test("the oldest facts make room when there are too many", () => {
  const low = { ...space, height: 24 };
  const { spots, left } = placeNodes(nodes, days[2], days[0], low);
  expect(spots.map(({ node }) => node.id)).toEqual(["d", "m", "w"]);
  expect(left).toEqual({ found: 0, done: 0 });
  const lower = placeNodes(nodes, days[2], days[0], { ...space, height: 12 });
  expect(lower.spots.map(({ node }) => node.id)).toEqual(["d", "w"]);
  expect(lower.left).toEqual({ found: 0, done: 1 });
});

test("a long name loses its brackets, its addition and then its end", () => {
  expect(shortName("C61 (Fortgeschritten)")).toBe("C61");
  expect(shortName("Biochemisches Rezidiv – Salvage-Therapie")).toBe(
    "Biochemisches Rezidiv",
  );
  expect(shortName("salvage-bestrahlung of the prostataloge")).toHaveLength(31);
});

test("a generated graph has a fact for each of its days", () => {
  const file = new URL(
    "../../../../patientdata/Patient-5/graph.json",
    import.meta.url,
  );
  const input = readInput(JSON.parse(readFileSync(file, "utf8")));
  const dates = input.journey.events.map(({ date }) => date);
  const generated = readNodes(input.graph ?? graph);
  expect(dates.filter((day) => nameOfDay(generated, day) === "")).toEqual([]);
  expect(rowsOfDays(generated, dates)).toContain(TREATMENT);
});
