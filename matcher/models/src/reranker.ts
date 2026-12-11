import catalog from "../models.json" with { type: "json" };
import { instruction } from "./encoder.ts";
import { createWorkerPost, cut, WorkerError } from "./worker.ts";

/** The rerankers, shared with their worker (scripts/semantic.py) like the encoders. */
const rerankers = catalog.rerankers.models;
export type RerankModel = keyof typeof rerankers;

export function parseRerankModel(value: string): RerankModel {
  if (Object.hasOwn(rerankers, value)) return value as RerankModel;
  throw new Error(
    `RERANK_MODEL must be one of: ${Object.keys(rerankers).join(", ")}`,
  );
}

export interface Reranker {
  /**
   * The probability that each document fits the query, in the order of `documents`; with
   * `offsets` also where the reranker stopped reading the query, for the debug UI.
   */
  rerank(
    model: RerankModel,
    query: string,
    documents: string[],
    offsets?: boolean,
  ): Promise<{ scores: number[]; queryEnd?: number }>;
}

export function createReranker(
  url?: string,
  // match_journey answers within an MCP client's minute; the debug UI waits longer
  timeoutMs = Number(process.env.RERANK_TIMEOUT_MS) || 45_000,
): Reranker {
  const post = createWorkerPost("/rerank", "the reranker", url);
  return {
    async rerank(model, query, documents, offsets = false) {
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
          ...(offsets && { offsets: true }),
        },
        timeoutMs,
      )) as { scores?: unknown; queryEnd?: unknown };
      if (
        !Array.isArray(data.scores) ||
        data.scores.length !== documents.length ||
        !data.scores.every(
          (score) => typeof score === "number" && score >= 0 && score <= 1,
        )
      ) {
        throw new WorkerError("Invalid reranker scores", "invalid");
      }
      return {
        scores: data.scores as number[],
        ...(Number.isSafeInteger(data.queryEnd) && {
          queryEnd: data.queryEnd as number,
        }),
      };
    },
  };
}
