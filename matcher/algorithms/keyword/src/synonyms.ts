import { mesh, normalizeName, phraseLookup } from "@matcher/terminology";
import synonyms from "../data/medical-synonyms.json" with { type: "json" };

const aliases = new Map<string, readonly string[]>(Object.entries(synonyms));
const names = new Map<string, string>();
for (const [term, alternatives] of aliases) {
  for (const name of [term, ...alternatives]) names.set(name, term);
}

/** The names of the list: searched, so the full-text index keeps their words. */
export const medicalNames = [...names.keys()];

// per MeSH descriptor: its English names, as written and normalized; German ones are mixed in
const descriptors = [mesh.diseases, mesh.chemicals, mesh.procedures].flatMap(
  (kind) =>
    Object.entries(kind).map(([id, [heading, entries]]) => {
      const german = new Set(mesh.german[id]);
      const written = [heading, ...entries].filter((name) => !german.has(name));
      return { heading, written, normalized: written.map(normalizeName) };
    }),
);

// A descriptor that holds names of one concept: its other names find that concept too,
// e.g. "breast tumor" → breast cancer. Never searched. Its German names stay out: the
// German MeSH lookup finds them, longest name first, and its heading leads to the concept.
const found = new Map<string, string | null>();
// broader than the concept MeSH files under them: not every venous thrombosis is a DVT
const BROADER = new Set(["Radiosurgery", "Venous Thrombosis"]);
for (const { heading, written, normalized } of descriptors) {
  if (BROADER.has(heading)) continue;
  const concepts = new Set(normalized.flatMap((name) => names.get(name) ?? []));
  if (concepts.size !== 1) continue;
  const [concept] = concepts;
  for (const [index, name] of normalized.entries()) {
    // abbreviations in capitals (MODY, COAD) stay out: one of them can mean several things
    if (name.length < 4 || !/\p{Ll}/u.test(written[index])) continue;
    const known = found.get(name);
    found.set(name, known === undefined || known === concept ? concept : null);
  }
}
for (const [name, concept] of found) {
  if (concept !== null && !names.has(name)) names.set(name, concept);
}
const phrases = phraseLookup(names);

// English MeSH words: the one-word names, and per word in how many descriptors it occurs
const oneWordNames = new Set<string>();
const descriptorsOf = new Map<string, number>();
for (const { normalized } of descriptors) {
  for (const name of normalized)
    if (!name.includes(" ")) oneWordNames.add(name);
  for (const word of new Set(normalized.flatMap((name) => name.split(" "))))
    descriptorsOf.set(word, (descriptorsOf.get(word) ?? 0) + 1);
}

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

/** The search term of a medical name, if the list or the MeSH names of its concept hold it. */
export function medicalTerm(name: string) {
  return names.get(normalizeName(name));
}

/** The English MeSH spelling of a German word, with c for k and z and English endings: Exazerbation → exacerbation, Mesalazin → mesalazine. */
export function englishSpelling(word: string): string | undefined {
  const german = normalizeName(word);
  if (german.length < 5 || descriptorsOf.has(german)) return undefined;
  const stems = new Set([
    german,
    german.replaceAll("k", "c"),
    german.replaceAll("z", "c"),
    german.replaceAll(/[kz]/g, "c"),
  ]);
  for (const stem of stems) {
    for (const candidate of [
      stem,
      `${stem}e`,
      stem.replace(/ose$/, "osis"),
      stem.replace(/ie$/, "y"),
      stem.replace(/isch$/, "ic"),
      stem.replace(/itat$/, "ity"),
    ]) {
      // a name of its own or a word of two descriptors: not "costen" (Costen syndrome) for "Kosten"
      const trusted =
        oneWordNames.has(candidate) || (descriptorsOf.get(candidate) ?? 0) >= 2;
      if (candidate !== german && trusted) return candidate;
    }
  }
}

/** Only the focus gets alternatives, each once regardless of focus weight. */
export function focusAliases(focus: readonly string[]) {
  return focus.flatMap((term) => aliases.get(term) ?? []);
}
