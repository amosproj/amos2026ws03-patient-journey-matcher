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
