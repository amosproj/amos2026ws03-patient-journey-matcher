import { expect, test } from "vitest";
import type { Benchmark } from "./benchmark.ts";
import { compare } from "./compare.ts";

type Point = Benchmark["points"][number];

// Grades as [jury, lenient judge, strict judge].
const point = (
  id: string,
  journey: string,
  grades: Record<string, [number, number, number]>,
  rest: Partial<Point> = {},
): Point => ({
  id,
  journey,
  as_of: "2028-01-01",
  focus_event_id: "e01",
  focus: "Diagnosis",
  context: [],
  intent: "Sources on the diagnosis",
  split: "dev",
  disease_area: "cardiology",
  secondary_areas: [],
  edge_cases: [],
  judgments: Object.entries(grades).map(
    ([source_id, [grade, lenient, strict]], index) => ({
      source_id,
      grade,
      votes: { lenient, strict },
      rank: index + 1,
    }),
  ),
  ...rest,
});

const benchmark = {
  points: [
    point("one", "Bench-A", {
      "pubmed:1": [3, 3, 0],
      "pubmed:2": [0, 1, 0],
      "zenodo:3": [2, 3, 0],
    }),
    point(
      "two",
      "Bench-A",
      { "pubmed:4": [3, 3, 0], "pubmed:5": [0, 0, 0] },
      { edge_cases: ["comorbidity", "negation_trap"] },
    ),
    point(
      "three",
      "Bench-B",
      { "pubmed:6": [2, 2, 0], "pubmed:7": [1, 1, 0] },
      { split: "holdout", disease_area: "neurology" },
    ),
  ],
};
const runs = new Map([
  [
    "good",
    new Map([
      ["one", ["pubmed:1", "zenodo:3"]],
      ["two", ["pubmed:4"]],
      ["three", ["pubmed:6", "pubmed:7"]],
    ]),
  ],
  [
    "bad",
    new Map([
      ["one", ["pubmed:2", "pubmed:1"]],
      ["two", ["pubmed:5"]],
      ["three", [] as string[]],
    ]),
  ],
]);
const result = compare(benchmark, runs);
const [good, bad] = result.variants;
const [pair] = result.pairs;

test("each variant gets its mean scores over all points and per group", () => {
  expect(result).toMatchObject({ points: 3, journeys: 2 });
  expect(good.all.ndcg_10_fixed).toBeGreaterThan(bad.all.ndcg_10_fixed);
  expect(good.all).toMatchObject({ points: 3, judged_10: 1, off_target_10: 0 });
  expect(good.split.dev.points).toBe(2);
  expect(good.split.holdout.points).toBe(1);
  expect(Object.keys(good.disease_area)).toEqual(["cardiology", "neurology"]);
  // A point counts for each of its edge cases.
  expect(good.edge_case).toMatchObject({
    comorbidity: { points: 1 },
    negation_trap: { points: 1 },
  });
  expect(good.by_point.one.ndcg_10).toBe(1);
});

test("the results are counted by grade, data source and what a variant found alone", () => {
  expect(good.grades).toEqual({ 3: 2, 2: 2, 1: 1, 0: 0, none: 0 });
  expect(bad).toMatchObject({ empty: 1, without_fit: 2 });
  expect(good.sources).toEqual({
    pubmed: { results: 4, mean_grade: 2.25 },
    zenodo: { results: 1, mean_grade: 2 },
  });
  // pubmed:1 is also in the other first 10 of its point.
  expect(good.alone).toEqual({ fitting: 3, grade_3: 1 });
  expect(bad.alone).toEqual({ fitting: 0, grade_3: 0 });
});

test("a difference is tested over the journeys, not the points", () => {
  expect(pair).toMatchObject({ a: "good", b: "bad" });
  expect(pair.ndcg_10_fixed.difference).toBeCloseTo(
    good.all.ndcg_10_fixed - bad.all.ndcg_10_fixed,
  );
  // Two journeys, both ahead: 2 of the 4 sign patterns are as far from 0.
  expect(pair.ndcg_10_fixed).toMatchObject({
    journeys_higher: 2,
    journeys_lower: 0,
    p: 0.5,
    q: 0.5,
  });
  expect(pair.ndcg_10_fixed.split.holdout).toBeCloseTo(
    good.split.holdout.ndcg_10_fixed,
  );
  expect(pair.off_target_10.difference).toBeLessThan(0);
});

test("the scores are also computed with the votes of each judge alone", () => {
  expect(result.judges).toEqual(["lenient", "strict"]);
  expect(good.judge.lenient.ndcg_10_fixed).toBeGreaterThan(
    good.all.ndcg_10_fixed,
  );
  expect(good.judge.strict.ndcg_10_fixed).toBe(0);
  expect(pair.judge.strict).toMatchObject({ difference: 0, p: 1 });
  expect(pair.judge.lenient.difference).toBeGreaterThan(0);
});

test("the overlap of two first 10 is the mean share of sources they have in common", () => {
  // One of three, none of two, and nothing against two.
  expect(pair.overlap).toBeCloseTo(1 / 3 / 3);
  const same = compare(
    benchmark,
    new Map([...runs, ["copy", runs.get("good") as never]]),
  );
  expect(
    same.pairs.find(({ a, b }) => a === "good" && b === "copy"),
  ).toMatchObject({
    overlap: 1,
    ndcg_10_fixed: { difference: 0, p: 1 },
  });
});

test("a variant without a result for a point is not compared", () => {
  const partial = new Map([["half", new Map([["one", ["pubmed:1"]]])]]);
  expect(() => compare(benchmark, partial)).toThrow(
    "half has no result for two, three",
  );
});
