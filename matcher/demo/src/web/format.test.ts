import { expect, test } from "vitest";
import type { Source } from "./api.ts";
import {
  abstractParts,
  detailsOf,
  duration,
  fullDate,
  people,
  sourceLine,
  span,
  verdict,
} from "./format.ts";

const plain = (text: string) => text.replaceAll("\xa0", " ");

test("a date keeps to one line", () => {
  expect(fullDate("2028-12-25")).toBe("25\xa0December\xa02028");
});

test("a journey says how long it is", () => {
  const dates = ["2026-11-06", "2027-01-22", "2030-12-16"];
  expect(plain(span(dates, "event"))).toBe(
    "3 events from November 2026 to December 2030",
  );
  expect(plain(span(["2026-09-14"], "event"))).toBe(
    "1 event in September 2026",
  );
});

test("a source says what it is, where it is from and when it came out", () => {
  const paper = {
    content_type: "journal_article",
    source: "pubmed",
    published_date: "2008-06-18",
    authors: ["Bruce J Trock"],
  } as Source;
  expect(plain(sourceLine(paper))).toBe("Journal article, PubMed, June 2008");
  const episode = {
    content_type: "podcast_episode",
    source: "podcast",
    published_date: "2013",
    authors: ["JAMA Network"],
  } as Source;
  expect(sourceLine(episode)).toBe("Podcast episode, JAMA Network, 2013");
});

test("only the first of many authors are named", () => {
  expect(people(["A"])).toBe("A");
  expect(people(["A", "B", "C", "D"])).toBe("A, B, C and D");
  expect(people(["A", "B", "C", "D", "E"])).toBe("A, B, C and 2 more");
});

test("the sections of an abstract get headings", () => {
  const text =
    "OBJECTIVE: To compare PSA tests. MAIN RESULTS: 10 of 12 did well.";
  expect(abstractParts(text)).toEqual({
    generated: false,
    parts: [
      { heading: "Objective", text: "To compare PSA tests." },
      { heading: "Main results", text: "10 of 12 did well." },
    ],
  });
});

test("a summary written by a model is told from an abstract", () => {
  expect(abstractParts("Abstract AI summarized: One.\nTwo.")).toEqual({
    generated: true,
    parts: [{ text: "One." }, { text: "Two." }],
  });
  expect(abstractParts("")).toEqual({ generated: false, parts: [] });
});

test("the details of an event get readable names and units", () => {
  expect(
    detailsOf({
      psa_display: "13,4 ng/ml",
      psa_value: 13.4,
      nt_probnp_pg_ml: 3850,
      psa_ng_ml: "< 0,03",
      lvef_percent: 27,
      cd34_yield_10e6_per_kg: 7.4,
      dose: "5 mg 1-0-0",
      decision: "radical_prostatectomy",
      concurrent_adt: true,
      medication: ["Bisoprolol 5 mg", "Apixaban"],
      nested: { left: "out" },
      note: null,
    }),
  ).toEqual([
    { name: "PSA", value: "13,4 ng/ml" },
    { name: "NT proBNP", value: "3850 pg/ml" },
    { name: "PSA", value: "< 0,03 ng/ml" },
    { name: "LVEF", value: "27 %" },
    { name: "Cd34 yield 10e6 per kg", value: "7.4" },
    { name: "Dose", value: "5 mg 1-0-0" },
    { name: "Decision", value: "radical prostatectomy" },
    { name: "Concurrent ADT", value: "yes" },
    { name: "Medication", value: "Bisoprolol 5 mg, Apixaban" },
  ]);
  expect(detailsOf({ _percent: 5 })).toEqual([{ name: "", value: "5 %" }]);
});

test("a response time keeps two figures", () => {
  expect([4.064, 1.2059, 0.3214, 0.1484].map(duration)).toEqual([
    "4.1 s",
    "1.2 s",
    "0.32 s",
    "0.15 s",
  ]);
});

test("the comparison names the best approach and whether it is more than chance", () => {
  const benchmark = {
    journeys: 19,
    points: 37,
    judges: 3,
    rankedOn: 10_000,
    timedOn: 790_029,
    approaches: [
      { algorithm: "ai_summary_rerank" as const, quality: 0.69, seconds: 4 },
      { algorithm: "keyword" as const, quality: 0.38, seconds: 0.1 },
    ],
    isClearlyBest: true,
  };
  expect(verdict(benchmark)).toBe(
    "Best: AI summary, reranked. It is ahead of every other approach beyond chance, for each judge.",
  );
  expect(verdict({ ...benchmark, isClearlyBest: false })).toBe(
    "Best: AI summary, reranked. Its lead over some approaches may be chance.",
  );
  expect(verdict({ ...benchmark, approaches: [] })).toBe(
    "There is no comparison yet.",
  );
});
