import type { DocumentRow, SummaryStore } from "@matcher/db";
import type { Downloader } from "@matcher/download";
import type { AbstractGenerator } from "@matcher/models";
import { afterEach, expect, test, vi } from "vitest";
import { createDocumentSummarizer } from "./summaries.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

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
const missing = { ...document, summary: null };

function fixture(
  options: { retryMs?: number; timeoutMs?: number; signal?: AbortSignal } = {},
) {
  const saved = new Map<string, string>();
  const key = (...parts: string[]) => JSON.stringify(parts);
  const store: SummaryStore = {
    get: vi.fn(async (...parts) => saved.get(key(...parts))),
    put: vi.fn(async (id, hash, generator, summary) => {
      saved.set(key(id, hash, generator), summary);
    }),
  };
  const downloader = {
    fullText: vi.fn<Downloader["fullText"]>(async () => ({
      status: "ok",
      text: "Full paper text.",
    })),
    get: vi.fn(),
  };
  const generator = {
    key: "gemma-v1",
    generate: vi.fn<AbstractGenerator["generate"]>(
      async () => "Generated abstract.",
    ),
  };
  const dependencies = { store, downloader, generator, ...options };
  return { ...dependencies, summarize: createDocumentSummarizer(dependencies) };
}

test("reuses persisted summaries after recreating the service, without downloading or generating", async () => {
  const f = fixture();
  expect(await f.summarize(document)).toBe("Generated abstract.");
  const restarted = createDocumentSummarizer(f);
  f.generator.generate.mockRejectedValue(new Error("offline"));
  expect(await restarted(document)).toBe("Generated abstract.");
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
    const blank = { ...document, summary };
    expect(await f.summarize(blank)).toBe("Generated abstract.");
    expect(await createDocumentSummarizer(f)(blank)).toBe(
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
  await f.summarize(document);
  await f.summarize({ ...document, summary: "Updated abstract." });
  f.generator.key = "gemma-v2";
  await f.summarize(document);
  await f.summarize(missing);
  await f.summarize({ ...missing, changed_at: new Date("2026-02-01") });
  expect(f.generator.generate).toHaveBeenCalledTimes(5);
});

test("coalesces concurrent requests for the same document", async () => {
  const f = fixture();
  await Promise.all([f.summarize(document), f.summarize(document)]);
  expect(f.generator.generate).toHaveBeenCalledTimes(1);
  expect(f.store.put).toHaveBeenCalledTimes(1);
});

test.each(["failed", "skipped"] as const)(
  "does not read a full text again after a %s download until the retry time",
  async (status) => {
    const f = fixture({ retryMs: 1000 });
    const now = vi.spyOn(Date, "now").mockReturnValue(5000);
    f.downloader.fullText.mockResolvedValueOnce({ status, text: "" });
    expect(await f.summarize(missing)).toBeUndefined();
    expect(await f.summarize(missing)).toBeUndefined();
    expect(f.downloader.fullText).toHaveBeenCalledTimes(1);
    expect(f.generator.generate).not.toHaveBeenCalled();
    expect(f.store.put).not.toHaveBeenCalled();
    now.mockReturnValue(6000);
    expect(await f.summarize(missing)).toBe("Generated abstract.");
  },
);

test("does not invent an abstract when neither abstract nor full text exists", async () => {
  const f = fixture();
  expect(
    await f.summarize({ ...document, summary: null, full_text: [] }),
  ).toBeUndefined();
  expect(f.generator.generate).not.toHaveBeenCalled();
});

test("reports a failure once and does not repeat it until the retry time", async () => {
  const f = fixture({ retryMs: 1000 });
  const now = vi.spyOn(Date, "now").mockReturnValue(5000);
  // A summary the worker refuses: the same source gives the same answer again.
  f.generator.generate.mockRejectedValueOnce(new Error("refused"));
  await expect(f.summarize(missing)).rejects.toThrow("refused");
  // Remembered: no summary, without another download or request to the generator.
  expect(await f.summarize(missing)).toBeUndefined();
  expect(f.downloader.fullText).toHaveBeenCalledTimes(1);
  expect(f.generator.generate).toHaveBeenCalledTimes(1);
  expect(f.store.put).not.toHaveBeenCalled();
  // Another document is not held back.
  expect(await f.summarize(document)).toBe("Generated abstract.");
  now.mockReturnValue(6000);
  expect(await f.summarize(missing)).toBe("Generated abstract.");
  expect(f.downloader.fullText).toHaveBeenCalledTimes(2);
});

test("tries again after a minute when the generator could not be reached", async () => {
  const f = fixture();
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  f.generator.generate.mockRejectedValueOnce(
    Object.assign(new Error("down"), { unreachable: true }),
  );
  await expect(f.summarize(document)).rejects.toThrow("down");
  now.mockReturnValue(59_999);
  expect(await f.summarize(document)).toBeUndefined();
  now.mockReturnValue(60_000);
  expect(await f.summarize(document)).toBe("Generated abstract.");
});

/** Never answers: it ends only with its signal, like a download or a request to the worker. */
function untilAborted(signal?: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    const end = () => reject(signal?.reason);
    if (signal?.aborted) end();
    else signal?.addEventListener("abort", end);
  });
}

test("ends a summary at its own time limit, also while the full text is read", async () => {
  const f = fixture({ timeoutMs: 20 });
  f.generator.generate.mockImplementation((_text, _source, signal) =>
    untilAborted(signal),
  );
  await expect(f.summarize(document)).rejects.toMatchObject({
    name: "TimeoutError",
  });
  f.downloader.fullText.mockImplementation((_locators, _transcribe, signal) =>
    untilAborted(signal),
  );
  await expect(f.summarize(missing)).rejects.toMatchObject({
    name: "TimeoutError",
  });
  expect(f.store.put).not.toHaveBeenCalled();
});

test("ends the summary that is being written when its signal says so", async () => {
  const answered = new AbortController();
  const f = fixture({ signal: answered.signal });
  f.generator.generate.mockImplementation((_text, _source, signal) =>
    untilAborted(signal),
  );
  const writing = f.summarize(document);
  answered.abort(new Error("answered"));
  await expect(writing).rejects.toThrow("answered");
});
