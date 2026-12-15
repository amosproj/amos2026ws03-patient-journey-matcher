import type { JourneyEvent } from "@matcher/core";
import {
  icdToMesh,
  mesh,
  nameIndex,
  normalizeName,
  phraseLookup,
} from "@matcher/terminology";
// journey vocabulary: translations, skip words, negations, generic terms
import german from "../data/german-terms.json" with { type: "json" };
import {
  englishSpelling,
  groupMedicalNames,
  medicalNames,
  medicalTerm,
} from "./synonyms.ts";

// Map: a plain object also answers "constructor"
const ENGLISH = new Map<string, string>(Object.entries(german.translations));
const SKIP = new Set(german.skip);
const GENERIC = new Set(german.generic);
type Scope = keyof typeof german.negations;
// negation words and phrases with their scope; longest first: "nicht befallen" beats "nicht"
const NEGATIONS = Object.entries(german.negations)
  .flatMap(([scope, entries]) =>
    entries.map((entry) => ({
      scope: scope as Scope,
      words: entry.split(" "),
    })),
  )
  .sort((a, b) => b.words.length - a.words.length);
// not the comma of "87,7" or the point of "11.25"
const CLAUSE_END = /[;:()]|[,.]\s|\s[–—-]\s/;
// for the words the list does not know
const GERMAN_MESH = phraseLookup(germanHeadings());

/** The words of the English terms, e.g. "radical" and "prostatectomy". */
const CONNECTORS = new Set(["the", "of", "with"]);
export const ENGLISH_WORDS = [...ENGLISH.values(), ...medicalNames].flatMap(
  (term) =>
    term.split(" ").filter((word) => !SKIP.has(word) && !CONNECTORS.has(word)),
);

/** A word of an event, or a German MeSH name of several, and the search term it becomes; `null` for skipped words and numbers. */
export interface EventWord {
  word: string;
  term: string | null;
  /** Left out as part of a negated finding. */
  negated?: true;
}

type TermSource = Pick<JourneyEvent, "label" | "parameters">;

/** The words of an event, in order: label, text parameters, names of true flags. */
export function eventWords(event: TermSource): EventWord[] {
  const texts = [event.label];
  for (const [key, value] of Object.entries(event.parameters ?? {})) {
    // specialties at a tumor board are no finding
    if (key === "participants") continue;
    if (value === true) texts.push(key);
    for (const item of [value].flat()) {
      if (typeof item === "string") texts.push(item);
    }
  }
  return texts
    .flatMap((text) =>
      text.replaceAll("_", " ").toLowerCase().split(CLAUSE_END),
    )
    .flatMap(clauseWords);
}

function clauseWords(clause: string): EventWord[] {
  const words = clause.match(/[\p{L}\p{N}]+/gu) ?? [];
  // per word: the form medical names are matched in, English for a German word
  const lookup = words.map((word) => {
    const english = ENGLISH.get(word);
    return english && !english.includes(" ") ? english : word;
  });
  // a longer German MeSH name keeps its words: "HIV-assoziierte Nephropathie"
  const meshNames = GERMAN_MESH(words.map(normalizeName));
  groupMedicalNames(words, lookup, (start, end) =>
    meshNames.some(
      (name) =>
        name.start <= start &&
        name.end >= end &&
        name.end - name.start > end - start,
    ),
  );
  // per word: the scope of the negation it is part of
  const scopes = words.map((): Scope | undefined => undefined);
  words.forEach((_, at) => {
    if (scopes[at]) return;
    const found = NEGATIONS.find((negation) =>
      negation.words.every((word, offset) => words[at + offset] === word),
    );
    if (found) scopes.fill(found.scope, at, at + found.words.length);
  });
  const searched = (word: string, at: number) =>
    !scopes[at] && /\p{L}/u.test(word) && !SKIP.has(word);
  const negatedNext = new Set<number>();
  const cancelled = new Set<number>();
  scopes.forEach((scope, at) => {
    if (scope !== "next") return;
    // over skipped words: "nicht in die Samenblasen", "nicht sicher ausgeschlossen"
    const target = words.findIndex(
      (word, index) =>
        index > at &&
        scopes[index] !== "next" &&
        (scopes[index] || searched(word, index)),
    );
    if (target === -1) return;
    if (!scopes[target]) {
      negatedNext.add(target);
      return;
    }
    // a negated negation negates nothing
    for (let index = target; scopes[index] === scopes[target]; index++) {
      cancelled.add(index);
    }
  });
  const first = (scope: Scope) =>
    scopes.findIndex((found, at) => found === scope && !cancelled.has(at));
  const negatedFrom = first("clause") === -1 ? first("following") : 0;
  const negated = (at: number) =>
    (negatedFrom !== -1 && at >= negatedFrom) || negatedNext.has(at);
  const result = words.map((word, at): EventWord => {
    if (scopes[at]) return { word, term: null };
    if (negated(at)) return { word, term: null, negated: true };
    return {
      word,
      term: searched(word, at)
        ? (ENGLISH.get(word) ?? medicalTerm(lookup[at]) ?? word)
        : null,
    };
  });
  // "" matches no name: a phrase never spans a skipped or negated word; numbers stay ("Typ 2")
  const names = words.map((word, at) =>
    !scopes[at] && !negated(at) && !SKIP.has(word) ? normalizeName(word) : "",
  );
  for (const { value, start, end } of GERMAN_MESH(names).toReversed()) {
    const word = words.slice(start, end).join(" ");
    // the lists beat a one-word MeSH name, a longer one beats them: "nichtkleinzelliges Lungenkarzinom"
    if (end - start === 1 && (ENGLISH.has(word) || medicalTerm(word))) continue;
    const term = medicalTerm(value) ?? value;
    // also when the same if it holds a number, which would be dropped on its own
    if (term !== word || words.slice(start, end).some((w) => !/\p{L}/u.test(w)))
      result.splice(start, end - start, { word, term });
  }
  return result.map((entry) => {
    if (entry.term !== entry.word || medicalTerm(entry.word)) return entry;
    const english = englishSpelling(entry.word);
    return english
      ? { ...entry, term: medicalTerm(english) ?? english }
      : entry;
  });
}

/** German MeSH names, each to its English heading, both normalized; none in capitals. */
function germanHeadings(): Map<string, string> {
  const entries = Object.entries(mesh.german).map(([id, names]) => ({
    id,
    heading: normalizeName(
      (mesh.diseases[id] ?? mesh.chemicals[id] ?? mesh.procedures[id])[0],
    ),
    // abbreviations (COPD, PET-CT) stay as papers write them
    names: names.filter((name) => /\p{Ll}/u.test(name)),
  }));
  const headings = new Map<string, string>();
  for (const [name, entry] of nameIndex(entries, (entry) => entry.names)) {
    if (entry) headings.set(name, entry.heading);
  }
  return headings;
}

/** The English search terms of an event, each once. */
export function eventTerms(event: TermSource): string[] {
  return [...new Set(eventWords(event).flatMap(({ term }) => term ?? []))];
}

// each name of a MeSH disease or chemical with its heading: "prostate cancer" → "prostatic
// neoplasms"; a name of several keeps the first, diseases before chemicals (#132)
const CONDITION_HEADINGS = new Map<string, string>();
for (const [name, aliases] of [
  ...Object.values(mesh.diseases),
  ...Object.values(mesh.chemicals),
]) {
  const heading = normalizeName(name);
  for (const each of [name, ...aliases].map(normalizeName)) {
    if (!CONDITION_HEADINGS.has(each)) CONDITION_HEADINGS.set(each, heading);
  }
}

/** The disease an ICD-10 code term names, e.g. "e11" → "diabetes mellitus type 2". */
export function codedDisease(term: string): string | undefined {
  const id = icdToMesh(term);
  const disease = id?.startsWith("mesh:")
    ? mesh.diseases[id.slice("mesh:".length)]
    : undefined;
  return disease && normalizeName(disease[0]);
}

/** The MeSH heading of a health problem or medicine: of a coded disease, or of a MeSH disease or chemical name. */
export function conditionTerm(term: string): string | undefined {
  return codedDisease(term) ?? CONDITION_HEADINGS.get(term);
}

/** Too general to say much about a patient, e.g. "initial". */
export function isGeneric(term: string): boolean {
  return GENERIC.has(term);
}
