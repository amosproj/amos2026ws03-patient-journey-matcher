import {
  createRerankedMatcher,
  createSemanticApproach,
  parseModel,
  parseRerankModel,
} from "@matcher/ai-summary";
import { type Approach, createFusedMatcher } from "@matcher/core";
import type { Queryable } from "@matcher/db";
import type { Downloader } from "@matcher/download";
import { createGraphApproach } from "@matcher/graph";
import { createKeywordApproach } from "@matcher/keyword";

export {
  type AbstractGenerator,
  createAbstractGenerator,
} from "@matcher/ai-summary";
export { keywordTermEvidence } from "@matcher/keyword";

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
 * SEMANTIC_MODEL by default; without one that approach is left out.
 */
export function createApproaches(
  dependencies: Dependencies,
  semanticModel = process.env.SEMANTIC_MODEL,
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
 * alone; the reranker is RERANK_MODEL.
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
) {
  const matchers = (encoder: string): Matcher[] => {
    const approaches = createApproaches(dependencies, encoder);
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
    const { matcher } =
      sets[0].find((plainMatcher) => plainMatcher.name === algorithm) ?? {};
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
  return { sets, variants };
}

/**
 * Matchers that fuse the rankings of approaches, chosen by `algorithm` like an approach; they
 * have no index of their own. `graph_keyword` merges graph and keyword; `graph_keyword_rerank`
 * reranks its first 20 with `reranker` and is left out without one.
 */
export function createFusions(
  approaches: readonly Approach[],
  db: Queryable,
  reranker = process.env.RERANK_MODEL,
): Matcher[] {
  const parts = ["graph", "keyword"].flatMap(
    (name) => approaches.find((approach) => approach.name === name) ?? [],
  );
  if (parts.length !== 2) return [];
  const fused = createFusedMatcher(parts);
  return [
    { name: "graph_keyword", matcher: fused },
    ...(reranker
      ? [
          {
            name: "graph_keyword_rerank",
            matcher: createRerankedMatcher({
              db,
              matcher: fused,
              model: parseRerankModel(reranker),
            }),
          },
        ]
      : []),
  ];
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
