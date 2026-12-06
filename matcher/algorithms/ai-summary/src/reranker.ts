import type { JourneyState, Matcher } from "@matcher/core";
import { type DocumentRow, metadataText, type Queryable } from "@matcher/db";
import catalog from "../models.json" with { type: "json" };
import {
  createWorkerPost,
  cut,
  instruction,
  queryText,
  WorkerError,
} from "./encoder.ts";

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

/**
 * The reranker's score of `text` with the journey's history left out and, when there are several
 * history events, without each one: what each part of the history adds to the score.
 */
async function scoresWithout(
  reranker: Reranker,
  model: RerankModel,
  state: JourneyState,
  text: string,
) {
  if (state.context.length === 0) return [];
  const variants = [
    { without: "history", context: [] },
    ...(state.context.length > 1
      ? state.context.map((event) => ({
          without: event.id,
          date: event.date,
          label: event.label,
          context: state.context.filter((other) => other !== event),
        }))
      : []),
  ];
  const scored = [];
  // one request at a time: the worker scores them one after another anyway
  for (const { context, ...variant } of variants) {
    const [score] = await reranker.rerank(
      model,
      queryText({ ...state, context }),
      [text],
    );
    scored.push({ ...variant, score });
  }
  return scored;
}

/** A failure of the reranker for the trace: the message, and with a WorkerError its kind. */
function failure(error: unknown) {
  return {
    message: error instanceof Error ? error.message : String(error),
    ...(error instanceof WorkerError && {
      kind: error.kind,
      status: error.status,
      timeoutMs: error.timeoutMs,
    }),
  };
}

export interface Reranker {
  /** The probability that each document fits the query, in the order of `documents`. */
  rerank(
    model: RerankModel,
    query: string,
    documents: string[],
  ): Promise<number[]>;
}

export function createReranker(
  url?: string,
  // match_journey answers within an MCP client's minute; the debug UI waits longer
  timeoutMs = Number(process.env.RERANK_TIMEOUT_MS) || 45_000,
): Reranker {
  const post = createWorkerPost("/rerank", "the reranker", url);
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
        timeoutMs,
      )) as { scores?: unknown };
      if (
        !Array.isArray(data.scores) ||
        data.scores.length !== documents.length ||
        !data.scores.every(
          (score) => typeof score === "number" && score >= 0 && score <= 1,
        )
      ) {
        throw new WorkerError("Invalid reranker scores", "invalid");
      }
      return data.scores as number[];
    },
  };
}

/**
 * A matcher that reorders the first `depth` hits of `matcher`, or `limit` if larger, by the
 * reranker's score of the journey and each document's text, and keeps `limit` of them. When the
 * reranker fails, it keeps the order of `matcher` and reports the reranker to `partFailed`.
 * Traces `rerank`, every candidate with its rank before and its score, or why the reranker
 * failed, and for `explainDocument` `rerank.why`.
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
      const { limit, trace, partFailed, explainDocument } = options;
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
      const documents = new Map(rows.map((row) => [row.id, row]));
      // deleted since the search: no text, and the server drops it anyway
      const found = hits.flatMap((hit, index) => {
        const row = documents.get(hit.documentId);
        return row
          ? [
              {
                hit,
                before: index + 1,
                title: row.title,
                text: metadataText(row),
              },
            ]
          : [];
      });
      const query = queryText(state);
      let scores: number[];
      try {
        scores = await reranker.rerank(
          model,
          query,
          found.map(({ text }) => text),
        );
      } catch (error) {
        partFailed?.("reranker", error);
        trace?.("rerank", {
          model,
          depth,
          limit,
          query,
          error: failure(error),
        });
        return hits.slice(0, limit);
      }
      // tie: keep the matcher's order (bf16 scores often tie)
      const ranked = found
        .map((candidate, index) => ({ ...candidate, score: scores[index] }))
        .sort((a, b) => b.score - a.score || a.before - b.before);
      trace?.("rerank", {
        model,
        depth,
        limit,
        query,
        candidates: ranked.map(({ hit, before, score, title, text }) => ({
          documentId: hit.documentId,
          before,
          score,
          title,
          text,
        })),
      });
      if (trace && explainDocument !== undefined) {
        const candidate = ranked.find(
          ({ hit }) => hit.documentId === explainDocument,
        );
        try {
          if (!candidate) throw new Error("Not among the reranked candidates");
          trace("rerank.why", {
            documentId: explainDocument,
            score: candidate.score,
            variants: await scoresWithout(
              reranker,
              model,
              state,
              candidate.text,
            ),
          });
        } catch (error) {
          const { message, ...details } = failure(error);
          trace("rerank.why", {
            documentId: explainDocument,
            error: message,
            ...details,
          });
        }
      }
      const kept = ranked.slice(0, limit);
      const best = kept[0]?.score || 1;
      return kept.map(({ hit, score }) => ({ ...hit, score: score / best }));
    },
  };
}
