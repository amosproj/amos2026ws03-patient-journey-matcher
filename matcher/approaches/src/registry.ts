import { createSemanticApproach } from "@matcher/ai-summary";
import { type Approach, createFusedMatcher } from "@matcher/core";
import type { Queryable } from "@matcher/db";
import type { Downloader } from "@matcher/download";
import { createGraphApproach } from "@matcher/graph";
import { createKeywordApproach } from "@matcher/keyword";
import { parseModel, parseRerankModel } from "@matcher/models";
import { createClassMatcher, readClassFilter } from "./classes.ts";
import { createRerankedMatcher } from "./rerank.ts";

// for the explain commands of the MCP server
export {
  createSemanticExplanation,
  type SemanticProgress,
} from "@matcher/ai-summary";
export { keywordTermEvidence } from "@matcher/keyword";
export { readClassFilter, searchedClasses } from "./classes.ts";

/** What the approaches need from the process that runs them. */
export interface Dependencies {
  db: Queryable;
  /** One for all approaches, so the request budgets per host hold across them. */
  downloader: Downloader;
}

/**
 * Every matching approach, in the order the indexer job runs them. The MCP server and the
 * indexer job know the approaches only through this list: a new approach (AI summary #9,
 * graph #10) is one more entry here. `semanticModel` is the encoder of the AI summary approach,
 * SEMANTIC_MODEL by default; without one that approach is left out. With `classFilter`,
 * CLASS_FILTER by default, they search only the documents of the patient's classes, and so do the
 * fusions made of them.
 */
export function createApproaches(
  dependencies: Dependencies,
  semanticModel = process.env.SEMANTIC_MODEL,
  classFilter = readClassFilter(),
): Approach[] {
  const approaches = [
    createKeywordApproach(dependencies),
    createGraphApproach(dependencies),
  ];
  if (semanticModel) {
    approaches.push(
      createSemanticApproach({
        db: dependencies.db,
        model: parseModel(semanticModel),
        indexModels: (process.env.SEMANTIC_MODELS || semanticModel)
          .split(",")
          .map(parseModel),
      }),
    );
  }
  if (classFilter)
    return approaches.map((approach) => ({
      ...approach,
      matcher: createClassMatcher(dependencies.db, approach.matcher),
    }));
  return approaches;
}

/** What `match_journey` chooses by `algorithm`: an approach or a fusion. */
export type Matcher = Pick<Approach, "name" | "matcher">;

/** A matcher without an encoder with other ranking constants, as the debug UI sets them. */
export interface TunedVariant {
  name: string;
  algorithm: string;
  tuning: Readonly<Record<string, number>>;
}

/**
 * Settings compared on the benchmark before they become a default. `keyword-proximity` switches
 * on the term proximity bonus at the value the debug UI starts with.
 */
export const TUNED_VARIANTS: readonly TunedVariant[] = [
  {
    name: "keyword-proximity",
    algorithm: "keyword",
    tuning: { proximityWeight: 0.15 },
  },
];

/**
 * Every variant for a comparison of the matchers (research/approach-comparison.md), with one set
 * of matchers per encoder, as a server runs one encoder. A matcher that needs no encoder is one
 * variant; what an encoder adds, such as the AI summary approach, is one variant per encoder,
 * named `<matcher>-<encoder>`. A tuned variant gets a set of its own, in which its algorithm
 * passes the tuning to the matcher; the fusions keep the defaults. A variant calls `algorithm`
 * on the matchers `sets[set]`. The encoders are SEMANTIC_MODELS by default, or SEMANTIC_MODEL
 * alone; the reranker is RERANK_MODEL. With `classFilter`, every variant uses it and is named
 * `<variant>-classes`.
 */
export function createVariants(
  dependencies: Dependencies,
  encoders: readonly string[] = (
    process.env.SEMANTIC_MODELS ||
    process.env.SEMANTIC_MODEL ||
    ""
  )
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean),
  reranker = process.env.RERANK_MODEL,
  tuned: readonly TunedVariant[] = TUNED_VARIANTS,
  classFilter = readClassFilter(),
) {
  const matchers = (encoder: string): Matcher[] => {
    const approaches = createApproaches(dependencies, encoder, classFilter);
    return [
      ...approaches,
      ...createFusions(approaches, dependencies.db, reranker),
    ];
  };
  const sets = [matchers(""), ...encoders.map(matchers)];
  const plain = new Set(sets[0].map(({ name }) => name));
  const variants = [...plain].map((name) => ({
    name,
    algorithm: name,
    set: 0,
  }));
  encoders.forEach((encoder, index) => {
    for (const { name } of sets[index + 1])
      if (!plain.has(name))
        variants.push({
          name: `${name}-${encoder}`,
          algorithm: name,
          set: index + 1,
        });
  });
  for (const { name, algorithm, tuning } of tuned) {
    const matcher = sets[0].find((plain) => plain.name === algorithm)?.matcher;
    if (!matcher)
      throw new Error(`${name}: no matcher ${algorithm} without an encoder`);
    sets.push([
      {
        name: algorithm,
        matcher: {
          match: (state, options) =>
            matcher.match(state, {
              ...options,
              tuning: { ...tuning, ...options.tuning },
            }),
        },
      },
    ]);
    variants.push({ name, algorithm, set: sets.length - 1 });
  }
  return {
    sets,
    variants: classFilter
      ? variants.map((each) => ({ ...each, name: `${each.name}-classes` }))
      : variants,
  };
}

/**
 * Matchers made of approaches, chosen by `algorithm` like an approach; they have no index of
 * their own. `graph_keyword` merges graph and keyword. With `reranker`, `graph_keyword_rerank`
 * and `ai_summary_rerank` rerank the first 20 of `graph_keyword` and of `ai_summary`; without
 * one, or without their approaches, they are left out.
 */
export function createFusions(
  approaches: readonly Approach[],
  db: Queryable,
  reranker = process.env.RERANK_MODEL,
): Matcher[] {
  const find = (name: string) =>
    approaches.find((approach) => approach.name === name);
  const model = reranker ? parseRerankModel(reranker) : undefined;
  const reranked = (name: string, matcher: Matcher["matcher"]): Matcher[] =>
    model
      ? [{ name, matcher: createRerankedMatcher({ db, matcher, model }) }]
      : [];
  const parts = ["graph", "keyword"].flatMap((name) => find(name) ?? []);
  const semantic = find("ai_summary");
  const matchers: Matcher[] = [];
  if (parts.length === 2) {
    const fused = createFusedMatcher(parts);
    matchers.push(
      { name: "graph_keyword", matcher: fused },
      ...reranked("graph_keyword_rerank", fused),
    );
  }
  if (semantic)
    matchers.push(...reranked("ai_summary_rerank", semantic.matcher));
  return matchers;
}

/** The approaches with these names, in the order of the list; all of them for no names. */
export function selectApproaches(
  approaches: readonly Approach[],
  names: readonly string[],
): Approach[] {
  const unknown = names.filter(
    (name) => !approaches.some((approach) => approach.name === name),
  );
  if (unknown.length > 0) {
    const known = approaches.map((approach) => approach.name).join(", ");
    throw new Error(
      `Unknown approach ${unknown.join(", ")}; choose from ${known}`,
    );
  }
  return names.length === 0
    ? [...approaches]
    : approaches.filter((approach) => names.includes(approach.name));
}
