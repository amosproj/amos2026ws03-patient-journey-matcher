import type { Matcher } from "@matcher/core";
import { type DocumentRow, metadataText, type Queryable } from "@matcher/db";
import catalog from "../models.json" with { type: "json" };
import { createWorkerPost, cut, instruction, queryText } from "./encoder.ts";

/** The rerankers, shared with their worker (scripts/semantic.py) like the encoders. */
const rerankers = catalog.rerankers.models;
export type RerankModel = keyof typeof rerankers;
/** Hits of the reordered matcher that the reranker reads (#116). */
const DEPTH = 20;

export function parseRerankModel(value: string): RerankModel {
  if (Object.hasOwn(rerankers, value)) return value as RerankModel;
  throw new Error(
    `RERANK_MODEL must be one of: ${Object.keys(rerankers).join(", ")}`,
  );
}

export interface Reranker {
  /** The probability that each document fits the query, in the order of `documents`. */
  rerank(
    model: RerankModel,
    query: string,
    documents: string[],
  ): Promise<number[]>;
}

export function createReranker(url?: string): Reranker {
  const post = createWorkerPost("/rerank", "Reranker unavailable", url);
  return {
    async rerank(model, query, documents) {
      const { repository, revision } = rerankers[model];
      const data = (await post(
        {
          model,
          repository,
          revision,
          maxTokens: 512,
          instruction,
          query: cut(query),
          documents: documents.map(cut),
        },
        45_000,
      )) as { scores?: unknown };
      if (
        !Array.isArray(data.scores) ||
        data.scores.length !== documents.length ||
        !data.scores.every(
          (score) => typeof score === "number" && score >= 0 && score <= 1,
        )
      ) {
        throw new Error("Invalid reranker scores");
      }
      return data.scores as number[];
    },
  };
}

/**
 * A matcher that reorders the first `depth` hits of `matcher`, or `limit` if larger, by the
 * reranker's score of the journey and each document's text, and keeps `limit` of them. When the
 * reranker fails, it keeps the order of `matcher` and reports the reranker to `partFailed`.
 */
export function createRerankedMatcher({
  db,
  matcher,
  model,
  reranker = createReranker(),
  depth = DEPTH,
}: {
  db: Queryable;
  matcher: Matcher;
  model: RerankModel;
  reranker?: Reranker;
  depth?: number;
}): Matcher {
  return {
    async match(state, options) {
      const { limit, trace, partFailed } = options;
      const hits = await matcher.match(state, {
        ...options,
        limit: Math.max(limit, depth),
      });
      if (hits.length === 0) return hits;
      const { rows } = await db.query<
        Pick<DocumentRow, "id" | "title" | "summary" | "subjects">
      >(
        "SELECT id, title, summary, subjects FROM documents WHERE id = ANY($1)",
        [hits.map((hit) => hit.documentId)],
      );
      const texts = new Map(rows.map((row) => [row.id, metadataText(row)]));
      // deleted since the search: no text, and the server drops it anyway
      const found = hits.filter((hit) => texts.has(hit.documentId));
      let scores: number[];
      try {
        scores = await reranker.rerank(
          model,
          queryText(state),
          found.map((hit) => texts.get(hit.documentId) ?? ""),
        );
      } catch (error) {
        partFailed?.("reranker", error);
        return hits.slice(0, limit);
      }
      // tie: keep the matcher's order (bf16 scores often tie)
      const ranked = found
        .map((hit, index) => ({ hit, index, score: scores[index] }))
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .slice(0, limit);
      trace?.("rerank", {
        model,
        depth,
        ranked: ranked.map(({ hit, index, score }) => ({
          documentId: hit.documentId,
          score,
          before: index + 1,
        })),
      });
      const best = ranked[0]?.score || 1;
      return ranked.map(({ hit, score }) => ({ ...hit, score: score / best }));
    },
  };
}
