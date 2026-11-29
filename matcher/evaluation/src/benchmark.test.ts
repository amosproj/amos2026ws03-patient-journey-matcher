import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { diseaseAreas, loadBenchmark } from "./benchmark.ts";
import { loadGrades } from "./judgments.ts";

type Event = {
  id: string;
  type: string;
  label: string;
  date: string;
  specialist?: string;
  parameters?: Record<string, unknown>;
};

const patientdata = new URL("../../../patientdata/", import.meta.url);
const benchmark = await loadBenchmark();
const journeys = [...new Set(benchmark.points.map(({ journey }) => journey))];
const timelines = new Map(
  journeys.map((journey) => [
    journey,
    JSON.parse(
      readFileSync(new URL(`${journey}/timeline.json`, patientdata), "utf8"),
    ) as { patient_id: string; events: Event[] },
  ]),
);

test("the point ids are unique and named after journey and focus event", () => {
  const ids = benchmark.points.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const { id, journey, focus_event_id } of benchmark.points) {
    expect(id).toBe(`${journey.toLowerCase()}-${focus_event_id}`);
  }
});

test("every Bench- folder in patientdata/ is a journey of the benchmark", () => {
  const folders = readdirSync(patientdata).filter((name) =>
    name.startsWith("Bench-"),
  );
  expect(folders.sort()).toEqual([...journeys].sort());
});

test.each(journeys)(
  "%s has dated events, one day each, in order",
  (journey) => {
    const { patient_id, events } = timelines.get(journey) ?? { events: [] };
    expect(patient_id).toBe(journey);
    expect(events.length).toBeGreaterThan(0);
    events.forEach((event, index) => {
      expect(event.id).toBe(`e${String(index + 1).padStart(2, "0")}`);
      expect(event.type).not.toBe("");
      expect(event.label).not.toBe("");
      expect(event.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (index > 0) expect(event.date > events[index - 1].date).toBe(true);
    });
  },
);

// The same rule as journeyState() of the MCP server: the latest event on or
// before as_of is the focus, the last listed one on a tie.
test.each(benchmark.points)(
  "$id: the server sees the intended focus and context",
  ({ journey, as_of, focus_event_id, context }) => {
    const events = timelines.get(journey)?.events ?? [];
    const past = events.filter(({ date }) => date <= as_of);
    const focus = past.reduce((latest, event) =>
      event.date >= latest.date ? event : latest,
    );
    expect(focus.id).toBe(focus_event_id);
    expect(focus.date).toBe(as_of);
    const earlier = new Set(past.filter((e) => e !== focus).map((e) => e.id));
    for (const { event_id } of context)
      expect(earlier.has(event_id)).toBe(true);
    for (const event of past) {
      expect(JSON.stringify(event)).not.toMatch(/verstorb|exitus|deceased/i);
    }
  },
);

test("the points of a journey share its split and disease area", () => {
  for (const journey of journeys) {
    const points = benchmark.points.filter((p) => p.journey === journey);
    expect(new Set(points.map(({ split }) => split)).size).toBe(1);
    expect(new Set(points.map(({ disease_area }) => disease_area)).size).toBe(
      1,
    );
  }
});

test("every disease area has two journeys, so its score means something", () => {
  for (const area of diseaseAreas) {
    const covered = journeys.filter((journey) =>
      benchmark.points.some(
        (p) => p.journey === journey && p.disease_area === area,
      ),
    );
    expect(covered.length, area).toBeGreaterThanOrEqual(2);
  }
});

// The rule of scripts/benchmark-jury.mjs: three votes within one grade give
// their median; the fourth judge decides the other pairs.
test.each(benchmark.points)(
  "$id: every grade follows from the votes, in the order of the ranking",
  ({ judgments }) => {
    judgments.forEach((judgment, index) => {
      const { grade, votes, adjudicated, rank } = judgment;
      const values = Object.values(votes).sort((a, b) => a - b);
      expect(values).toHaveLength(3);
      expect(rank).toBe(index + 1);
      if (index > 0)
        expect(grade).toBeLessThanOrEqual(judgments[index - 1].grade);
      if (adjudicated) {
        expect(judgment.adjudicator).toBeTruthy();
        expect(judgment.reason).toBeTruthy();
      } else {
        expect(values[2] - values[0]).toBeLessThanOrEqual(1);
        expect(grade).toBe(values[1]);
      }
    });
  },
);

test("the evaluation runner reads the benchmark without changes", async () => {
  const { points } = await loadGrades(
    new URL("../benchmark/v1/benchmark.json", import.meta.url),
  );
  expect(points.map(({ id }) => id)).toEqual(
    benchmark.points.map(({ id }) => id),
  );
  for (const { judgments } of points) {
    const ids = judgments.map(({ source_id }) => source_id);
    expect(new Set(ids).size).toBe(ids.length);
  }
});
