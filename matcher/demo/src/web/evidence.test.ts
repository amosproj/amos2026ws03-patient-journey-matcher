import { expect, test } from "vitest";
import type { Source } from "./api.ts";
import {
  evidenceOf,
  markTerms,
  type Passage,
  tellingTerms,
} from "./evidence.ts";
import { TREATMENT, TURNING_POINT, VISIT } from "./line.ts";

const found = (...pairs: [string, string][]) =>
  pairs.map(([word, term]) => ({ word, term }));

const passages: Passage[] = [
  {
    event: 0,
    label: "Aufnahme zur RPE",
    row: TREATMENT,
    terms: { label: found(["rpe", "radical prostatectomy"]), details: [] },
  },
  {
    event: 1,
    label: "Radikale Prostatektomie",
    row: TREATMENT,
    terms: {
      label: found(
        ["radikale", "radical"],
        ["prostatektomie", "prostatectomy"],
      ),
      details: [],
    },
  },
  {
    event: 2,
    label: "Entlassung",
    row: VISIT,
    terms: {
      label: [],
      details: found(["prostatakarzinom", "prostate cancer"]),
    },
  },
  {
    event: 3,
    label: "Rezidiv",
    row: TURNING_POINT,
    terms: { label: found(["rezidiv", "recurrence"]), details: [] },
  },
];

const source = (id: string, ...matched_terms: string[]) =>
  ({ source_id: id, matched_terms }) as unknown as Source;

test("a term leads to the event that is about it", () => {
  const evidence = evidenceOf(
    [source("a", "radical prostatectomy", "radical", "prostatectomy")],
    passages,
    3,
  );
  expect(evidence).toEqual([
    {
      event: 1,
      label: "Radikale Prostatektomie",
      terms: ["radical prostatectomy"],
      found: ["radical prostatectomy", "radical", "prostatectomy"],
      sources: 1,
    },
  ]);
});

test("the event that most sources share comes first", () => {
  const evidence = evidenceOf(
    [
      source("a", "recurrence", "prostate cancer"),
      source("b", "prostate cancer"),
      source("c", "Prostate Cancer"),
    ],
    passages,
    3,
  );
  expect(evidence.map(({ event, sources }) => [event, sources])).toEqual([
    [2, 3],
    [3, 1],
  ]);
});

test("a MeSH heading with a comma leads to its event too", () => {
  const diabetes = {
    event: 0,
    label: "Diabetes mellitus Typ 2",
    row: TURNING_POINT,
    terms: {
      label: found(["diabetes mellitus typ 2", "diabetes mellitus type 2"]),
      details: [],
    },
  };
  const sources = [source("a", "Diabetes Mellitus, Type 2")];
  expect(evidenceOf(sources, [diabetes], 0)).toMatchObject([
    { event: 0, terms: ["diabetes mellitus type 2"] },
  ]);
});

test("events after the current one and unknown terms are no evidence", () => {
  const evidence = evidenceOf(
    [source("a", "recurrence", "migraine")],
    passages,
    2,
  );
  expect(evidence).toEqual([]);
});

test("an approach that names no terms gives no evidence", () => {
  const unnamed = { source_id: "a" } as unknown as Source;
  expect(evidenceOf([unnamed], passages, 3)).toEqual([]);
});

test("parts of longer terms, units and stages are not worth reading", () => {
  expect(
    tellingTerms(["heart failure", "failure", "mm", "iii", "lvef"]),
  ).toEqual(["heart failure", "lvef"]);
});

test("the words behind the terms are marked in the label", () => {
  const words = found(["nachsorge", "care"], ["salvage therapie", "salvage"]);
  const terms = new Set(["salvage"]);
  expect(markTerms("Nachsorge nach Salvage-Therapie", words, terms)).toEqual([
    { text: "Nachsorge nach ", marked: false },
    { text: "Salvage-Therapie", marked: true },
  ]);
});

test("only whole words are marked, in any order", () => {
  const words = found(["prostate", "prostate"], ["gleason", "gleason"]);
  const terms = new Set(["prostate", "gleason"]);
  expect(markTerms("Gleason, radical prostatectomy", words, terms)).toEqual([
    { text: "Gleason", marked: true },
    { text: ", radical prostatectomy", marked: false },
  ]);
});
