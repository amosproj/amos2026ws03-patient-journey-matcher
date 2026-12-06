import type { Hit, JourneyState, MatchOptions } from "@matcher/core";
import type { Queryable } from "@matcher/db";
import { afterEach, expect, test, vi } from "vitest";
import { queryText } from "./encoder.ts";
import { createRerankedMatcher, createReranker } from "./reranker.ts";

const state: JourneyState = {
  focus: {
    id: "e2",
    type: "followup",
    label: "PSA steigt",
    date: "2026-02-01",
  },
  context: [
    {
      id: "e1",
      type: "operation",
      label: "Prostatektomie",
      date: "2026-01-01",
    },
  ],
};
const ids = ["a", "b", "c", "d"];
const db = {
  query: vi.fn(async () => ({
    // "d" was deleted after the search
    rows: ["a", "b", "c"].map((id) => ({
      id,
      title: `title ${id}`,
      summary: `abstract ${id}`,
      subjects: [{ label: `subject ${id}` }],
    })),
  })),
} as unknown as Queryable;
const inner = {
  match: vi.fn(async (_: JourneyState, { limit }: MatchOptions) =>
    ids.slice(0, limit).map(
      (documentId): Hit => ({
        documentId,
        score: 1,
        matchedTerms: [documentId],
      }),
    ),
  ),
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("reorders the first hits of the matcher by the reranker's scores and keeps the limit", async () => {
  const rerank = vi.fn(async () => [0.2, 0.8, 0.2]);
  const matcher = createRerankedMatcher({
    db,
    matcher: inner,
    model: "qwen-4b",
    reranker: { rerank },
    depth: 20,
  });

  const hits = await matcher.match(state, { limit: 2 });

  expect(inner.match.mock.calls[0][1].limit).toBe(20);
  expect(rerank).toHaveBeenCalledWith("qwen-4b", queryText(state), [
    "title a\nabstract a\nsubject a",
    "title b\nabstract b\nsubject b",
    "title c\nabstract c\nsubject c",
  ]);
  // a and c tie: a stays before c, as the matcher had them
  expect(hits).toEqual([
    { documentId: "b", score: 1, matchedTerms: ["b"] },
    { documentId: "a", score: 0.25, matchedTerms: ["a"] },
  ]);
});

test("traces every candidate and, for explainDocument, its score without each history event", async () => {
  const history = {
    ...state,
    context: [
      ...state.context,
      { id: "e0", type: "operation", label: "Biopsie", date: "2025-12-01" },
    ],
  };
  // one paper: a score from the history events in the query; three: their order
  const rerank = vi.fn(
    async (_model: string, query: string, documents: string[]) =>
      documents.length > 1
        ? [0.2, 0.8, 0.2]
        : [
            0.125 +
              (query.includes("Prostatektomie") ? 0.5 : 0) +
              (query.includes("Biopsie") ? 0.25 : 0),
          ],
  );
  const steps: { step: string; data: unknown }[] = [];
  const trace = (step: string, data: unknown) => steps.push({ step, data });
  const matcher = createRerankedMatcher({
    db,
    matcher: inner,
    model: "qwen-4b",
    reranker: { rerank },
  });

  const hits = await matcher.match(history, {
    limit: 2,
    trace,
    explainDocument: "b",
  });
  await matcher.match(history, { limit: 2, trace, explainDocument: "d" });

  expect(hits.map((hit) => hit.documentId)).toEqual(["b", "a"]);
  expect(steps[0]).toEqual({
    step: "rerank",
    data: {
      model: "qwen-4b",
      depth: 20,
      limit: 2,
      query: queryText(history),
      candidates: ["b", "a", "c"].map((id) => ({
        documentId: id,
        before: ids.indexOf(id) + 1,
        score: id === "b" ? 0.8 : 0.2,
        title: `title ${id}`,
        text: `title ${id}\nabstract ${id}\nsubject ${id}`,
      })),
    },
  });
  expect(steps[1]).toEqual({
    step: "rerank.why",
    data: {
      documentId: "b",
      score: 0.8,
      variants: [
        { without: "history", score: 0.125 },
        {
          without: "e1",
          date: "2026-01-01",
          label: "Prostatektomie",
          score: 0.375,
        },
        { without: "e0", date: "2025-12-01", label: "Biopsie", score: 0.625 },
      ],
    },
  });
  // "d" was deleted after the search: nothing to take apart
  expect(steps[3]).toEqual({
    step: "rerank.why",
    data: { documentId: "d", error: "Not among the reranked candidates" },
  });
});

test("keeps the matcher's order and reports the reranker when it fails", async () => {
  const partFailed = vi.fn();
  const error = new Error("Reranker unavailable");
  const matcher = createRerankedMatcher({
    db,
    matcher: inner,
    model: "qwen-4b",
    reranker: { rerank: vi.fn(async () => Promise.reject(error)) },
  });

  const hits = await matcher.match(state, { limit: 2, partFailed });

  expect(hits.map((hit) => hit.documentId)).toEqual(["a", "b"]);
  expect(partFailed).toHaveBeenCalledWith("reranker", error);
});

test("refuses scores that do not fit the documents", async () => {
  const reranker = createReranker();
  for (const scores of [[0.5], [0.5, 1.5], [0.5, Number.NaN], "0.5"]) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ scores })),
    );
    await expect(
      reranker.rerank("qwen-4b", "query", ["one", "two"]),
    ).rejects.toThrow("Invalid reranker scores");
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 503 })),
  );
  await expect(reranker.rerank("qwen-4b", "query", ["one"])).rejects.toThrow(
    "Reranker unavailable",
  );
});

test("refuses a reranker outside this machine", () => {
  expect(() => createReranker("http://example.org:8766")).toThrow(
    "SEMANTIC_URL must use a loopback host",
  );
});
