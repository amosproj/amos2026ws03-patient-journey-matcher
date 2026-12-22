import type { MatchResult } from "@matcher/mcp-server/contract";
import type { Benchmark } from "../benchmark.ts";
import type { Source } from "./api.ts";

// The texts of the page that are made from the data.

/** The approaches as the page names them, in the order of its choice. */
export const APPROACH_NAMES: Record<MatchResult["algorithm"], string> = {
  keyword: "Keyword",
  graph: "Graph",
  ai_summary: "AI summary",
  graph_keyword: "Graph and keyword",
  graph_keyword_rerank: "Graph and keyword, reranked",
  ai_summary_rerank: "AI summary, reranked",
};

const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    ...options,
  });
  // a date stays on one line
  return (date: string) =>
    formatter.format(new Date(date)).replaceAll(" ", "\xa0");
};
export const fullDate = format({
  day: "numeric",
  month: "long",
  year: "numeric",
});
export const shortDate = format({ month: "short", year: "numeric" });
const monthDate = format({ month: "long", year: "numeric" });

/** "1 event", "24 events" */
export const counted = (count: number, unit: string) =>
  `${count} ${unit}${count === 1 ? "" : "s"}`;

/** "24 events from November 2026 to December 2030" */
export function span(dates: readonly string[], unit: string): string {
  const [first, last] = [dates[0], dates[dates.length - 1]].map(monthDate);
  const count = counted(dates.length, unit);
  return first === last
    ? `${count} in ${first}`
    : `${count} from ${first} to ${last}`;
}

const CONTENT_TYPES: Record<Source["content_type"], string> = {
  journal_article: "Journal article",
  preprint: "Preprint",
  conference_paper: "Conference paper",
  poster: "Poster",
  presentation: "Presentation",
  report: "Report",
  book: "Book",
  video: "Video",
  podcast_episode: "Podcast episode",
};
const PLACES: Record<string, string> = {
  pubmed: "PubMed",
  pmc: "PubMed Central",
  arxiv: "arXiv",
  zenodo: "Zenodo",
  openalex: "OpenAlex",
  youtube: "YouTube",
};

/** Where a source can be read, seen or heard. */
export function placeOf({ source }: Pick<Source, "source">): string {
  return PLACES[source] ?? "its website";
}

/** "Journal article, PubMed, June 2008" */
export function sourceLine(source: Source): string {
  const { content_type, authors = [], published_date } = source;
  // who speaks says more about a video or an episode than the platform
  const spoken = content_type === "video" || content_type === "podcast_episode";
  return [
    CONTENT_TYPES[content_type],
    spoken && authors.length > 0 ? authors[0] : PLACES[source.source],
    published_date && publishedDate(published_date),
  ]
    .filter(Boolean)
    .join(", ");
}

/** As precise as the source says it: "2013", "July 2013". */
function publishedDate(date: string): string {
  return /^\d{4}-\d{2}/.test(date) ? monthDate(date.slice(0, 7)) : date;
}

/** "Bruce J Trock, Misop Han, Stephen J Freedland and 4 more" */
export function people(names: readonly string[], shown = 3): string {
  const more = names.length - shown;
  if (more > 1) return `${names.slice(0, shown).join(", ")} and ${more} more`;
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export interface AbstractPart {
  heading?: string;
  text: string;
}

/** An abstract in its sections ("METHODS: ...") or paragraphs, and whether a model wrote it. */
export function abstractParts(summary: string): {
  generated: boolean;
  parts: AbstractPart[];
} {
  const written = /^Abstract AI (?:summarized|generated from full text): /;
  const generated = written.test(summary);
  const parts = summary
    .replace(written, "")
    // a section starts with its name in capitals
    .split(/\n+|(?<=[.!?)])\s+(?=[A-Z][A-Z &/,-]{3,60}: )/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part): AbstractPart => {
      const section = /^([A-Z][A-Z &/,-]{3,60}): (.+)$/s.exec(part);
      if (!section) return { text: part };
      const [, name, text] = section;
      return { heading: capitalized(name.toLowerCase()), text };
    });
  return { generated, parts };
}

const KEPT_WORDS: Record<string, string> = {
  psa: "PSA",
  icd: "ICD",
  lvef: "LVEF",
  egfr: "eGFR",
  hba1c: "HbA1c",
  bmi: "BMI",
  ldl: "LDL",
  crp: "CRP",
  ecog: "ECOG",
  ecg: "ECG",
  nt: "NT",
  probnp: "proBNP",
  pi: "PI",
  rads: "RADS",
  nyha: "NYHA",
  cea: "CEA",
  alt: "ALT",
  uacr: "UACR",
  adt: "ADT",
  mrt: "MRT",
  mwt: "MWT",
  hb: "Hb",
  pt: "pT",
};
const UNITS: [RegExp, string][] = [
  [/_ml_min(_1_73_m2)?$/, "ml/min"],
  [/_mmol_mol$/, "mmol/mol"],
  [/_mmol_l$/, "mmol/l"],
  [/_(mg|ng|pg|g)_(ml|dl|g|l)$/, "$1/$2"],
  [/_u_l$/, "U/l"],
  [/_percent$/, "%"],
  // not a count such as `cd34_yield_10e6_per_kg`
  [/(?<!_per)_(kg|cm|mm|ms|mg)$/, "$1"],
  [/_gy$/, "Gy"],
  [/_mmhg$/, "mmHg"],
  [/_bpm$/, "/min"],
  [/_(months|weeks|days|years)$/, "$1"],
];
// what other values already say, or notes of the generator
const LEFT_OUT = new Set([
  "psa_value",
  "psa_trend",
  "psa_event",
  "psa_threshold",
  "value_source",
  "unit",
  "participants",
]);

export interface Detail {
  name: string;
  value: string;
}

/** "3850" or "< 0,03": it needs the unit that its key names. */
const FIGURE = /^[<>≤≥]?\s*\d[\d.,]*$/;

/** The details of an event for reading: `nt_probnp_pg_ml: 3850` is "NT proBNP", "3850 pg/ml". */
export function detailsOf(parameters: Record<string, unknown> = {}): Detail[] {
  return Object.entries(parameters).flatMap(([key, value]): Detail[] => {
    const text = LEFT_OUT.has(key) ? "" : readable(value);
    if (!text || !/\p{L}/u.test(key)) return [];
    const unit = FIGURE.test(text)
      ? UNITS.find(([ending]) => ending.test(key))
      : undefined;
    const ending = unit ? unit[0] : /_display$/;
    const measure = unit ? key.match(ending)?.[0].replace(...unit) : undefined;
    const words = key.replace(ending, "").split("_");
    const name = words.map((word) => KEPT_WORDS[word] ?? word).join(" ");
    return [
      {
        name: KEPT_WORDS[words[0]] ? name : capitalized(name),
        value: measure ? `${text} ${measure}` : text,
      },
    ];
  });
}

/** "4.1 s", "0.32 s" */
export const duration = (seconds: number) =>
  `${seconds.toFixed(seconds < 1 ? 2 : 1)} s`;

/** Which approach ranks best, and whether that is more than chance. */
export function verdict({ approaches, isClearlyBest }: Benchmark): string {
  const [best] = approaches;
  if (!best) return "There is no comparison yet.";
  const lead = isClearlyBest
    ? "It is ahead of every other approach beyond chance, for each judge."
    : "Its lead over some approaches may be chance.";
  return `Best: ${APPROACH_NAMES[best.algorithm]}. ${lead}`;
}

export const capitalized = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

function readable(value: unknown): string {
  if (typeof value === "string") return value.replaceAll("_", " ").trim();
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (Array.isArray(value))
    return value.map(readable).filter(Boolean).join(", ");
  return "";
}
