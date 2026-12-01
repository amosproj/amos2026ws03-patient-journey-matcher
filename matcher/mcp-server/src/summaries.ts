import { createHash } from "node:crypto";
import type { AbstractGenerator } from "@matcher/approaches";
import type { DocumentRow, SummaryStore } from "@matcher/db";
import type { Downloader } from "@matcher/download";

export type SummarizeDocument = (
  document: DocumentRow,
  signal: AbortSignal,
) => Promise<string | undefined>;

/** Reuse generated text across requests and restarts, without overwriting source metadata. */
export function createDocumentSummarizer({
  store,
  downloader,
  generator,
}: {
  store: SummaryStore;
  downloader: Downloader;
  generator: AbstractGenerator;
}): SummarizeDocument {
  const pending = new Map<string, Promise<string | undefined>>();
  return async (document, signal) => {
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
    const existing = pending.get(key);
    if (existing) return existing;
    const work = (async () => {
      const cached = await store.get(document.id, inputHash, generator.key);
      if (cached) return cached;
      signal.throwIfAborted();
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
      signal.throwIfAborted();
      const summary = await generator.generate(text, source, signal);
      signal.throwIfAborted();
      await store.put(document.id, inputHash, generator.key, summary);
      return summary;
    })();
    pending.set(key, work);
    try {
      return await work;
    } finally {
      pending.delete(key);
    }
  };
}
