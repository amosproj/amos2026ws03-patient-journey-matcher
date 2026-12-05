import { expect, test } from "vitest";
import {
  eventTermPairs,
  measureProximity,
  type TermPair,
} from "./proximity.ts";

const psaSurgery: TermPair[] = [["psa", "radical prostatectomy"]];

test("derives pairs from translated focus terms and keeps translated phrases intact", () => {
  expect(eventTermPairs({ label: "PSA-Anstieg nach RPE" })).toEqual(psaSurgery);
});

test("uses text parameters and true flags, without participants, numbers or false flags", () => {
  expect(
    eventTermPairs({
      label: "PSA",
      parameters: {
        procedure: "RPE",
        brca2: true,
        liver_mets: false,
        psa_value: 6.4,
        participants: ["Radiologie"],
      },
    }),
  ).toEqual([
    ["psa", "radical prostatectomy"],
    ["psa", "brca2"],
    ["radical prostatectomy", "brca2"],
  ]);
});

test("excludes negated journey findings and does not repeat terms or reversed pairs", () => {
  expect(
    eventTermPairs({
      label: "PSA nach RPE, keine Fernmetastasen",
      parameters: { test: "PSA", procedure: "RPE" },
    }),
  ).toEqual(psaSurgery);
});

test("has no pairs when fewer than two medical terms remain", () => {
  expect(eventTermPairs({ label: "Verlaufskontrolle" })).toEqual([]);
  expect(eventTermPairs({ label: "PSA-Anstieg" })).toEqual([]);
});

test("counts intervening words and reports the original matching passage", () => {
  expect(
    measureProximity(psaSurgery, {
      title: "Study: PSA rises after radical prostatectomy.",
    }),
  ).toEqual({
    score: 0.8,
    pairs: [
      {
        terms: psaSurgery[0],
        distance: 2,
        field: "title",
        excerpt: "PSA rises after radical prostatectomy",
        score: 0.8,
      },
    ],
  });
});

test("gives close terms a higher score than scattered mentions", () => {
  const near = measureProximity(psaSurgery, {
    summary: "PSA after radical prostatectomy",
  });
  const far = measureProximity(psaSurgery, {
    summary:
      "PSA screening is discussed in the first part before we consider radical prostatectomy",
  });
  expect(near.score).toBeGreaterThan(far.score);
  expect(far.score).toBe(0);
});

test("matches either term order and gives adjacent terms the maximum score", () => {
  expect(
    measureProximity(psaSurgery, { summary: "Radical prostatectomy: PSA" })
      .score,
  ).toBe(1);
});

test("uses the closest occurrence rather than the first mention or the number of mentions", () => {
  const result = measureProximity(psaSurgery, {
    summary:
      "PSA screening in other settings. PSA after radical prostatectomy. Another cohort reports PSA after radical prostatectomy.",
  });
  expect(result.score).toBe(0.9);
  expect(result.pairs[0].excerpt).toBe("PSA after radical prostatectomy");
});

test("does not form a match across title and description", () => {
  const result = measureProximity(psaSurgery, {
    title: "PSA screening",
    summary: "Outcomes after radical prostatectomy",
  });
  expect(result.score).toBe(0);
  expect(result.pairs[0].distance).toBeNull();
});

test("uses the best field once per pair", () => {
  const result = measureProximity(psaSurgery, {
    title: "PSA after radical prostatectomy",
    summary: "PSA radical prostatectomy",
  });
  expect(result.score).toBe(1);
  expect(result.pairs[0].field).toBe("summary");
});

test("counts stop words and numbers in the gap", () => {
  const result = measureProximity(psaSurgery, {
    summary: "PSA at 3 months after radical prostatectomy",
  });
  expect(result.pairs[0].distance).toBe(4);
  expect(result.score).toBe(0.6);
});

test("requires whole words and the complete contiguous phrase", () => {
  expect(
    measureProximity(psaSurgery, { title: "PSAP radical prostatectomy" }).score,
  ).toBe(0);
  expect(
    measureProximity(psaSurgery, { title: "PSA radical salvage prostatectomy" })
      .score,
  ).toBe(0);
});

test("does not count overlapping terms as two separate mentions", () => {
  const pairs: TermPair[] = [["bone metastases", "metastases"]];
  expect(measureProximity(pairs, { title: "bone metastases" }).score).toBe(0);
  const separate = measureProximity(pairs, {
    title: "metastases and bone metastases",
  });
  expect(separate.pairs[0].distance).toBe(1);
});

test("averages all selected pairs, including pairs with a missing term", () => {
  const result = measureProximity([...psaSurgery, ["psa", "olaparib"]], {
    title: "PSA radical prostatectomy",
  });
  expect(result.score).toBe(0.5);
  expect(measureProximity([], {}).score).toBe(0);
  expect(measureProximity(psaSurgery, { title: null }).score).toBe(0);
});

test("gives no bonus at or beyond the window boundary", () => {
  const resource = { title: "PSA after radical prostatectomy" };
  expect(measureProximity(psaSurgery, resource, 1).score).toBe(0);
  expect(measureProximity(psaSurgery, resource, 2).score).toBe(0.5);
});

test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
  "rejects an invalid word window: %s",
  (window) => {
    expect(() => measureProximity(psaSurgery, {}, window)).toThrow(RangeError);
  },
);

test("documents that resource negations are not understood by word proximity", () => {
  expect(
    measureProximity(psaSurgery, {
      title: "No PSA rise after radical prostatectomy",
    }).score,
  ).toBe(0.8);
});

test("does not equate different word forms in the initial text scanner", () => {
  expect(
    measureProximity([["bone metastasis", "pain"]], {
      title: "pain from bone metastases",
    }).score,
  ).toBe(0);
});
