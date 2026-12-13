import type { JourneyState, Matcher } from "@matcher/core";
import { type DocumentRow, metadataText, type Queryable } from "@matcher/db";
import catalog from "../models.json" with { type: "json" };
import {
  createWorkerPost,
  cut,
  eventText,
  instruction,
  newestFirst,
  queryText,
  WorkerError,
} from "./encoder.ts";
import { eventBonus } from "./recency.ts";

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
 * The history as the reranker read it, newest first: the events that start in the first `end`
 * characters of the query, each with the part of its text before that cut.
 */
function readHistory(state: JourneyState, end: number) {
  let start = queryText({ ...state, context: [] }).length + 1;
  return newestFirst(state.context).flatMap((event) => {
    const text = eventText(event);
    const from = start;
    start += text.length + 1;
    return from < end ? [{ event, text: text.slice(0, end - from) }] : [];
  });
}

/**
 * The score of `text` without the history and, with several events in `read`, without each one.
 * Every query holds only what the reranker read of the journey: no other event moves into its cut.
 */
async function scoresWithout(
  reranker: Reranker,
  model: RerankModel,
  state: JourneyState,
  text: string,
  read: ReturnType<typeof readHistory>,
) {
  if (read.length === 0) return [];
  const head = queryText({ ...state, context: [] });
  const variants = [
    { without: "history", query: head },
    ...(read.length > 1
      ? read.map(({ event }) => ({
          without: event.id,
          date: event.date,
          label: event.label,
          query: [
            head,
            ...read.flatMap((other) =>
              other.event === event ? [] : [other.text],
            ),
          ].join("\n"),
        }))
      : []),
  ];
  const scored = [];
  // one request at a time: the worker scores them one after another anyway
  for (const { query, ...variant } of variants) {
    const { scores } = await reranker.rerank(model, query, [text]);
    scored.push({ ...variant, score: scores[0] });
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

/**
 * Reorders the first `depth` hits of `matcher`, or `limit` if larger, by the reranker's score;
 * keeps `matcher`'s order when it fails. Traces `rerank` and, for `explainDocument`, `rerank.why`.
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
      const bonus = state.context.length ? eventBonus(state) : undefined;
      // deleted since the search: no text, and the server drops it anyway
      const found = hits.flatMap((hit, index) => {
        const row = documents.get(hit.documentId);
        return row
          ? [
              {
                hit,
                boost: bonus?.(row) ?? 0,
                before: index + 1,
                title: row.title,
                text: metadataText(row),
              },
            ]
          : [];
      });
      const query = queryText(state);
      let scored: Awaited<ReturnType<Reranker["rerank"]>>;
      try {
        scored = await reranker.rerank(
          model,
          query,
          found.map(({ text }) => text),
          trace !== undefined,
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
      const { scores, queryEnd } = scored;
      const read =
        queryEnd === undefined ? undefined : readHistory(state, queryEnd);
      // Only the fresh model score gets the bonus. Keep the candidate order on ties.
      const ranked = found
        .map((candidate, index) => ({
          ...candidate,
          probability: scores[index],
          score: scores[index] * (1 + candidate.boost),
        }))
        .sort((a, b) => b.score - a.score || a.before - b.before);
      trace?.("rerank", {
        model,
        depth,
        limit,
        query,
        // what of the journey the reranker read: up to here, with these history events
        ...(read && { queryEnd, read: read.map(({ event }) => event.id) }),
        candidates: ranked.map(
          ({ hit, before, probability, boost, title, text }) => ({
            documentId: hit.documentId,
            before,
            score: probability,
            ...(boost > 0 && { recencyBoost: boost }),
            title,
            text,
          }),
        ),
      });
      if (trace && explainDocument !== undefined) {
        const candidate = ranked.find(
          ({ hit }) => hit.documentId === explainDocument,
        );
        try {
          if (!candidate) throw new Error("Not among the reranked candidates");
          if (!read) {
            throw new Error(
              "The encoder did not say what the reranker read: restart it",
            );
          }
          trace("rerank.why", {
            documentId: explainDocument,
            score: candidate.probability,
            variants: await scoresWithout(
              reranker,
              model,
              state,
              candidate.text,
              read,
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
