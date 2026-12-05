import type { JourneyEvent } from "@matcher/core";
import { eventTerms, isGeneric } from "./terms.ts";

export type TermPair = readonly [string, string];
type TextField = "title" | "summary";

export interface PairProximity {
  terms: TermPair;
  /** Words between the closest non-overlapping occurrences; null if no separate mentions exist. */
  distance: number | null;
  field: TextField | null;
  /** The original passage spanning both occurrences. */
  excerpt: string | null;
  score: number;
}

interface Token {
  word: string;
  start: number;
  end: number;
}

interface Span {
  start: number;
  /** Exclusive word position. */
  end: number;
}

/** Unique unordered pairs of medical focus terms, keeping each translated phrase intact. */
export function eventTermPairs(
  event: Pick<JourneyEvent, "label" | "parameters">,
): TermPair[] {
  const terms = eventTerms(event).filter((term) => !isGeneric(term));
  return terms.flatMap((left, at) =>
    terms.slice(at + 1).map((right): TermPair => [left, right]),
  );
}

/**
 * Unordered word-window proximity on title and description separately. Each pair contributes
 * once, using its smallest gap; missing pairs contribute zero to the mean. This first text
 * scanner is case-insensitive but does not stem words, resolve negations or separate contexts.
 */
export function measureProximity(
  pairs: readonly TermPair[],
  resource: { title?: string | null; summary?: string | null },
  window = 10,
): { score: number; pairs: PairProximity[] } {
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
      occurrences: new Map(
        terms.map((term) => [term, occurrences(tokens, term)]),
      ),
    };
  });
  const matches = pairs.map((terms): PairProximity => {
    let best: PairProximity = {
      terms,
      distance: null,
      field: null,
      excerpt: null,
      score: 0,
    };
    for (const { field, text, tokens, occurrences } of fields) {
      const nearest = closest(
        occurrences.get(terms[0]) ?? [],
        occurrences.get(terms[1]) ?? [],
      );
      if (
        !nearest ||
        (best.distance !== null && nearest.distance >= best.distance)
      ) {
        continue;
      }
      best = {
        terms,
        distance: nearest.distance,
        field,
        excerpt: text.slice(
          tokens[nearest.start].start,
          tokens[nearest.end - 1].end,
        ),
        score: Math.max(0, 1 - nearest.distance / window),
      };
    }
    return best;
  });
  return {
    score: matches.length
      ? matches.reduce((sum, match) => sum + match.score, 0) / matches.length
      : 0,
    pairs: matches,
  };
}

/** Keep all words and numbers for distances, and character offsets for the debug excerpt. */
function tokenize(text: string): Token[] {
  return [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((match) => ({
    word: match[0].toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

/** A multiword term matches a contiguous sequence of whole words. */
function occurrences(tokens: readonly Token[], term: string): Span[] {
  const words = tokenize(term).map((token) => token.word);
  if (words.length === 0) return [];
  return tokens.flatMap((_, start) =>
    words.every((word, offset) => tokens[start + offset]?.word === word)
      ? [{ start, end: start + words.length }]
      : [],
  );
}

/** Occurrences are ordered; advancing the earlier end finds the smallest non-overlapping gap. */
function closest(
  left: readonly Span[],
  right: readonly Span[],
): (Span & { distance: number }) | undefined {
  let best: (Span & { distance: number }) | undefined;
  let a = 0;
  let b = 0;
  while (a < left.length && b < right.length) {
    const first = left[a];
    const second = right[b];
    const distance =
      Math.max(first.start, second.start) - Math.min(first.end, second.end);
    if (distance >= 0 && (!best || distance < best.distance)) {
      best = {
        start: Math.min(first.start, second.start),
        end: Math.max(first.end, second.end),
        distance,
      };
    }
    if (first.end <= second.end) a++;
    else b++;
  }
  return best;
}
