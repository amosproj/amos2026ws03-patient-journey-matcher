import { expect, test } from "vitest";
import { readInput } from "../input.ts";
import { openJourney, requestOf, switchView } from "./journey.ts";
import { TREATMENT, TURNING_POINT, VISIT } from "./line.ts";

const event = (id: string, type: string, date: string) => ({
  id,
  type,
  date,
  label: id,
});
const timeline = readInput({
  patient_id: "Patient-1",
  events: [
    event("operation", "surgery", "2027-01-22"),
    event("scan", "followup", "2028-12-25"),
    event("relapse", "progression", "2028-12-25"),
    event("later", "followup", "2029-06-01"),
  ],
});
const node = (uuid: string, name: string, type: string) => ({
  uuid,
  name,
  labels: ["Entity", type],
});
const edge = (uuid: string, target: string, day: string) => ({
  uuid,
  source_node_uuid: "p",
  target_node_uuid: target,
  valid_at: `${day}T00:00:00`,
});
const graph = readInput({
  nodes: [
    node("p", "Patient-1", "Patient"),
    node("d", "Prostatakarzinom", "Diagnosis"),
    node("m", "Olaparib", "Medication"),
  ],
  edges: [edge("1", "d", "2027-01-22"), edge("2", "m", "2028-12-01")],
});
const patient = { id: "Patient-1", title: "Patient-1", timeline, graph };

test("a journey opens on its latest event, or on the one asked for", () => {
  expect(openJourney(patient, "timeline")).toMatchObject({
    now: 3,
    track: { rows: [TREATMENT, VISIT, TURNING_POINT, VISIT] },
  });
  expect(openJourney(patient, "timeline", "scan")?.now).toBe(1);
  expect(openJourney(patient, "timeline", "unknown")?.now).toBe(3);
});

test("a file that names its own now opens there", () => {
  const { journey } = timeline;
  const dated = readInput({ ...journey, as_of: "2028-12-31" });
  const opened = openJourney({ ...patient, timeline: dated }, "timeline");
  expect(opened?.now).toBe(2);
});

test("the matcher gets the journey up to the current event", () => {
  const opened = openJourney(patient, "timeline", "scan");
  if (!opened) throw new Error("not opened");
  const { journey } = requestOf(opened);
  // not the relapse of the same day
  expect(journey?.events.map(({ id }) => id)).toEqual(["operation", "scan"]);
});

test("the matcher gets the whole graph and the current day", () => {
  const opened = openJourney(patient, "graph", "2027-01-22");
  if (!opened) throw new Error("not opened");
  const { graph } = requestOf(opened);
  expect(graph?.as_of).toBe("2027-01-22");
  expect(graph?.nodes).toHaveLength(3);
});

test("the other view opens on the same day, or the last one before it", () => {
  const opened = openJourney(patient, "timeline", "relapse");
  if (!opened) throw new Error("not opened");
  expect(switchView(opened, "graph")).toMatchObject({
    view: "graph",
    now: 1,
    track: { labels: ["Prostatakarzinom", "Olaparib"] },
  });
});

test("a graph alone has a timeline of its days", () => {
  const opened = openJourney({ id: "a", title: "a", graph }, "timeline");
  expect(opened?.track.rows).toEqual([TURNING_POINT, TREATMENT]);
  expect(opened?.passages.map(({ event }) => event)).toEqual([0, 1]);
  const none = { id: "a", title: "a", timeline };
  expect(openJourney(none, "graph")).toBeUndefined();
});
