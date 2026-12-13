import { phraseLookup } from "@matcher/terminology";
import synonyms from "../data/medical-synonyms.json" with { type: "json" };

const aliases = new Map(Object.entries(synonyms));
const names = new Map<string, string>();
for (const [term, alternatives] of aliases) {
  for (const name of [term, ...alternatives]) names.set(name, term);
}

export const medicalNames = [...names.keys()];
const phrases = phraseLookup(names);

/** Group before negation so "not radiation therapy" negates the entire term. */
export function groupMedicalNames(words: string[]) {
  for (const { start, end } of phrases(words).toReversed()) {
    if (end > start + 1)
      words.splice(start, end - start, words.slice(start, end).join(" "));
  }
}

export function medicalTerm(word: string) {
  return names.get(word);
}

/** Only the focus gets alternatives, each once regardless of focus weight. */
export function focusAliases(focus: readonly string[]) {
  return focus.flatMap((term) => aliases.get(term) ?? []);
}
