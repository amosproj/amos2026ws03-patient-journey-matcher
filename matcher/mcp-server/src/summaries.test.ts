import type { DocumentRow, SummaryStore } from "@matcher/db";
import type { FullText } from "@matcher/download";
import { expect, test, vi } from "vitest";
import { createDocumentSummarizer } from "./summaries.ts";

const document = {
  id: "pubmed:1",
  summary: "Original abstract.",
  changed_at: new Date("2026-01-01"),
  full_text: [
    {
      kind: "pdf",
      url: "https://example.com/paper.pdf",
      media_type: "application/pdf",
      size: null,
    },
  ],
} as DocumentRow;

function fixture() {
  const saved = new Map<string, string>();
  const key = (...parts: string[]) => JSON.stringify(parts);
  const store: SummaryStore = {
    get: vi.fn(async (...parts) => saved.get(key(...parts))),
    put: vi.fn(async (id, hash, generator, summary) => {
      saved.set(key(id, hash, generator), summary);
    }),
  };
  const downloader = {
    fullText: vi.fn(
      async (): Promise<FullText> => ({
        status: "ok",
        text: "Full paper text.",
      }),
    ),
    get: vi.fn(),
  };
  const generator = {
    key: "gemma-v1",
    generate: vi.fn(async () => "Generated abstract."),
  };
  const dependencies = { store, downloader, generator };
  return { ...dependencies, summarize: createDocumentSummarizer(dependencies) };
}

const signal = () => AbortSignal.timeout(1000);

test("reuses persisted summaries after recreating the service, without downloading or generating", async () => {
  const f = fixture();
  expect(await f.summarize(document, signal())).toBe("Generated abstract.");
  const restarted = createDocumentSummarizer(f);
  f.generator.generate.mockRejectedValue(new Error("offline"));
  expect(await restarted(document, signal())).toBe("Generated abstract.");
  expect(f.generator.generate).toHaveBeenCalledExactlyOnceWith(
    document.summary,
    "abstract",
    expect.any(AbortSignal),
  );
  expect(f.downloader.fullText).not.toHaveBeenCalled();
});

test.each([null, "", "   "])(
  "generates a missing abstract from full text and caches it before another download",
  async (summary) => {
    const f = fixture();
    const missing = { ...document, summary };
    expect(await f.summarize(missing, signal())).toBe("Generated abstract.");
    expect(await createDocumentSummarizer(f)(missing, signal())).toBe(
      "Generated abstract.",
    );
    expect(f.downloader.fullText).toHaveBeenCalledTimes(1);
    expect(f.generator.generate).toHaveBeenCalledExactlyOnceWith(
      "Full paper text.",
      "full_text",
      expect.any(AbortSignal),
    );
  },
);

test("regenerates when the source abstract, full text version or generator changes", async () => {
  const f = fixture();
  await f.summarize(document, signal());
  await f.summarize({ ...document, summary: "Updated abstract." }, signal());
  f.generator.key = "gemma-v2";
  await f.summarize(document, signal());
  const missing = { ...document, summary: null };
  await f.summarize(missing, signal());
  await f.summarize(
    { ...missing, changed_at: new Date("2026-02-01") },
    signal(),
  );
  expect(f.generator.generate).toHaveBeenCalledTimes(5);
});

test("coalesces concurrent requests for the same document", async () => {
  const f = fixture();
  await Promise.all([
    f.summarize(document, signal()),
    f.summarize(document, signal()),
  ]);
  expect(f.generator.generate).toHaveBeenCalledTimes(1);
  expect(f.store.put).toHaveBeenCalledTimes(1);
});

test.each(["failed", "skipped"] as const)(
  "does not cache a %s download, so a later request can retry",
  async (status) => {
    const f = fixture();
    f.downloader.fullText.mockResolvedValueOnce({ status, text: "" });
    expect(
      await f.summarize({ ...document, summary: null }, signal()),
    ).toBeUndefined();
    expect(f.generator.generate).not.toHaveBeenCalled();
    expect(f.store.put).not.toHaveBeenCalled();
    expect(await f.summarize({ ...document, summary: null }, signal())).toBe(
      "Generated abstract.",
    );
  },
);

test("does not invent an abstract when neither abstract nor full text exists", async () => {
  const f = fixture();
  expect(
    await f.summarize({ ...document, summary: null, full_text: [] }, signal()),
  ).toBeUndefined();
  expect(f.generator.generate).not.toHaveBeenCalled();
});

test("does not cache generation failures and clears the pending request for a retry", async () => {
  const f = fixture();
  f.generator.generate.mockRejectedValueOnce(new Error("offline"));
  await expect(f.summarize(document, signal())).rejects.toThrow("offline");
  expect(f.store.put).not.toHaveBeenCalled();
  expect(await f.summarize(document, signal())).toBe("Generated abstract.");
});
