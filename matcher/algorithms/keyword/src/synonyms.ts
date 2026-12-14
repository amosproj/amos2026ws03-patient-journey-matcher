import { normalizeName, phraseLookup } from "@matcher/terminology";
import synonyms from "../data/medical-synonyms.json" with { type: "json" };

const aliases = new Map<string, readonly string[]>(Object.entries(synonyms));
const names = new Map<string, string>();
for (const [term, alternatives] of aliases) {
  for (const name of [term, ...alternatives]) names.set(name, term);
}

/** The names of the list: searched, so the full-text index keeps their words. */
export const medicalNames = [...names.keys()];

const phrases = phraseLookup(names);

/**
 * Joins the words of a medical name before negations are read, so "not radiation therapy"
 * negates the entire term. `lookup`, spliced alike, holds the form each word is matched in,
 * such as the English of a German word ("HER2-negativ" → her2 negative).
 */
export function groupMedicalNames(
  words: string[],
  lookup: string[],
  inLongerName: (start: number, end: number) => boolean,
) {
  for (const { start, end } of phrases(
    lookup.map(normalizeName),
  ).toReversed()) {
    if (end === start + 1 || inLongerName(start, end)) continue;
    words.splice(start, end - start, words.slice(start, end).join(" "));
    lookup.splice(start, end - start, lookup.slice(start, end).join(" "));
  }
}

/** The search term of a medical name the list holds. */
export function medicalTerm(name: string) {
  return names.get(normalizeName(name));
}

/** Only the focus gets alternatives, each once regardless of focus weight. */
export function focusAliases(focus: readonly string[]) {
  return focus.flatMap((term) => aliases.get(term) ?? []);
}
