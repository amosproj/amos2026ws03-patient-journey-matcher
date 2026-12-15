import { expect, test } from "vitest";
import synonyms from "../data/medical-synonyms.json" with { type: "json" };
import { keywordQueryTerms } from "./evidence.ts";
import { eventTerms } from "./terms.ts";

test("each medical name resolves to one concept with at most two alternatives", () => {
  const seen = new Set<string>();
  for (const [term, aliases] of Object.entries(synonyms)) {
    expect(aliases.length).toBeLessThanOrEqual(2);
    for (const label of [term, ...aliases]) {
      expect(seen.has(label), label).toBe(false);
      seen.add(label);
      expect(eventTerms({ label }), label).toEqual([term]);
      expect(eventTerms({ label: `keine ${label}` }), label).toEqual([]);
    }
  }
});

test("adds alternatives once for focus only, even when both names occur", () => {
  const focus = eventTerms({ label: "ADT (androgen deprivation therapy)" });
  expect(
    keywordQueryTerms({
      focus,
      focusWeight: 2,
      generic: ["therapy"],
      context: ["radiotherapy"],
    }),
  ).toEqual([
    "androgen deprivation therapy",
    "androgen deprivation therapy",
    "adt",
    "therapy",
    "radiotherapy",
  ]);
});

test("keeps PSA at focus weight and adds its full name once", () => {
  const focus = eventTerms({ label: "PSA (prostate-specific antigen)" });
  expect(
    keywordQueryTerms({ focus, focusWeight: 2, generic: [], context: [] }),
  ).toEqual(["psa", "psa", "prostate specific antigen"]);
});

test("distinguishes triple-negative disease from a negative finding", () => {
  expect(
    eventTerms({ label: "triple-negative breast cancer, HER2 negative" }),
  ).toEqual(["triple negative breast cancer", "her2 negative"]);
  expect(eventTerms({ label: "keine triple-negative breast cancer" })).toEqual(
    [],
  );
});

test("finds a concept by its other MeSH names, not by a broader descriptor", () => {
  expect(eventTerms({ label: "Breast tumor" })).toEqual(["breast cancer"]);
  expect(eventTerms({ label: "Brustkarzinom" })).toEqual(["breast cancer"]);
  expect(eventTerms({ label: "Zoladex" })).toEqual(["goserelin"]);
  expect(eventTerms({ label: "Radiochirurgie" })).toEqual(["radiosurgery"]);
});

test("keeps a receptor status and joins German forms before negation", () => {
  expect(eventTerms({ label: "HER2-negatives Mammakarzinom" })).toEqual([
    "her2 negative",
    "breast cancer",
  ]);
  expect(eventTerms({ label: "ER-positiv, PR-negativ" })).toEqual([
    "estrogen receptor positive",
    "progesterone receptor negative",
  ]);
  expect(eventTerms({ label: "Typ-2-Diabetes" })).toEqual([
    "type 2 diabetes mellitus",
  ]);
  expect(eventTerms({ label: "nicht HER2-positiv" })).toEqual([]);
});
