import { expect, test } from "vitest";
import { InputError, readInput } from "./input.ts";

const event = (id: string, date: string, label: string) => ({
  id,
  type: "followup",
  label,
  date,
});
const timeline = {
  patient_id: "Patient-1",
  pathway_id: "p05",
  events: [
    event("e2", "2028-12-25", "PSA-Anstieg – Biochemisches Rezidiv"),
    event("e1", "2027-01-22", "Radikale Prostatektomie"),
    event("e3", "2028-12-25", "Nachsorge"),
  ],
};
const graph = {
  nodes: [
    { uuid: "p", name: "Patient-1", labels: ["Entity", "Patient"] },
    { uuid: "d", name: "Prostatakarzinom", labels: ["Entity", "Diagnosis"] },
  ],
  edges: [
    {
      uuid: "e",
      source_node_uuid: "p",
      target_node_uuid: "d",
      valid_at: "2026-12-08T00:00:00",
    },
  ],
};

test("a timeline is read by date, in the order of the file on one day", () => {
  const { journey, graph } = readInput(timeline);
  expect(journey.events.map(({ id }) => id)).toEqual(["e1", "e2", "e3"]);
  expect(graph).toBeUndefined();
});

test("each event comes with the terms the matcher searches", () => {
  const { terms } = readInput(timeline);
  expect(terms[0].label).toEqual([
    { word: "radikale", term: "radical" },
    { word: "prostatektomie", term: "prostatectomy" },
  ]);
  // "Nachsorge" is searched too, but says nothing about the patient
  expect(terms[2]).toEqual({ label: [], details: [] });
});

test("a graph becomes a journey of days, and its nodes have terms too", () => {
  const { journey, nodeTerms } = readInput(graph);
  expect(journey.events.map(({ date }) => date)).toEqual(["2026-12-08"]);
  // also by the heading that the graph approach matches by
  expect(nodeTerms?.d.map(({ term }) => term)).toEqual([
    "prostate cancer",
    "prostatic neoplasms",
  ]);
});

test("the arguments of match_journey can be opened as well", () => {
  expect(readInput({ journey: timeline })).toEqual(readInput(timeline));
  expect(readInput({ graph })).toEqual(readInput(graph));
});

test("a file that is no input is refused with the place of the error", () => {
  const wrong = { ...timeline, events: [event("e1", "2027-13-40", "OP")] };
  expect(() => readInput(wrong)).toThrow(/^journey\.events\.0\.date: /);
  for (const file of [null, 7, [], {}, { nodes: [] }]) {
    expect(() => readInput(file)).toThrow(InputError);
  }
});
