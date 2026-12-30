import type { Hit, Matcher } from "@matcher/core";
import type { DocumentRow, DocumentStore } from "@matcher/db";
import { WorkerError } from "@matcher/models";
import { expect, test, vi } from "vitest";
import { matchResultSchema } from "./contract.ts";
import { createMatchService } from "./match.ts";

const RETRIEVED = new Date("2026-11-01T12:00:00Z");

function document(id: string): DocumentRow {
  return {
    id,
    source: "pubmed",
    native_id: id.split(":")[1] ?? id,
    version: null,
    content_type: "journal_article",
    publication_types: [],
    title: `Title of ${id}`,
    authors: [],
    venue: null,
    summary: null,
    language: "en",
    subjects: [],
    published_at: null,
    published_precision: null,
    source_updated_at: null,
    duration_seconds: null,
    canonical_url: `https://example.org/${id}`,
    doi: null,
    external_ids: {},
    licence: null,
    full_text: [],
    found_by: [],
    retrieved_at: RETRIEVED,
    expires_at: null,
    extra: {},
    created_at: RETRIEVED,
    changed_at: RETRIEVED,
  };
}

/** A store that has the documents with these IDs. */
function store(ids: string[]): DocumentStore {
  return {
    getDocuments: async (asked) =>
      asked.filter((id) => ids.includes(id)).map(document),
    getDocument: async (id) => (ids.includes(id) ? document(id) : undefined),
    documentsToIndex: async () => [],
    countToIndex: async () => 0,
  };
}

/** The keyword approach, its matcher answering with these hits. */
function keyword(hits: Hit[] | Error) {
  return {
    name: "keyword",
    matcher: {
      match: vi.fn<Matcher["match"]>(async () => {
        if (hits instanceof Error) throw hits;
        return hits;
      }),
    },
  };
}

const journey = {
  patient_id: "Patient-1",
  events: [
    { id: "e1", type: "lab_test", label: "PSA", date: "2026-01-10" },
    { id: "e2", type: "followup", label: "Nachsorge", date: "2026-03-01" },
  ],
};

test("answers with the stored documents of the matcher's hits, in its order", async () => {
  const approach = keyword([
    {
      documentId: "pubmed:2",
      score: 1,
      matchedTerms: ["psa"],
      explanation: "Matched PSA.",
    },
    { documentId: "pubmed:9", score: 0.8 },
    { documentId: "pubmed:1", score: 0.5 },
  ]);
  const service = createMatchService(
    [approach],
    store(["pubmed:1", "pubmed:2"]),
  );

  const result = await service.matchJourney({
    journey,
    algorithm: "keyword",
    limit: 10,
    content_types: ["journal_article"],
    published_from: "2020-01-01",
    published_to: "2026-06-30",
  });

  expect(approach.matcher.match).toHaveBeenCalledWith(
    { focus: journey.events[1], context: [journey.events[0]] },
    {
      limit: 10,
      contentTypes: ["journal_article"],
      publishedFrom: "2020-01-01",
      publishedTo: "2026-06-30",
      partFailed: expect.any(Function),
    },
  );
  expect(result).toMatchObject({
    algorithm: "keyword",
    focus_event_id: "e2",
    degraded: false,
    results: [
      {
        rank: 1,
        source_id: "pubmed:2",
        score: 1,
        matched_terms: ["psa"],
        explanation: "Matched PSA.",
      },
      { rank: 2, source_id: "pubmed:1", score: 0.5 },
    ],
  });
});

test("answers degraded when the matcher fails, and logs only the SQLSTATE", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const service = createMatchService(
    [
      keyword(
        Object.assign(new Error("relation does not exist"), { code: "42P01" }),
      ),
    ],
    store([]),
  );

  const result = await service.matchJourney({
    journey,
    algorithm: "keyword",
    limit: 10,
  });

  expect(result).toEqual({
    algorithm: "keyword",
    focus_event_id: "e2",
    results: [],
    degraded: true,
    degraded_reason: "The keyword index could not be searched.",
  });
  expect(log).toHaveBeenCalledWith("keyword search failed: 42P01");
});

test("says when the search took too long", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const timeout = Object.assign(
    new Error("canceling statement due to statement timeout"),
    {
      code: "57014",
    },
  );
  const result = await createMatchService(
    [keyword(timeout)],
    store([]),
  ).matchJourney({
    journey,
    algorithm: "keyword",
    limit: 10,
  });
  expect(result.degraded_reason).toBe(
    "The keyword search took longer than allowed.",
  );
});

test("answers degraded with the results of the parts that worked when one part of a fusion fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const fused = {
    name: "graph_keyword",
    matcher: {
      match: vi.fn<Matcher["match"]>(async (_state, { partFailed }) => {
        partFailed?.(
          "graph",
          Object.assign(new Error("timeout"), { code: "57014" }),
        );
        return [{ documentId: "pubmed:1", score: 1 }];
      }),
    },
  };
  const service = createMatchService([fused], store(["pubmed:1"]));
  const request = { journey, algorithm: "graph_keyword" as const, limit: 10 };
  const result = await service.matchJourney(request);
  expect(result).toMatchObject({
    results: [{ source_id: "pubmed:1" }],
    degraded: true,
    degraded_reason:
      "The graph search took longer than allowed; the results are without it.",
  });
  // A degraded answer is not kept.
  await service.matchJourney(request);
  expect(fused.matcher.match).toHaveBeenCalledTimes(2);
});

test.each([
  [
    {
      kind: "unreachable",
      message: "Nothing answers at http://127.0.0.1:8766",
    },
    "The reranker is not reachable",
  ],
  [
    { kind: "timeout", timeoutMs: 45_000 },
    "The reranker did not answer within 45 s",
  ],
  [{ kind: "http", status: 503 }, "The reranker failed with HTTP 503"],
  [{ kind: "invalid" }, "The reranker gave an invalid answer"],
  [{ message: "anything else" }, "The reranker failed"],
])(
  "says why the results are not reranked when the reranker fails: %o",
  async (failure, reason) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reranked = {
      name: "graph_keyword_rerank",
      matcher: {
        match: vi.fn<Matcher["match"]>(async (_state, { partFailed }) => {
          partFailed?.("reranker", Object.assign(new Error("failed"), failure));
          return [{ documentId: "pubmed:1", score: 1 }];
        }),
      },
    };
    const result = await createMatchService(
      [reranked],
      store(["pubmed:1"]),
    ).matchJourney({ journey, algorithm: "graph_keyword_rerank", limit: 10 });
    expect(result).toMatchObject({
      results: [{ source_id: "pubmed:1" }],
      degraded: true,
      degraded_reason: `${reason}; the results are not reranked.`,
    });
    // no address of the worker for an MCP client
    expect(result.degraded_reason).not.toContain("127.0.0.1");
  },
);

/** An AI approach whose search fails with `error`. */
function failing(name: "ai_summary" | "ai_summary_rerank", error: unknown) {
  return {
    name,
    matcher: {
      match: vi.fn<Matcher["match"]>(async () => {
        throw error;
      }),
    },
  };
}

test.each([
  [
    new WorkerError(
      "Nothing answers at http://127.0.0.1:8766: the encoder is not running",
      "unreachable",
    ),
    "The encoder is not reachable",
  ],
  [
    new WorkerError("late", "timeout", undefined, 45_000),
    "The encoder did not answer within 45 s",
  ],
  [new WorkerError("busy", "http", 503), "The encoder failed with HTTP 503"],
  [new WorkerError("no JSON", "invalid"), "The encoder gave an invalid answer"],
  [
    Object.assign(new Error("canceled"), { code: "57014" }),
    "The ai_summary search took longer than allowed",
  ],
  [
    Object.assign(new Error("no relation"), { code: "42P01" }),
    "The ai_summary index could not be searched",
  ],
])(
  "answers with the results of keyword when the AI search fails: %o",
  async (error, reason) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await createMatchService(
      [
        failing("ai_summary", error),
        keyword([{ documentId: "pubmed:1", score: 1 }]),
      ],
      store(["pubmed:1"]),
    ).matchJourney({ journey, algorithm: "ai_summary", limit: 10 });
    expect(result).toMatchObject({
      algorithm: "keyword",
      focus_event_id: "e2",
      results: [{ rank: 1, source_id: "pubmed:1" }],
      degraded: true,
      degraded_reason: `${reason}; these are the results of keyword.`,
    });
    expect(JSON.stringify(result)).not.toContain("127.0.0.1");
  },
);

test.each(["ai_summary", "ai_summary_rerank"] as const)(
  "falls back from %s with the same filters, and tries the models again next time",
  async (algorithm) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const unreachable = failing(
      algorithm,
      new WorkerError("down", "unreachable"),
    );
    const fallback = keyword([{ documentId: "pubmed:1", score: 1 }]);
    const service = createMatchService(
      [unreachable, fallback],
      store(["pubmed:1"]),
    );
    const request = {
      journey,
      algorithm,
      limit: 5,
      content_types: ["journal_article" as const],
      published_from: "2020-01-01",
      published_to: "2026-06-30",
    };
    expect((await service.matchJourney(request)).algorithm).toBe("keyword");
    expect(log).toHaveBeenLastCalledWith(
      `${algorithm} search failed (unreachable)`,
    );
    expect(fallback.matcher.match).toHaveBeenCalledWith(
      { focus: journey.events[1], context: [journey.events[0]] },
      expect.objectContaining({
        limit: 5,
        contentTypes: ["journal_article"],
        publishedFrom: "2020-01-01",
        publishedTo: "2026-06-30",
      }),
    );
    await service.matchJourney(request);
    expect(unreachable.matcher.match).toHaveBeenCalledTimes(2);
  },
);

test.each(["ai_summary", "ai_summary_rerank"] as const)(
  "does not fall back when the documents of a successful search of %s cannot be read",
  async (algorithm) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const hits = [{ documentId: "pubmed:1", score: 1 }];
    const fallback = keyword(hits);
    const result = await createMatchService(
      [{ ...keyword(hits), name: algorithm }, fallback],
      {
        ...store([]),
        getDocuments: async () => {
          throw new Error("connection lost");
        },
      },
    ).matchJourney({ journey, algorithm, limit: 10 });
    expect(result).toMatchObject({
      algorithm,
      results: [],
      degraded: true,
      degraded_reason: `The ${algorithm} index could not be searched.`,
    });
    expect(fallback.matcher.match).not.toHaveBeenCalled();
  },
);

test("names both failures when the fallback fails too", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const result = await createMatchService(
    [
      failing("ai_summary", new WorkerError("down", "unreachable")),
      keyword(new Error("no database")),
    ],
    store([]),
  ).matchJourney({ journey, algorithm: "ai_summary", limit: 10 });
  expect(result).toEqual({
    algorithm: "ai_summary",
    focus_event_id: "e2",
    results: [],
    degraded: true,
    degraded_reason:
      "The encoder is not reachable. The keyword index could not be searched.",
  });
});

test.each(["ai_summary", "ai_summary_rerank"] as const)(
  "does not fall back from %s when it is not set up",
  async (algorithm) => {
    const fallback = keyword([{ documentId: "pubmed:1", score: 1 }]);
    const notReady = Object.assign(new Error("Run make index-ai"), {
      code: "NOT_AVAILABLE",
    });
    const request = { journey, algorithm, limit: 10 };
    for (const approaches of [
      [failing(algorithm, notReady), fallback],
      [fallback],
    ]) {
      await expect(
        createMatchService(approaches, store(["pubmed:1"])).matchJourney(
          request,
        ),
      ).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    }
    expect(fallback.matcher.match).not.toHaveBeenCalled();
  },
);

test("does not fall back from the graph search", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const graph = { ...keyword(new Error("down")), name: "graph" };
  const result = await createMatchService(
    [graph, keyword([{ documentId: "pubmed:1", score: 1 }])],
    store(["pubmed:1"]),
  ).matchJourney({ journey, algorithm: "graph", limit: 10 });
  expect(result).toMatchObject({ algorithm: "graph", results: [] });
});

test("answers a repeated request from memory, but searches again for a traced one", async () => {
  const approach = keyword([{ documentId: "pubmed:1", score: 1 }]);
  const service = createMatchService([approach], store(["pubmed:1"]));
  const request = { journey, algorithm: "keyword" as const, limit: 10 };
  const first = await service.matchJourney(request);
  expect(await service.matchJourney({ ...request })).toBe(first);
  expect(approach.matcher.match).toHaveBeenCalledTimes(1);
  await service.matchJourney({ ...request, limit: 5 });
  await service.matchJourney(request, { trace: () => {} });
  expect(approach.matcher.match).toHaveBeenCalledTimes(3);
});

test("passes a trace and tuning on, and traces the journey and why a search failed", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const approach = keyword(new Error("relation does not exist"));
  const steps: [string, unknown][] = [];
  const trace = (step: string, data: unknown) => steps.push([step, data]);
  const tuning = { focusWeight: 5 };

  await createMatchService([approach], store([])).matchJourney(
    { journey, algorithm: "keyword", limit: 10 },
    { trace, tuning },
  );

  expect(approach.matcher.match).toHaveBeenCalledWith(expect.anything(), {
    limit: 10,
    trace,
    tuning,
    partFailed: expect.any(Function),
  });
  expect(steps).toEqual([
    ["journey", { focus: "e2", context: ["e1"] }],
    ["error", { name: "Error", message: "relation does not exist" }],
  ]);
});

test("refuses an algorithm without a matcher", async () => {
  const service = createMatchService([keyword([])], store([]));

  await expect(
    service.matchJourney({ journey, algorithm: "graph", limit: 10 }),
  ).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
});

test("answers get_source with the stored document and its download links", async () => {
  const service = createMatchService([], store(["pubmed:1"]));

  expect(await service.getSource("pubmed:1")).toMatchObject({
    source_id: "pubmed:1",
    url: "https://example.org/pubmed:1",
    downloads: [],
  });
});

test("refuses a source that is not stored", async () => {
  const service = createMatchService([], store([]));

  await expect(service.getSource("pubmed:1")).rejects.toMatchObject({
    code: "SOURCE_NOT_FOUND",
    message: "Unknown source pubmed:1.",
  });
});

test.each([
  null,
  undefined,
  42,
  "PRIVATE_MARKER",
  { name: "PRIVATE_MARKER", code: "PRIVATE_MARKER", message: "PRIVATE_MARKER" },
])(
  "unknown thrown values degrade safely without leaking to ordinary logs: %j",
  async (thrown) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const service = createMatchService(
        [
          {
            name: "keyword",
            matcher: {
              match: async () => {
                throw thrown;
              },
            },
          },
        ],
        store([]),
      );
      const result = await service.matchJourney({
        journey,
        algorithm: "keyword",
        limit: 10,
      });
      expect(result.degraded).toBe(true);
      expect(result.results).toEqual([]);
      expect(JSON.stringify(result)).not.toContain("PRIVATE_MARKER");
      expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE_MARKER");
    } finally {
      log.mockRestore();
    }
  },
);

test("generates abstracts for missing or oversized match results and keeps hits on failure", async () => {
  const summaries = [
    null,
    "   ",
    "a".repeat(2000),
    "b".repeat(2001),
    "c".repeat(2500),
    "d".repeat(5001),
  ];
  const documents = summaries.map((summary, i) => ({
    ...document(`pubmed:${i}`),
    summary,
  }));
  const approach = keyword(
    documents.map((doc) => ({ documentId: doc.id, score: 1 })),
  );
  const select = vi.fn(async (document: DocumentRow) => {
    if (!document.summary?.trim()) return "Abstract from full text.";
    if (document.summary === summaries[3]) return "Generated abstract.";
    throw new Error("generator offline");
  });
  const service = createMatchService(
    [approach],
    {
      ...store([]),
      getDocuments: async () => documents,
      getDocument: async () => documents[3],
    },
    0,
    select,
  );
  const source = await service.getSource(documents[3].id);
  expect(source.summary).toEqual(summaries[3]);
  expect(select).not.toHaveBeenCalled();
  const answer = await service.matchJourney({
    journey,
    algorithm: "keyword",
    limit: 6,
  });
  expect(answer.degraded).toBe(false);
  expect(matchResultSchema.parse(answer)).toEqual(answer);
  expect(answer.results.map((item) => item.summary)).toEqual([
    "Abstract AI generated from full text: Abstract from full text.",
    "Abstract AI generated from full text: Abstract from full text.",
    summaries[2],
    "Abstract AI summarized: Generated abstract.",
    summaries[4],
    `${"d".repeat(4999)}…`,
  ]);
  expect(answer.results.map((item) => item.source_id)).toEqual(
    documents.map((doc) => doc.id),
  );
  expect(select.mock.calls.map(([document]) => document.summary)).toEqual(
    summaries.filter((_, i) => i !== 2),
  );
});

test.each([1000, 3000])(
  "uses the configured summary threshold of %i characters",
  async (threshold) => {
    const documents = [
      { ...document("pubmed:1"), summary: "a".repeat(threshold) },
      { ...document("pubmed:2"), summary: "b".repeat(threshold + 1) },
    ];
    const select = vi.fn().mockResolvedValue("Selected sentences.");
    const service = createMatchService(
      [keyword(documents.map((doc) => ({ documentId: doc.id, score: 1 })))],
      { ...store([]), getDocuments: async () => documents },
      0,
      select,
      threshold,
    );
    const answer = await service.matchJourney({
      journey,
      algorithm: "keyword",
      limit: 2,
    });
    expect(answer.results.map((item) => item.summary)).toEqual([
      documents[0].summary,
      "Abstract AI summarized: Selected sentences.",
    ]);
    expect(select).toHaveBeenCalledExactlyOnceWith(documents[1]);
  },
);

test("writes no summaries for a screen that turns them off", async () => {
  const documents = [{ ...document("pubmed:1"), summary: "a".repeat(3000) }];
  const summarize = vi.fn().mockResolvedValue("Selected sentences.");
  const steps: string[] = [];
  const answer = await createMatchService(
    [keyword([{ documentId: "pubmed:1", score: 1 }])],
    { ...store([]), getDocuments: async () => documents },
    0,
    summarize,
    1000,
  ).matchJourney(
    { journey, algorithm: "keyword", limit: 1 },
    { trace: (step) => steps.push(step), summaries: false },
  );
  expect(answer.results[0].summary).toBe(documents[0].summary);
  expect(summarize).not.toHaveBeenCalled();
  expect(steps).not.toContain("summary");
});

test("traces summary failures and retries failed generation instead of caching the source fallback", async () => {
  const doc = {
    ...document("pubmed:1"),
    summary: "Long source abstract.".repeat(150),
  };
  const generate = vi
    .fn()
    .mockRejectedValueOnce(
      Object.assign(
        new Error("The worker does not support Gemma summaries (HTTP 404)."),
        { code: "SUMMARY_GENERATION_FAILED" },
      ),
    )
    .mockResolvedValue("Generated on retry.");
  const service = createMatchService(
    [keyword([{ documentId: doc.id, score: 1 }])],
    { ...store([]), getDocuments: async () => [doc] },
    undefined,
    generate,
  );
  const request = { journey, algorithm: "keyword" as const, limit: 1 };
  const first = await service.matchJourney(request);
  expect(first.results[0].summary).toBe(doc.summary);
  const second = await service.matchJourney(request);
  expect(second.results[0].summary).toBe(
    "Abstract AI summarized: Generated on retry.",
  );
  expect(generate).toHaveBeenCalledTimes(2);

  const trace = vi.fn();
  generate.mockRejectedValueOnce(new Error("PRIVATE_MARKER"));
  await service.matchJourney(request, { trace });
  expect(trace).toHaveBeenCalledWith(
    "summary",
    expect.objectContaining({
      source_id: doc.id,
      status: "failed",
      message: "Gemma summary generation or storage failed.",
      threshold: 2000,
    }),
  );
  expect(JSON.stringify(trace.mock.calls)).not.toContain("PRIVATE_MARKER");
});

test("answers when the time for summaries is over, and the summary being written goes on", async () => {
  const documents = ["pubmed:1", "pubmed:2"].map((id) => ({
    ...document(id),
    summary: "Long source abstract.".repeat(150),
  }));
  let fail = (_error: Error) => {};
  const summarize = vi.fn().mockReturnValueOnce(
    new Promise<string>((_resolve, reject) => {
      fail = reject;
    }),
  );
  const approach = keyword(
    documents.map((doc) => ({ documentId: doc.id, score: 1 })),
  );
  const service = createMatchService(
    [approach],
    { ...store([]), getDocuments: async () => documents },
    undefined,
    summarize,
    2000,
    20,
  );
  const request = { journey, algorithm: "keyword" as const, limit: 2 };
  const first = await service.matchJourney(request);
  expect(first.results.map((item) => item.summary)).toEqual(
    documents.map((doc) => doc.summary),
  );
  // The first was being written when the time ended; the second was not started.
  expect(summarize).toHaveBeenCalledExactlyOnceWith(documents[0]);
  // An error of the summary that went on is logged, without its text, and stops nothing.
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    fail(new Error("PRIVATE_MARKER"));
    await new Promise((resolve) => setTimeout(resolve));
    expect(log).toHaveBeenCalledExactlyOnceWith("Gemma summary failed");
  } finally {
    log.mockRestore();
  }
  // Not kept as the answer of the next five minutes: by then the summaries may be stored.
  summarize.mockResolvedValue("Written meanwhile.");
  const second = await service.matchJourney(request);
  expect(second.results.map((item) => item.summary)).toEqual([
    "Abstract AI summarized: Written meanwhile.",
    "Abstract AI summarized: Written meanwhile.",
  ]);
  expect(approach.matcher.match).toHaveBeenCalledTimes(2);
});

test("leaves the summaries only the time that the search did not use", async () => {
  const doc = {
    ...document("pubmed:1"),
    summary: "Long source abstract.".repeat(150),
  };
  const approach = keyword([]);
  approach.matcher.match.mockImplementationOnce(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
    return [{ documentId: doc.id, score: 1 }];
  });
  const summarize = vi.fn(
    () =>
      new Promise<string>((resolve) =>
        setTimeout(() => resolve("Too late."), 40),
      ),
  );
  const service = createMatchService(
    [approach],
    { ...store([]), getDocuments: async () => [doc] },
    undefined,
    summarize,
    2000,
    50,
  );
  const answer = await service.matchJourney({
    journey,
    algorithm: "keyword",
    limit: 1,
  });
  // the search took the 50 ms: a summary that needs 40 ms more is not waited for
  expect(answer.results[0].summary).toBe(doc.summary);
});

test("keeps the answer when the summarizer has no summary and reports no failure", async () => {
  const doc = {
    ...document("pubmed:1"),
    summary: "Long source abstract.".repeat(150),
  };
  // What the summarizer answers for a failure that it does not repeat yet.
  const summarize = vi.fn().mockResolvedValue(undefined);
  const approach = keyword([{ documentId: doc.id, score: 1 }]);
  const service = createMatchService(
    [approach],
    { ...store([]), getDocuments: async () => [doc] },
    undefined,
    summarize,
  );
  const request = { journey, algorithm: "keyword" as const, limit: 1 };
  const first = await service.matchJourney(request);
  expect(first.results[0].summary).toBe(doc.summary);
  expect(await service.matchJourney(request)).toBe(first);
  expect(approach.matcher.match).toHaveBeenCalledTimes(1);
  const trace = vi.fn();
  await service.matchJourney(request, { trace });
  expect(trace).toHaveBeenCalledWith("summary", {
    source_id: doc.id,
    status: "no_summary",
    threshold: 2000,
  });
});

test.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
  "rejects invalid summary threshold %s",
  (threshold) => {
    expect(() =>
      createMatchService([], store([]), 0, undefined, threshold),
    ).toThrow("SUMMARY_THRESHOLD_CHARACTERS");
  },
);
