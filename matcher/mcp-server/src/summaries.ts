import { createHash } from "node:crypto";
import type { DocumentRow, SummaryStore } from "@matcher/db";
import type { Downloader } from "@matcher/download";
import type { AbstractGenerator } from "@matcher/models";

/** The summary of a document, stored or new; none if there is nothing to write one from now. */
export type SummarizeDocument = (
  document: DocumentRow,
) => Promise<string | undefined>;

// For the download and the writing of one summary; the worker allows itself the same.
const TIMEOUT_MS = 180_000;
// A document that got no summary is not tried again before. What the worker refuses or cannot
// finish in time fails the same way every time, and so does a full text that cannot be read.
const RETRY_MS = 3_600_000;
// A generator that cannot be reached, as while the GPU VM is down, may be back soon.
const UNREACHABLE_RETRY_MS = 60_000;
const REMEMBERED = 10_000;

/** Reuse generated text across requests and restarts, without overwriting source metadata. */
export function createDocumentSummarizer({
  store,
  downloader,
  generator,
  timeoutMs = TIMEOUT_MS,
  retryMs = RETRY_MS,
  signal: stopped,
}: {
  store: SummaryStore;
  downloader: Downloader;
  generator: AbstractGenerator;
  timeoutMs?: number;
  retryMs?: number;
  /** Ends the summaries that are being written, for a command that exits after its answer. */
  signal?: AbortSignal;
}): SummarizeDocument {
  const pending = new Map<string, Promise<string | undefined>>();
  /** When a document that got no summary is tried again. */
  const retryAt = new Map<string, number>();
  return async (document) => {
    const abstract = document.summary?.trim();
    const source = abstract ? "abstract" : "full_text";
    // Include the source version for full texts, which can change at the same URL.
    const inputHash = createHash("sha256")
      .update(
        JSON.stringify(
          abstract
            ? [source, abstract]
            : [source, document.full_text, document.changed_at],
        ),
      )
      .digest("hex");
    const key = JSON.stringify([document.id, inputHash, generator.key]);
    if ((retryAt.get(key) ?? 0) > Date.now()) return undefined;
    const existing = pending.get(key);
    if (existing) return existing;
    const work = (async () => {
      const cached = await store.get(document.id, inputHash, generator.key);
      if (cached) return cached;
      const limit = AbortSignal.timeout(timeoutMs);
      const signal = stopped ? AbortSignal.any([stopped, limit]) : limit;
      let text = abstract;
      if (!text) {
        if (!document.full_text.length) return undefined;
        const fullText = await downloader.fullText(
          document.full_text,
          undefined,
          signal,
        );
        if (fullText.status !== "ok" || !fullText.text.trim()) return undefined;
        text = fullText.text;
      }
      const summary = await generator.generate(text, source, signal);
      await store.put(document.id, inputHash, generator.key, summary);
      return summary;
    })();
    pending.set(key, work);
    let summary: string | undefined;
    let wait = retryMs;
    try {
      summary = await work;
      return summary;
    } catch (error) {
      if ((error as { unreachable?: unknown } | null)?.unreachable)
        wait = UNREACHABLE_RETRY_MS;
      throw error;
    } finally {
      pending.delete(key);
      // Also after an error, which the caller gets this once.
      if (summary === undefined) {
        retryAt.set(key, Date.now() + wait);
        if (retryAt.size > REMEMBERED)
          retryAt.delete(retryAt.keys().next().value as string);
      } else {
        retryAt.delete(key);
      }
    }
  };
}
