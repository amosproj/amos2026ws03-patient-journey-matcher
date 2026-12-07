import { expect, test } from "vitest";
import {
  eventTermPairs,
  measureProximity,
  type TermPair,
} from "./proximity.ts";

const psaSurgery: TermPair[] = [["psa", "radical prostatectomy"]];

test("uses a stable PSA trend once across follow-up measurement fields", () => {
  const pairs = eventTermPairs({
    label: "Nachsorge",
    parameters: {
      psa_value: 0,
      psa_display: "<0,1 ng/ml",
      psa_trend: "stable",
    },
  });
  expect(pairs).toEqual([
    ["follow up", "psa"],
    ["psa", "stable"],
  ]);
  expect(
    measureProximity(pairs, { title: "Stable PSA at follow-up" }).score,
  ).toBeCloseTo(0.95);
});

test("recognizes recorded measurements but skips empty values and targets", () => {
  expect(
    eventTermPairs({
      label: "Kontrolle",
      parameters: {
        gleason_primary: 3,
        gleason_secondary: 4,
        psa_value: null,
        psa_display: " ",
        hba1c_target: 7,
      },
    }),
  ).toEqual([["monitoring", "gleason"]]);
  expect(
    eventTermPairs({ label: "Therapie", parameters: { hba1c_percent: 6 } }),
  ).toEqual([["therapy", "hba1c"]]);
});

test("does not pair modifiers with one another", () => {
  expect(
    eventTermPairs({
      label: "Nachsorge Therapie Kontrolle",
      parameters: { trend: "declining" },
    }),
  ).toEqual([]);
});

test("derives pairs from translated focus terms and keeps translated phrases intact", () => {
  expect(eventTermPairs({ label: "PSA-Anstieg nach RPE" })).toEqual([
    ["psa", "rise"],
    ...psaSurgery,
    ["rise", "radical prostatectomy"],
  ]);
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

test("leaves single letters out, such as the words of V. a. and i.v.", () => {
  expect(
    eventTermPairs({ label: "V. a. Prostatakarzinom, Docetaxel i.v." }),
  ).toEqual([["prostate cancer", "docetaxel"]]);
});

test("has no pairs when fewer than two medical terms remain", () => {
  expect(eventTermPairs({ label: "Verlaufskontrolle" })).toEqual([]);
  expect(eventTermPairs({ label: "PSA" })).toEqual([]);
});

test("counts intervening words and reports the original matching passage", () => {
  expect(
    measureProximity(psaSurgery, {
      title: "Study: PSA rises after radical prostatectomy.",
    }),
  ).toMatchObject({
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

test("pairs trends with medical terms only", () => {
  expect(
    eventTermPairs({ label: "PSA-Anstieg", parameters: { trend: "rising" } }),
  ).toEqual([["psa", "rising"]]);
  expect(
    eventTermPairs({ label: "Wechsel", parameters: { drug: "Olaparib" } }),
  ).toEqual([["switch", "olaparib"]]);
});

test.each([
  "No PSA rise after radical prostatectomy",
  "Without PSA after radical prostatectomy",
  "Absence of PSA after radical prostatectomy",
  "PSA was not associated with radical prostatectomy",
])("ignores negated mentions in %s", (title) => {
  expect(measureProximity(psaSurgery, { title }).score).toBe(0);
});

test("negation ends at a contrast or sentence boundary", () => {
  for (const title of [
    "No pain, but PSA after radical prostatectomy",
    "No PSA. PSA after radical prostatectomy",
    "Not only PSA after radical prostatectomy",
  ])
    expect(measureProximity(psaSurgery, { title }).score).toBe(0.9);
});

test("discounts adjacent sentences and keeps phrases within one sentence", () => {
  const score = (title: string) =>
    measureProximity(psaSurgery, { title }).score;
  expect(score("PSA. Radical prostatectomy")).toBe(0.5);
  expect(score("PSA. Another trial. Radical prostatectomy")).toBe(0);
  expect(score("PSA radical. Prostatectomy")).toBe(0);
  expect(score("PSA. Radical prostatectomy after PSA")).toBe(0.9);
});

test("matches stems in phrases and preserves word positions and original spelling", () => {
  const result = measureProximity([["lymph node", "recurrence"]], {
    title: "Recurrences in lymph nodes",
  });
  expect(result.pairs[0]).toMatchObject({
    distance: 1,
    excerpt: "Recurrences in lymph nodes",
    score: 0.9,
  });
});

test("stems query words too and still excludes negated mentions", () => {
  const score = (title: string) =>
    measureProximity([["treatments", "tumors"]], { title }).score;
  expect(score("Treatment of a tumor")).toBe(0.8);
  expect(score("No treatment of a tumor")).toBe(0);
});

test("stemming does not expand synonyms", () => {
  expect(
    measureProximity([["radiotherapy", "pain"]], {
      title: "pain after radiation therapy",
    }).score,
  ).toBe(0);
});

test("balances the best three scores with coverage including absent pairs", () => {
  const result = measureProximity(
    [
      ["a", "b"],
      ["b", "c"],
      ["c", "d"],
      ["a", "z"],
    ],
    { title: "a b c d" },
  );
  expect(result.allMean).toBe(0.75);
  expect(result.topMean).toBe(1);
  expect(result.score).toBeCloseTo(0.925);
});
test("explains a rejected pair and prefers a positive mention elsewhere", () => {
  const title = "No PSA after radical prostatectomy";
  expect(measureProximity(psaSurgery, { title }).pairs[0]).toMatchObject({
    negated: true,
    score: 0,
    cue: "No ",
    highlights: [3, 10],
  });
  expect(
    measureProximity(psaSurgery, {
      title,
      summary: "PSA after radical prostatectomy",
    }).pairs[0],
  ).toMatchObject({ negated: false, field: "summary", score: 0.9 });
});
