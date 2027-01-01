import {
  type Hit,
  historyBonus,
  type JourneyEvent,
  type Matcher,
  type MatchOptions,
  RANK_CONSTANT,
  reciprocalRankFusion,
  temporalWeight,
} from "@matcher/core";
import { inClasses, publishedBetween, type Queryable } from "@matcher/db";
import {
  fullTextDistance,
  keywordQueryTerms,
  metadataDistance,
} from "./evidence.ts";
import { eventTermPairs, measureProximity } from "./proximity.ts";
import {
  codedDisease,
  conditionTerm,
  eventTerms,
  eventWords,
  isGeneric,
} from "./terms.ts";

// ranking constants; `tuning` sets others within min..max (debug UI)
const SETTINGS = {
  // off by default: TEMPORAL_WEIGHT, read at the first match
  recencyWeight: {
    get value() {
      return temporalWeight();
    },
    min: 0,
    max: 1,
    whole: false,
  },
  proximityWeight: { value: 0, min: 0, max: 1, whole: false },
  proximityWindow: { value: 10, min: 1, max: 100, whole: true },
  // BM25 counts repeated query terms: this alone puts focus hits first; 3 to 30 ranked alike (#58)
  focusWeight: { value: 12, min: 1, max: 20, whole: true },
  // weightiest first; none ranked worse, 20 no better (#58)
  contextTerms: { value: 10, min: 0, max: 100, whole: true },
  // older health problems and medicines, before and besides those; 5 at weight 3 ranked best (#132)
  conditionTerms: { value: 5, min: 0, max: 20, whole: true },
  // how often each of them counts, as focusWeight for the focus (#132)
  conditionWeight: { value: 3, min: 1, max: 20, whole: true },
  // half or twice the weight ranked as well (#58)
  fullTextWeight: { value: 1, min: 0, max: 10, whole: false },
  // per index: scoring a full text outside the BM25 index scan costs milliseconds
  candidates: { value: 100, min: 1, max: 1000, whole: true },
  rankConstant: { value: RANK_CONSTANT, min: 1, max: 1000, whole: false },
};
type Setting = keyof typeof SETTINGS;

// The classes as a subquery of their own, so that PostgreSQL cannot start from the documents of a
// class and score each of their full texts outside the BM25 index.
const filters = (
  classes: MatchOptions["classes"],
) => `(d.expires_at IS NULL OR d.expires_at > now())
  AND ($2::text[] IS NULL OR d.content_type = ANY ($2::text[]))
  AND ${publishedBetween(3, 4)}
  AND ${classes ? `(SELECT ${inClasses(5, classes)})` : inClasses(5, classes)}`;
const METADATA_BM25 = metadataDistance("$1");
const FULL_TEXT_BM25 = fullTextDistance("$1");
// `candidates`: whole number checked by `settings`; `scored`: trace only, ~2 ms per full text
const metadataRanking = (
  candidates: number,
  scored: boolean,
  classes: MatchOptions["classes"],
) => `
  SELECT k.document_id AS id${scored ? `, ${METADATA_BM25} AS score` : ""}
  FROM keyword.documents AS k
  JOIN public.documents AS d ON d.id = k.document_id
  WHERE ${filters(classes)}
  ORDER BY ${METADATA_BM25}
  LIMIT ${candidates}`;
const fullTextRanking = (
  candidates: number,
  scored: boolean,
  classes: MatchOptions["classes"],
) => `
  SELECT f.document_id AS id${scored ? `, ${FULL_TEXT_BM25} AS score` : ""}
  FROM keyword.full_texts AS f
  JOIN public.documents AS d ON d.id = f.document_id
  WHERE f.status = 'indexed' AND ${filters(classes)}
  ORDER BY ${FULL_TEXT_BM25}
  LIMIT ${candidates}`;
// MATERIALIZED: terms parsed once, not per candidate
const candidateDetails = (proximity: boolean) => `
  WITH terms AS MATERIALIZED (
    SELECT term, plainto_tsquery('english', term) AS query FROM unnest($2::text[]) AS term)
  SELECT k.document_id AS id, f.document_id IS NOT NULL AS has_full_text,
         ${proximity ? "d.title, d.summary," : ""}
         ARRAY(SELECT term FROM terms WHERE metadata @@ query) AS metadata_terms,
         ARRAY(SELECT term FROM terms WHERE f.lexemes @@ query) AS full_text_terms
  FROM keyword.documents AS k
  ${proximity ? "JOIN public.documents AS d ON d.id = k.document_id" : ""}
  LEFT JOIN keyword.full_texts AS f ON f.document_id = k.document_id AND f.status = 'indexed'
  CROSS JOIN LATERAL to_tsvector('english', k.content) AS metadata
  WHERE k.document_id = ANY ($1::text[])`;

/** BM25 on metadata and full texts, merged by rank fusion. Traces `settings`, `terms`, `rankings`, `candidates`. */
export function createKeywordMatcher(db: Queryable): Matcher {
  return {
    async match(
      { focus, context },
      {
        limit,
        contentTypes,
        classes,
        publishedFrom,
        publishedTo,
        tuning,
        trace,
      },
    ): Promise<Hit[]> {
      const {
        focusWeight,
        recencyWeight,
        fullTextWeight,
        candidates,
        rankConstant,
        proximityWeight,
        proximityWindow,
        contextTerms: contextLimit,
        conditionTerms: conditionLimit,
        conditionWeight,
      } = settings(tuning, trace);
      const focusTerms = eventTerms(focus).filter((term) => !isGeneric(term));
      // generic terms: once, focus only ("initial", "follow up")
      const genericTerms = eventTerms(focus).filter(isGeneric);
      const older = weightiestTerms(context, focusTerms);
      const conditions = conditionTerms(
        older.map(([term]) => term),
        focusTerms,
      ).slice(0, conditionLimit);
      // by MeSH heading: "prostatic neoplasms" is left out besides "prostate cancer"
      const kept = new Map(
        conditions.map((term) => [conditionTerm(term), term]),
      );
      const searched = (term: string) => kept.get(conditionTerm(term)) ?? term;
      const history = older
        .filter(([term]) => !kept.has(conditionTerm(term) ?? term))
        .slice(0, contextLimit);
      const contextTerms = [...conditions, ...history.map(([term]) => term)];
      // debug UI: "e11" searched as "diabetes mellitus type 2"
      const searchedAs = Object.fromEntries(
        older.flatMap(([term]): [string, string][] =>
          searched(term) === term ? [] : [[term, searched(term)]],
        ),
      );
      // Only the latest mention counts, of a condition its newest name. Measure age in the journey, even for historical queries.
      const recency = new Map<string, number>();
      for (const [term, { date }] of older) {
        const bonus = historyBonus(focus.date, date, recencyWeight);
        recency.set(
          searched(term),
          Math.max(recency.get(searched(term)) ?? 0, bonus),
        );
      }
      const query = {
        focus: focusTerms,
        generic: genericTerms,
        context: contextTerms,
        focusWeight,
        ...(conditions.length > 0 && { conditions, conditionWeight }),
      };
      const weighted = keywordQueryTerms(query);
      const terms = [...new Set(weighted)];
      const text = weighted.join(" ");
      trace?.("terms", {
        ...query,
        query: text,
        searchedAs,
        events: [focus, ...context].map((event) => ({
          id: event.id,
          label: event.label,
          date: event.date,
          words: eventWords(event),
        })),
      });
      // generic terms alone say nothing about the patient
      if (focusTerms.length + contextTerms.length === 0) return [];
      const parameters = [
        text,
        contentTypes ?? null,
        publishedFrom ?? null,
        publishedTo ?? null,
        classes ?? null,
      ];
      const scored = trace !== undefined;
      const [
        { ranks: metadata, bm25: metadataBm25 },
        { ranks: fullTexts, bm25: fullTextBm25 },
      ] = await Promise.all([
        ranks(db, metadataRanking(candidates, scored, classes), parameters),
        ranks(db, fullTextRanking(candidates, scored, classes), parameters),
      ]);
      trace?.("rankings", {
        metadata: [...metadata.keys()],
        fullTexts: [...fullTexts.keys()],
      });
      const ids = [...new Set([...metadata.keys(), ...fullTexts.keys()])];
      if (ids.length === 0) return [];
      const pairs = proximityWeight > 0 ? eventTermPairs(focus) : [];
      if (proximityWeight > 0) trace?.("proximityPairs", pairs);
      const { rows } = await db.query<{
        title?: string;
        summary?: string | null;
        id: string;
        has_full_text: boolean;
        metadata_terms: string[];
        full_text_terms: string[];
      }>(candidateDetails(pairs.length > 0), [ids, terms]);
      const details = rows.map((row) => ({
        ...row,
        matchedTerms: terms.filter(
          (term) =>
            row.metadata_terms.includes(term) ||
            row.full_text_terms.includes(term),
        ),
      }));
      // a hit needs a medical term; also drops the 0-score rows of a scan without the index
      const matched = details.filter((row) =>
        row.matchedTerms.some((term) => !isGeneric(term)),
      );
      // an index counts only where it finds a term
      const byId = new Map(details.map((row) => [row.id, row]));
      const withTerms = (
        ranks: Map<string, number>,
        terms: "metadata_terms" | "full_text_terms",
      ) => new Map([...ranks].filter(([id]) => byId.get(id)?.[terms].length));
      const metadataRanks = withTerms(metadata, "metadata_terms");
      const rankings = [
        { ranks: metadataRanks, weight: 1 },
        {
          // no full text: the metadata rank stands in, else these rank below all that have one (#58)
          ranks: new Map([
            ...withTerms(fullTexts, "full_text_terms"),
            ...[...metadataRanks].filter(
              ([id]) => !byId.get(id)?.has_full_text,
            ),
          ]),
          weight: fullTextWeight,
        },
      ];
      // no title rule: it buried the metadata index's best hit in 39 of 129 calls (#58)
      const fused = reciprocalRankFusion(rankings, rankConstant);
      // Scale the bonus to the best keyword hit so the fusion contributions stay comparable.
      const scale = pairs.length
        ? proximityWeight *
          Math.max(0, ...matched.map(({ id }) => fused.get(id) ?? 0))
        : 0;
      const bonuses = new Map<string, number>();
      // A history-only hit must never gain more than a focus hit. Count each side once.
      const temporal = matched.map((row) => {
        const base = fused.get(row.id) ?? 0;
        const focusBoost =
          contextTerms.length &&
          row.matchedTerms.some((term) => focusTerms.includes(term))
            ? recencyWeight
            : 0;
        const historyBoost = Math.max(
          0,
          ...row.matchedTerms.map((term) => recency.get(term) ?? 0),
        );
        const recencyBonus = base * (focusBoost + historyBoost);
        return { ...row, recencyBonus, score: base + recencyBonus };
      });
      const ranked = temporal
        .map((row) => {
          if (!scale) return row;
          const proximity = measureProximity(pairs, row, proximityWindow);
          const bonus = scale * proximity.score;
          if (trace) bonuses.set(row.id, bonus);
          return { ...row, score: row.score + bonus };
        })
        .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
      if (trace) {
        const keywordRanks =
          proximityWeight > 0
            ? new Map(
                temporal
                  .toSorted(
                    (a, b) => b.score - a.score || (a.id < b.id ? -1 : 1),
                  )
                  .map(({ id }, index) => [id, index + 1]),
              )
            : undefined;
        // Per result, only the pairs found in it: a long event has thousands, most in no source.
        if (scale)
          trace(
            "proximityDetails",
            Object.fromEntries(
              ranked.slice(0, limit).map((row) => {
                const { pairs: measured, ...scores } = measureProximity(
                  pairs,
                  row,
                  proximityWindow,
                );
                const found = measured.filter((pair) => pair.field !== null);
                const notFound = measured.length - found.length;
                return [row.id, { ...scores, pairs: found, notFound }];
              }),
            ),
          );
        // what each ranking adds to `score`
        const [metadataScores, fullTextScores] = rankings.map((ranking) =>
          reciprocalRankFusion([ranking], rankConstant),
        );
        trace(
          "candidates",
          // ranked first, then those dropped for matching no term
          [...ranked, ...details.filter((row) => !matched.includes(row))].map(
            (row) => {
              const score = "score" in row ? row.score : null;
              return {
                id: row.id,
                hasFullText: row.has_full_text,
                metadataRank: metadata.get(row.id) ?? null,
                fullTextRank: fullTexts.get(row.id) ?? null,
                metadataTerms: row.metadata_terms,
                fullTextTerms: row.full_text_terms,
                metadataBm25: metadataBm25.get(row.id) ?? null,
                fullTextBm25: fullTextBm25.get(row.id) ?? null,
                metadataScore:
                  score === null ? null : (metadataScores?.get(row.id) ?? 0),
                fullTextScore:
                  score === null ? null : (fullTextScores?.get(row.id) ?? 0),
                score,
                recencyBonus:
                  "recencyBonus" in row ? row.recencyBonus : undefined,
                proximityBonus: bonuses.get(row.id),
                keywordRank: keywordRanks?.get(row.id),
              };
            },
          ),
        );
      }
      // a full-text weight of 0 leaves every score at 0
      const best = ranked[0]?.score || 1;
      return ranked.slice(0, limit).map((row) => ({
        documentId: row.id,
        score: row.score / best,
        matchedTerms: row.matchedTerms,
      }));
    },
  };
}

/** Medical terms of the older events, without the focus's: named by most events first, then most recent. */
function weightiestTerms(
  context: readonly JourneyEvent[],
  focusTerms: readonly string[],
) {
  // newest first; on one day, the one listed last
  const newestFirst = context
    .toReversed()
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const events = new Map<string, { count: number; date: string }>();
  for (const event of newestFirst) {
    for (const term of eventTerms(event)) {
      if (isGeneric(term) || focusTerms.includes(term)) continue;
      const entry = events.get(term);
      if (entry) entry.count++;
      else events.set(term, { count: 1, date: event.date });
    }
  }
  // stable sort: ties keep the order of the newest events
  return [...events].sort((a, b) => b[1].count - a[1].count);
}

/**
 * The health problems and medicines among the older terms, one per MeSH heading in the words of
 * the journey, and none of the focus: coded diagnoses first, as a code records one, while a name
 * may be only a warning ("bei Erbrechen").
 */
function conditionTerms(
  older: readonly string[],
  focusTerms: readonly string[],
): string[] {
  const coded = (term: string) => (codedDisease(term) ? 0 : 1);
  const focus = new Set(focusTerms.map((term) => conditionTerm(term) ?? term));
  const byHeading = new Map<string, string>();
  for (const term of older.toSorted((a, b) => coded(a) - coded(b))) {
    const heading = conditionTerm(term);
    if (heading && !focus.has(heading) && !byHeading.has(heading)) {
      // a code is not searched for, the disease it names is
      byHeading.set(heading, codedDisease(term) ?? term);
    }
  }
  return [...byHeading.values()];
}

/** The constants with `tuning` applied; traced, and refused when out of range. */
function settings(
  tuning: MatchOptions["tuning"] = {},
  trace: MatchOptions["trace"],
): Record<Setting, number> {
  const names = Object.keys(SETTINGS) as Setting[];
  const values = Object.fromEntries(
    names.map((name) => [name, tuning[name] ?? SETTINGS[name].value]),
  ) as Record<Setting, number>;
  trace?.(
    "settings",
    names.map((name) => ({
      name,
      ...SETTINGS[name],
      default: SETTINGS[name].value,
      value: values[name],
    })),
  );
  for (const name of names) {
    const { min, max, whole } = SETTINGS[name];
    const value = values[name];
    if (
      !(value >= min && value <= max && (!whole || Number.isInteger(value)))
    ) {
      throw new RangeError(
        `${name} must be a ${whole ? "whole " : ""}number from ${min} to ${max}, not ${value}`,
      );
    }
  }
  return values;
}

/** The rank of each document a query returns, from 1, and its BM25 score if the query selects it. */
async function ranks(
  db: Queryable,
  sql: string,
  parameters: unknown[],
): Promise<{ ranks: Map<string, number>; bm25: Map<string, number> }> {
  const { rows } = await db.query<{ id: string; score?: number }>(
    sql,
    parameters,
  );
  return {
    ranks: new Map(rows.map(({ id }, index) => [id, index + 1])),
    bm25: new Map(
      rows.flatMap(({ id, score }) =>
        score === undefined ? [] : [[id, -score] as const],
      ),
    ),
  };
}
