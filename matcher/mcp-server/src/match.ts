import { createHash } from "node:crypto";
import type { Approach, Hit } from "@matcher/core";
import type { DocumentRow, DocumentStore } from "@matcher/db";
import { WorkerError } from "@matcher/models";
import type { MatchResult } from "./contract.ts";
import { journeyState } from "./journey.ts";
import { type MatchService, ToolError, withSqlState } from "./server.ts";
import { toSourceDownloads, toSourceReference } from "./sources.ts";
import type { SummarizeDocument } from "./summaries.ts";

// The same request within five minutes gets the same answer without a search; degraded answers
// are not kept.
const CACHE_MS = 300_000;
const CACHE_SIZE = 200;
// How long an answer waits for all its summaries, counted from the start of the request: less
// than the 60 s after which a client of the MCP SDK gives up by default. A summary that is not
// ready by then is still finished and stored, so the next answer has it.
const SUMMARY_WAIT_MS = 45_000;
/** Instead of a summary: the answer stopped waiting for it. */
const LATE = Symbol("late");

/** The approach that answers when the search of an AI approach fails: it needs only the database. */
const FALLBACK = "keyword";
const AI_ALGORITHMS: readonly string[] = ["ai_summary", "ai_summary_rerank"];

/** Why the encoder or the reranker failed, for `degraded_reason`, without the worker's address. */
function modelFailure(model: "encoder" | "reranker", error: unknown): string {
  const { kind, status, timeoutMs } = (error ?? {}) as {
    kind?: unknown;
    status?: unknown;
    timeoutMs?: unknown;
  };
  if (kind === "unreachable") return `The ${model} is not reachable`;
  if (kind === "timeout" && typeof timeoutMs === "number") {
    return `The ${model} did not answer within ${timeoutMs / 1000} s`;
  }
  if (kind === "http") return `The ${model} failed with HTTP ${status}`;
  if (kind === "invalid") return `The ${model} gave an invalid answer`;
  return `The ${model} failed`;
}

/** Why `name` found nothing, for `degraded_reason`; SQLSTATE 57014 is the statement timeout. */
function failure(name: string, error: unknown): string {
  // A failed reranker does not end a search, so this is the encoder.
  if (error instanceof WorkerError) return modelFailure("encoder", error);
  return (error as { code?: unknown } | null | undefined)?.code === "57014"
    ? `The ${name} search took longer than allowed`
    : `The ${name} index could not be searched`;
}

/**
 * `match_journey` with the matcher of the approach the request names as `algorithm`, and the
 * metadata and links of its hits; `get_source` with the download links of one stored document.
 * Works for every approach alike, except that `keyword` answers when an AI search fails.
 */
export function createMatchService(
  approaches: readonly Pick<Approach, "name" | "matcher">[],
  store: DocumentStore,
  cacheMs = CACHE_MS,
  summarize?: SummarizeDocument,
  summaryThreshold = 2_000,
  summaryWaitMs = SUMMARY_WAIT_MS,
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
    async matchJourney(request, { summaries = true, ...debug } = {}) {
      const started = Date.now();
      const {
        journey,
        graph,
        algorithm,
        limit,
        content_types,
        published_from,
        published_to,
      } = request;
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
      const report = (part: string, error: unknown) => {
        // The kind is one of four fixed words, so it holds nothing of the journey.
        const kind = error instanceof WorkerError ? ` (${error.kind})` : "";
        console.error(withSqlState(`${part} search failed${kind}`, error));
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
      let matched = false;
      /** The answer of one approach; `fallbackReason` says why it stands in for another. */
      const search = async (
        name: typeof algorithm,
        approach: typeof matcher,
        fallbackReason?: string,
      ): Promise<MatchResult> => {
        const missing = fallbackReason === undefined ? [] : [fallbackReason];
        const hits = await approach.match(state, {
          limit,
          contentTypes: content_types,
          publishedFrom: published_from,
          publishedTo: published_to,
          ...debug,
          partFailed: (part, error) => {
            report(part, error);
            missing.push(
              part === "reranker"
                ? `${modelFailure(part, error)}; the results are not reranked.`
                : `${failure(part, error)}; the results are without it.`,
            );
          },
        });
        matched = true;
        const documents = await store.getDocuments(
          hits.map((hit) => hit.documentId),
        );
        let summaryFailed = false;
        const result: MatchResult = {
          algorithm: name,
          focus_event_id: state.focus.id,
          results: await results(
            hits,
            documents,
            summaryThreshold,
            // what the search and the reranker left of the time
            Math.max(0, summaryWaitMs - (Date.now() - started)),
            summaries ? summarize : undefined,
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
      };
      const reasons: string[] = [];
      try {
        return await search(algorithm, matcher);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "NOT_AVAILABLE"
        ) {
          throw new ToolError("NOT_AVAILABLE", error.message);
        }
        report(algorithm, error);
        reasons.push(failure(algorithm, error));
      }
      // Not for a failure after the search, such as reading the documents of its hits.
      const fallback =
        !matched && AI_ALGORITHMS.includes(algorithm)
          ? byAlgorithm.get(FALLBACK)
          : undefined;
      if (fallback) {
        try {
          return await search(
            FALLBACK,
            fallback,
            `${reasons[0]}; these are the results of ${FALLBACK}.`,
          );
        } catch (error) {
          report(FALLBACK, error);
          reasons.push(failure(FALLBACK, error));
        }
      }
      return {
        algorithm,
        focus_event_id: state.focus.id,
        results: [],
        degraded: true,
        degraded_reason: reasons.map((reason) => `${reason}.`).join(" "),
      };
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

function logSummaryFailure(error: unknown): void {
  console.error(withSqlState("Gemma summary failed", error));
}

/** The hits as tool results, in the order of `documents`: hits whose document is gone drop out. */
async function results(
  hits: readonly Hit[],
  documents: readonly DocumentRow[],
  summaryThreshold: number,
  summaryWaitMs: number,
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
  const deadline = AbortSignal.timeout(summaryWaitMs);
  const late = new Promise<typeof LATE>((resolve) =>
    deadline.addEventListener("abort", () => resolve(LATE), { once: true }),
  );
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
    const report = (status: string, message?: string) =>
      trace?.({
        source_id: document.id,
        status,
        ...(message !== undefined && { message }),
        threshold: summaryThreshold,
      });
    if (abstract?.trim() && abstract.length <= summaryThreshold) {
      report("original");
    } else if (summarize) {
      let work: Promise<string | undefined> | undefined;
      try {
        // After the deadline no summary is started.
        if (!deadline.aborted) work = summarize(document);
        const generated = work ? await Promise.race([work, late]) : LATE;
        if (generated === LATE) {
          // The summary that is being written goes on; an error of it is logged like any other.
          work?.catch(logSummaryFailure);
          report(
            "failed",
            "Gemma summarization exceeded the request time limit.",
          );
        } else {
          if (generated) {
            item.summary = abstract?.trim()
              ? `Abstract AI summarized: ${generated}`
              : `Abstract AI generated from full text: ${generated}`;
          }
          // None: no full text to read, or a failure that is not repeated yet.
          report(generated ? "generated" : "no_summary");
        }
      } catch (error) {
        const known = error as { code?: unknown; message?: unknown } | null;
        logSummaryFailure(error);
        report(
          "failed",
          known?.code === "SUMMARY_GENERATION_FAILED" &&
            typeof known.message === "string"
            ? known.message
            : "Gemma summary generation or storage failed.",
        );
      }
    }
    items.push(item);
  }
  return items;
}
