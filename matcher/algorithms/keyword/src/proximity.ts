import type { JourneyEvent } from "@matcher/core";
import { stemmer } from "@orama/stemmers/english";
import { eventTerms, isGeneric } from "./terms.ts";

export type TermPair = readonly [string, string];
type TextField = "title" | "summary";

export interface PairProximity {
  terms: TermPair;
  /** Words between the best scoring mentions, or null without a nearby passage. */
  distance: number | null;
  field: TextField | null;
  /** The original passage spanning both occurrences. */
  excerpt: string | null;
  score: number;
  negated?: boolean;
  sentenceBreaks?: number;
  highlights?: [number, number];
  cue?: string;
}

interface Token {
  stem: string;
  sentence: number;
  negated: boolean;
  cueStart: number;
  start: number;
  end: number;
}

interface Span {
  negated: boolean;
  start: number;
  /** Exclusive word position. */
  end: number;
}

const MODIFIERS = new Set([
  "rise",
  "rising",
  "switch",
  "follow up",
  "monitoring",
  "therapy",
  "declining",
  "stable",
]);

// Only observed measurements, not targets, thresholds or names of arbitrary fields.
const MEASUREMENTS = new Map([
  ["psa_value", "psa"],
  ["psa_trend", "psa"],
  ["psa_display", "psa"],
  ["psa_ng_ml", "psa"],
  ["gleason_score", "gleason"],
  ["gleason_primary", "gleason"],
  ["gleason_secondary", "gleason"],
  ["hba1c_value", "hba1c"],
  ["hba1c_percent", "hba1c"],
  ["hba1c_prozent", "hba1c"],
  ["hba1c_mmol_mol", "hba1c"],
  ["hba1c_display", "hba1c"],
]);

/** Unique unordered pairs of medical focus terms, keeping each translated phrase intact. */
export function eventTermPairs(
  event: Pick<JourneyEvent, "label" | "parameters">,
): TermPair[] {
  // No single letters ("V. a.", "i.v."): "a" stands next to every term of an English text.
  const terms = eventTerms(event).filter(
    (term) => term.length > 1 && (!isGeneric(term) || MODIFIERS.has(term)),
  );
  for (const [key, value] of Object.entries(event.parameters ?? {})) {
    const concept = MEASUREMENTS.get(key);
    if (
      !concept ||
      !(
        typeof value === "number" ||
        (typeof value === "string" && value.trim())
      )
    )
      continue;
    terms.push(concept);
    // The keyword query deliberately skips stable trends.
    if (key === "psa_trend" && String(value).trim().toLowerCase() === "stable")
      terms.push("stable");
  }
  const unique = [
    ...new Map(terms.map((term) => [stems(term).join(" "), term])).values(),
  ];
  return unique.flatMap((left, at) =>
    unique
      .slice(at + 1)
      .filter((right) => !MODIFIERS.has(left) || !MODIFIERS.has(right))
      .map((right): TermPair => [left, right]),
  );
}

/**
 * Unordered word-window proximity on title and description separately. Each pair contributes
 * once, using its strongest passage. Missing pairs contribute zero to the mean.
 */
export function measureProximity(
  pairs: readonly TermPair[],
  resource: { title?: string | null; summary?: string | null },
  window = 10,
) {
  if (!Number.isInteger(window) || window < 1) {
    throw new RangeError("proximity window must be a positive whole number");
  }
  const terms = [...new Set(pairs.flat())];
  const fields = (["title", "summary"] as const).map((field) => {
    const text = resource[field] ?? "";
    const tokens = tokenize(text);
    return {
      field,
      text,
      tokens,
      raw: new Map(terms.map((term) => [term, occurrences(tokens, term)])),
    };
  });
  const indexed = fields.map((field) => ({
    ...field,
    valid: new Map(
      [...field.raw].map(([term, spans]) => [
        term,
        spans.filter((span) => !span.negated),
      ]),
    ),
  }));
  const matches = pairs.map((terms): PairProximity => {
    let best: PairProximity = {
      terms,
      distance: null,
      field: null,
      excerpt: null,
      score: 0,
    };
    for (const { field, text, tokens, valid, raw } of indexed) {
      const find = (occurrences: typeof raw) =>
        strongest(
          tokens,
          window,
          occurrences.get(terms[0]) ?? [],
          occurrences.get(terms[1]) ?? [],
        );
      const nearest = find(valid) ?? find(raw);
      if (!nearest || (best.field && nearest.score <= best.score)) {
        continue;
      }
      const start = tokens[nearest.start].start;
      const end = tokens[nearest.end - 1].end;
      const cueStart = tokens[nearest.start].cueStart;
      best = {
        terms,
        negated: nearest.negated,
        cue: cueStart < start ? text.slice(cueStart, start) : "",
        sentenceBreaks:
          tokens[nearest.end - 1].sentence - tokens[nearest.start].sentence,
        highlights: [
          tokens[nearest.firstEnd - 1].end - start,
          tokens[nearest.secondStart].start - start,
        ],
        distance: nearest.distance,
        field,
        excerpt: text.slice(start, end),
        score: nearest.score,
      };
    }
    return best;
  });
  const scores = matches.map((pair) => pair.score).sort((a, b) => b - a);
  const mean = (values: number[]) =>
    values.reduce((sum, value) => sum + value, 0) / (values.length || 1);
  const allMean = mean(scores);
  const topMean = mean(scores.slice(0, 3));
  return {
    score: scores.length <= 3 ? allMean : 0.7 * topMean + 0.3 * allMean,
    topMean,
    allMean,
    pairs: matches,
  };
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const WORD = /[\p{L}\p{N}]+/gu;

// A cue covers up to five following words in its clause. Keep the original offsets for excerpts.
function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let sentence = 0;
  for (const { segment, index } of sentences.segment(text)) {
    let until = 0;
    let cueStart = 0;
    let previous = 0;
    for (const match of segment.matchAll(WORD)) {
      const word = match[0].toLowerCase();
      const end = match.index + match[0].length;
      if (
        /[,;:]/.test(segment.slice(previous, match.index)) ||
        /^(but|however|whereas|yet)$/.test(word)
      )
        until = 0;
      const rest = segment.slice(end);
      if (
        /^(no|without|neither|nor)$/.test(word) ||
        (word === "not" && !/^\s+only\b/i.test(rest)) ||
        (word === "absence" && /^\s+of\b/i.test(rest))
      ) {
        cueStart = index + match.index;
        until = tokens.length + 6;
      }
      tokens.push({
        stem: stemmer(word),
        sentence,
        negated: tokens.length < until,
        cueStart: tokens.length < until ? cueStart : index + match.index,
        start: index + match.index,
        end: index + end,
      });
      previous = end;
    }
    sentence++;
  }
  return tokens;
}

function stems(term: string): string[] {
  return (term.toLowerCase().match(WORD) ?? []).map((word) => stemmer(word));
}

function occurrences(tokens: readonly Token[], term: string): Span[] {
  const words = stems(term);
  if (!words.length) return [];
  const spans: Span[] = [];
  for (const [start, token] of tokens.entries()) {
    if (token.stem !== words[0]) continue;
    if (
      words.every((word, i) => {
        const part = tokens[start + i];
        return part?.stem === word && part.sentence === token.sentence;
      })
    )
      spans.push({
        start,
        end: start + words.length,
        negated: words.some((_, i) => tokens[start + i].negated),
      });
  }
  return spans;
}

// In each direction the first non-overlapping partner has the smallest gap and fewest sentence breaks.
function strongest(
  tokens: readonly Token[],
  window: number,
  left: readonly Span[],
  right: readonly Span[],
) {
  let best:
    | (Span & {
        distance: number;
        score: number;
        firstEnd: number;
        secondStart: number;
      })
    | undefined;
  for (const [before, after] of [
    [left, right],
    [right, left],
  ]) {
    let i = 0;
    for (const first of before) {
      while (i < after.length && after[i].start < first.end) i++;
      const second = after[i];
      if (!second) break;
      const distance = second.start - first.end;
      const breaks =
        tokens[second.start].sentence - tokens[first.start].sentence;
      if (distance >= window || breaks > 1) continue;
      const negated = first.negated || second.negated;
      const score = negated
        ? 0
        : (1 - distance / window) * (breaks === 0 ? 1 : 0.5);
      if (!best || score > best.score)
        best = {
          start: first.start,
          end: second.end,
          distance,
          score,
          negated,
          firstEnd: first.end,
          secondStart: second.start,
        };
    }
  }
  return best;
}
