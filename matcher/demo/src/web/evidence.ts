import type { EventTerms, FoundTerm } from "../input.ts";
import type { Source } from "./api.ts";
import { VISIT } from "./line.ts";

// Why a source fits: the terms it shares with the journey and the events these come from.

/** A part of the journey that terms can come from: an event, or a node of the graph. */
export interface Passage {
  /** The place of its event; of a node, the first day that names it. */
  event: number;
  label: string;
  /** Its row on the line. */
  row: number;
  terms: EventTerms;
}

/** A passage whose words were found in sources. */
export interface Evidence {
  event: number;
  label: string;
  /** Its terms for reading, without the ones that are part of a longer one. */
  terms: string[];
  /** All of them. */
  found: string[];
  /** How many of the sources share a term with it. */
  sources: number;
}

/** The terms of a source, written like the ones of the journey: "diabetes mellitus type 2". */
export const termsOf = ({ matched_terms = [] }: Source): string[] =>
  matched_terms.map((term) =>
    // the graph approach names the MeSH heading "Diabetes Mellitus, Type 2"
    term
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim(),
  );

/**
 * The passage that best stands for `term`: one of the current event, else one that names it in
 * its label rather than in its details, then one with a treatment or a finding rather than a
 * visit, then the first.
 */
function passageOf(
  term: string,
  passages: readonly Passage[],
  now: number,
): Passage | undefined {
  // "Radikale Prostatektomie" is two words of the matcher, "RPE" is one: both name the operation
  const asText = (words: readonly FoundTerm[]) =>
    words.map((word) => word.term).join(" ");
  const names = (text: string) => ` ${text} `.includes(` ${term} `);
  let best: { passage: Passage; weight: number } | undefined;
  for (const passage of passages) {
    const { label, details } = passage.terms;
    const inLabel = names(asText(label));
    if (!inLabel && !names(asText(details))) continue;
    // a label that says little else is about the term: the operation, not the admission for it
    const naming = label.filter((word) =>
      ` ${term} `.includes(` ${word.term} `),
    );
    const letters = naming.reduce((sum, { word }) => sum + word.length, 0);
    const share = inLabel ? letters / passage.label.length : 0;
    const weight =
      (passage.event === now ? 100 : 0) +
      (inLabel ? 10 : 0) +
      (VISIT - passage.row) +
      share;
    if (!best || weight > best.weight) best = { passage, weight };
  }
  return best?.passage;
}

/** The passages behind `sources` up to the event `now`, the ones that most of them share first. */
export function evidenceOf(
  sources: readonly Source[],
  passages: readonly Passage[],
  now: number,
): Evidence[] {
  const known = passages.filter(({ event }) => event <= now);
  const origins = new Map<string, Passage | undefined>();
  const shared = new Map<
    Passage,
    { terms: Set<string>; sources: Set<string> }
  >();
  for (const source of sources) {
    for (const term of termsOf(source)) {
      if (!origins.has(term)) origins.set(term, passageOf(term, known, now));
      const origin = origins.get(term);
      if (!origin) continue;
      const entry = shared.get(origin) ?? {
        terms: new Set(),
        sources: new Set(),
      };
      entry.terms.add(term);
      entry.sources.add(source.source_id);
      shared.set(origin, entry);
    }
  }
  return [...shared]
    .map(([{ event, label }, { terms, sources }]) => ({
      event,
      label,
      terms: tellingTerms([...terms]),
      found: [...terms],
      sources: sources.size,
    }))
    .filter(({ terms }) => terms.length > 0)
    .sort((a, b) => b.sources - a.sources || b.event - a.event);
}

/**
 * The terms worth reading: none that is part of a longer one, such as "radical" of "radical
 * prostatectomy", and no unit or stage, such as "mm" or "iii".
 */
export function tellingTerms(terms: readonly string[]): string[] {
  return terms.filter(
    (term) =>
      /[a-z]{3}/.test(term) &&
      !/^[ivx]+$/.test(term) &&
      !terms.some(
        (other) => other !== term && ` ${other} `.includes(` ${term} `),
      ),
  );
}

/** The parts of a label, the words that became one of `terms` marked. */
export function markTerms(
  label: string,
  words: readonly FoundTerm[],
  terms: ReadonlySet<string>,
): { text: string; marked: boolean }[] {
  const found = words
    .filter(({ term }) => terms.has(term))
    // the matcher reads "Salvage-Therapie" as "salvage therapie"
    .map(({ word }) => word.replaceAll(" ", "[^\\p{L}\\p{N}]+"))
    // the first one that fits counts: "prostate cancer" before "prostate"
    .sort((a, b) => b.length - a.length);
  if (found.length === 0) return [{ text: label, marked: false }];
  // whole words: "core" is no part of "Score"
  const whole = `(?<![\\p{L}\\p{N}])(${found.join("|")})(?![\\p{L}\\p{N}])`;
  return label
    .split(new RegExp(whole, "iu"))
    .map((text, index) => ({ text, marked: index % 2 === 1 }))
    .filter(({ text }) => text !== "");
}
