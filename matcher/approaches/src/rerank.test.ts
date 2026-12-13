import type { Hit, JourneyState, MatchOptions } from "@matcher/core";
import type { Queryable } from "@matcher/db";
import { queryText, WorkerError } from "@matcher/models";
import { afterEach, expect, test, vi } from "vitest";
import { createRerankedMatcher } from "./rerank.ts";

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
  const rerank = vi.fn(async () => ({ scores: [0.2, 0.8, 0.2] }));
  const matcher = createRerankedMatcher({
    db,
    matcher: inner,
    model: "qwen-4b",
    reranker: { rerank },
    depth: 20,
  });

  const hits = await matcher.match(state, { limit: 2 });

  expect(inner.match.mock.calls[0][1].limit).toBe(20);
  // without a trace it does not ask what of the journey was read
  expect(rerank).toHaveBeenCalledWith(
    "qwen-4b",
    queryText(state),
    [
      "title a\nabstract a\nsubject a",
      "title b\nabstract b\nsubject b",
      "title c\nabstract c\nsubject c",
    ],
    false,
  );
  // a and c tie: a stays before c, as the matcher had them
  expect(hits).toEqual([
    { documentId: "b", score: 1, matchedTerms: ["b"] },
    { documentId: "a", score: 0.25, matchedTerms: ["a"] },
  ]);
});

test("reranking applies recency once to fresh model scores before limiting", async () => {
  const matcher = createRerankedMatcher({
    db,
    matcher: inner,
    model: "qwen-4b",
    reranker: { rerank: async () => ({ scores: [0.5, 0.5, 0.1] }) },
  });
  for (const [newer, older] of [
    ["a", "b"],
    ["b", "a"],
  ]) {
    const journey = {
      focus: { ...state.focus, date: "2026-01-01" },
      context: [
        {
          id: "1",
          type: "therapy",
          label: `title ${newer}`,
          date: "2025-01-01",
        },
        {
          id: "2",
          type: "therapy",
          label: `title ${older}`,
          date: "2024-01-02",
        },
      ],
    };
    const hits = await matcher.match(journey, { limit: 2 });
    expect(hits.map((hit) => hit.documentId)).toEqual([newer, older]);
    expect(hits[1].score).toBeCloseTo(1.05 / 1.1, 8);
    expect(await matcher.match(journey, { limit: 1 })).toEqual([hits[0]]);
  }
});

test("traces every candidate and, for explainDocument, its score without each history event", async () => {
  const history = {
    ...state,
    context: [
      ...state.context,
      { id: "e0", type: "operation", label: "Biopsie", date: "2025-12-01" },
    ],
  };
  // one paper: a score from the history events in the query; three: their order, and the
  // whole journey read
  const rerank = vi.fn(
    async (_model: string, query: string, documents: string[]) =>
      documents.length > 1
        ? { scores: [0.2, 0.8, 0.2], queryEnd: query.length }
        : {
            scores: [
              0.125 +
                (query.includes("Prostatektomie") ? 0.5 : 0) +
                (query.includes("Biopsie") ? 0.25 : 0),
            ],
          },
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
      queryEnd: queryText(history).length,
      read: ["e1", "e0"],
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

test("leaves out only history that the reranker read, and lets no other event into its cut", async () => {
  const history = {
    ...state,
    context: [
      {
        id: "e00",
        type: "visit",
        label: "Erstvorstellung",
        date: "2025-11-01",
      },
      ...state.context,
      { id: "e0", type: "operation", label: "Biopsie", date: "2025-12-01" },
    ],
  };
  const head = queryText({ ...history, context: [] });
  // the reranker stops in the middle of e0, the second newest event: e00 is never read
  const queryEnd = queryText(history).indexOf("Biopsie") + 3;
  const rerank = vi.fn(
    async (_model: string, _query: string, documents: string[]) =>
      documents.length > 1
        ? { scores: [0.2, 0.8, 0.2], queryEnd }
        : { scores: [0.5] },
  );
  const steps: { step: string; data: unknown }[] = [];
  const trace = (step: string, data: unknown) => steps.push({ step, data });
  await createRerankedMatcher({
    db,
    matcher: inner,
    model: "qwen-4b",
    reranker: { rerank },
  }).match(history, { limit: 2, trace, explainDocument: "b" });

  expect(steps[0].data).toMatchObject({ queryEnd, read: ["e1", "e0"] });
  expect(steps[1].data).toMatchObject({
    variants: [{ without: "history" }, { without: "e1" }, { without: "e0" }],
  });
  expect(rerank.mock.calls.slice(1).map(([, query]) => query)).toEqual([
    head,
    `${head}\n2025-12-01\noperation\nBio`,
    `${head}\n2026-01-01\noperation\nProstatektomie`,
  ]);

  // a worker that does not say where it stopped: no test, instead of one on the whole history
  steps.length = 0;
  await createRerankedMatcher({
    db,
    matcher: inner,
    model: "qwen-4b",
    reranker: { rerank: async () => ({ scores: [0.2, 0.8, 0.2] }) },
  }).match(history, { limit: 2, trace, explainDocument: "b" });
  expect(steps[0].data).not.toHaveProperty("read");
  expect(steps[1].data).toEqual({
    documentId: "b",
    error: "The encoder did not say what the reranker read: restart it",
  });
});

test("keeps the matcher's order, reports the reranker when it fails and traces why", async () => {
  const partFailed = vi.fn();
  const error = new WorkerError(
    "The reranker did not answer within 45 s",
    "timeout",
    undefined,
    45_000,
  );
  const steps: { step: string; data: unknown }[] = [];
  const matcher = createRerankedMatcher({
    db,
    matcher: inner,
    model: "qwen-4b",
    reranker: { rerank: vi.fn(async () => Promise.reject(error)) },
  });

  const hits = await matcher.match(state, {
    limit: 2,
    partFailed,
    trace: (step, data) => steps.push({ step, data }),
  });

  expect(hits.map((hit) => hit.documentId)).toEqual(["a", "b"]);
  expect(partFailed).toHaveBeenCalledWith("reranker", error);
  expect(steps).toEqual([
    {
      step: "rerank",
      data: {
        model: "qwen-4b",
        depth: 20,
        limit: 2,
        query: queryText(state),
        error: {
          kind: "timeout",
          message: "The reranker did not answer within 45 s",
          timeoutMs: 45_000,
        },
      },
    },
  ]);
});
