import { createHash } from "node:crypto";
import type { Approach, Hit } from "@matcher/core";
import type { DocumentRow, DocumentStore } from "@matcher/db";
import type { MatchResult } from "./contract.ts";
import { journeyState } from "./journey.ts";
import { type MatchService, ToolError, withSqlState } from "./server.ts";
import { toSourceDownloads, toSourceReference } from "./sources.ts";
import type { SummarizeDocument } from "./summaries.ts";

// The same request within five minutes gets the same answer without a search; degraded answers
// are not kept.
const CACHE_MS = 300_000;
const CACHE_SIZE = 200;

/** Why `name` found nothing, for `degraded_reason`; SQLSTATE 57014 is the statement timeout. */
function failure(name: string, error: unknown): string {
  return (error as { code?: unknown } | null | undefined)?.code === "57014"
    ? `The ${name} search took longer than allowed.`
    : `The ${name} index could not be searched.`;
}

/**
 * `match_journey` with the matcher of the approach the request names as `algorithm`, and the
 * metadata and links of its hits; `get_source` with the download links of one stored document.
 * Works for every approach alike.
 */
export function createMatchService(
  approaches: readonly Pick<Approach, "name" | "matcher">[],
  store: DocumentStore,
  cacheMs = CACHE_MS,
  summarize?: SummarizeDocument,
  summaryThreshold = 2_000,
): MatchService {
  if (!Number.isSafeInteger(summaryThreshold) || summaryThreshold < 1) {
    throw new Error(
      "SUMMARY_THRESHOLD_CHARACTERS must be a positive safe integer",
    );
  }
  const byAlgorithm = new Map(
    approaches.map(({ name, matcher }) => [name, matcher]),
  );
  const cache = new Map<string, { expires: number; answer: MatchResult }>();
  return {
    async matchJourney(request, debug = {}) {
      const { journey, graph, algorithm, limit, content_types } = request;
      const matcher = byAlgorithm.get(algorithm);
      if (matcher === undefined) {
        throw new ToolError(
          "NOT_AVAILABLE",
          `The ${algorithm} matcher is not available yet.`,
        );
      }
      const state = journeyState(journey);
      if (graph) state.graph = graph;
      debug.trace?.("journey", {
        focus: state.focus.id,
        context: state.context.map((event) => event.id),
      });
      // Traced or tuned requests come from the debug UI, which wants a fresh search.
      const key =
        debug.trace || debug.tuning
          ? undefined
          : createHash("sha256").update(JSON.stringify(request)).digest("hex");
      const cached = key === undefined ? undefined : cache.get(key);
      if (cached && cached.expires > Date.now()) return cached.answer;
      const answer = { algorithm, focus_event_id: state.focus.id };
      const report = (part: string, error: unknown) => {
        console.error(withSqlState(`${part} search failed`, error));
        // The trace goes back to the developer who sent the journey, so it gets the message.
        const details =
          typeof error === "object" && error !== null ? error : {};
        const { name, code, message } = details as {
          name?: unknown;
          code?: unknown;
          message?: unknown;
        };
        debug.trace?.("error", {
          ...(part !== algorithm && { part }),
          name,
          code,
          message,
        });
      };
      const missing: string[] = [];
      try {
        const hits = await matcher.match(state, {
          limit,
          contentTypes: content_types,
          ...debug,
          partFailed: (part, error) => {
            report(part, error);
            missing.push(
              `${failure(part, error).slice(0, -1)}; the results are without it.`,
            );
          },
        });
        const documents = await store.getDocuments(
          hits.map((hit) => hit.documentId),
        );
        let summaryFailed = false;
        const result: MatchResult = {
          ...answer,
          results: await results(
            hits,
            documents,
            summaryThreshold,
            summarize,
            (data) => {
              if (data.status === "failed") summaryFailed = true;
              debug.trace?.("summary", data);
            },
          ),
          degraded: missing.length > 0,
          ...(missing.length > 0 && { degraded_reason: missing.join(" ") }),
        };
        if (key !== undefined && !result.degraded && !summaryFailed) {
          cache.delete(key);
          cache.set(key, { expires: Date.now() + cacheMs, answer: result });
          if (cache.size > CACHE_SIZE)
            cache.delete(cache.keys().next().value as string);
        }
        return result;
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "NOT_AVAILABLE"
        ) {
          throw new ToolError("NOT_AVAILABLE", error.message);
        }
        report(algorithm, error);
        return {
          ...answer,
          results: [],
          degraded: true,
          degraded_reason: failure(algorithm, error),
        };
      }
    },
    async getSource(sourceId) {
      const document = await store.getDocument(sourceId);
      if (document === undefined) {
        throw new ToolError("SOURCE_NOT_FOUND", `Unknown source ${sourceId}.`);
      }
      return toSourceDownloads(document);
    },
  };
}

/** The hits as tool results, in the order of `documents`: hits whose document is gone drop out. */
async function results(
  hits: readonly Hit[],
  documents: readonly DocumentRow[],
  summaryThreshold: number,
  summarize?: SummarizeDocument,
  trace?: (data: {
    source_id: string;
    status: string;
    message?: string;
    threshold: number;
  }) => void,
): Promise<MatchResult["results"]> {
  const byId = new Map(hits.map((hit) => [hit.documentId, hit]));
  const items: MatchResult["results"] = [];
  // One time budget for all abstracts in this answer.
  const deadline = AbortSignal.timeout(180_000);
  for (const document of documents) {
    const item: MatchResult["results"][number] = {
      ...toSourceReference(document),
      rank: items.length + 1,
      score: byId.get(document.id)?.score,
      matched_terms: byId.get(document.id)?.matchedTerms,
      explanation: byId.get(document.id)?.explanation,
    };
    const abstract = document.summary;
    if (!abstract?.trim()) {
      delete item.summary;
    }
    if (!abstract?.trim() || abstract.length > summaryThreshold) {
      if (summarize && !deadline.aborted) {
        try {
          const generated = await summarize(document, deadline);
          if (generated) {
            item.summary = abstract?.trim()
              ? `Abstract AI summarized: ${generated}`
              : `Abstract AI generated from full text: ${generated}`;
          }
          trace?.({
            source_id: document.id,
            status: generated ? "generated" : "no_full_text",
            threshold: summaryThreshold,
          });
        } catch (error) {
          const known = error as { code?: unknown; message?: unknown } | null;
          const message =
            known?.code === "SUMMARY_GENERATION_FAILED" &&
            typeof known.message === "string"
              ? known.message
              : deadline.aborted
                ? "Gemma summarization exceeded the request time limit."
                : "Gemma summary generation or storage failed.";
          console.error(withSqlState("Gemma summary failed", error));
          trace?.({
            source_id: document.id,
            status: "failed",
            message,
            threshold: summaryThreshold,
          });
        }
      } else if (summarize) {
        trace?.({
          source_id: document.id,
          status: "failed",
          message: "Gemma summarization exceeded the request time limit.",
          threshold: summaryThreshold,
        });
      }
    } else {
      trace?.({
        source_id: document.id,
        status: "original",
        threshold: summaryThreshold,
      });
    }
    items.push(item);
  }
  return items;
}
