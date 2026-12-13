import type { Matcher } from "@matcher/core";
import type { Queryable } from "@matcher/db";
import { expect, test, vi } from "vitest";
import { createRerankedMatcher } from "./reranker.ts";
import { createSemanticSearch } from "./search.ts";

test("semantic search and reranking each apply the latest matching date once before limiting", async () => {
  const rows = ["Olaparib", "Enzalutamide"].map((title) => ({
    id: title,
    document_id: title,
    title,
    subjects: [],
    summary: null,
    similarity: 0.8,
  }));
  const db: Queryable = { query: vi.fn().mockResolvedValue({ rows }) };
  const search = createSemanticSearch(db, "qwen");
  const matcher: Matcher = {
    match: (state, options) => search.rank([1], options, state),
  };
  const reranked = createRerankedMatcher({
    db,
    matcher,
    model: "qwen-4b",
    reranker: { rerank: async () => ({ scores: [0.5, 0.5] }) },
  });
  for (const [newer, older] of [
    ["Olaparib", "Enzalutamide"],
    ["Enzalutamide", "Olaparib"],
  ]) {
    const state = {
      focus: { id: "f", type: "visit", label: "Checkup", date: "2026-01-01" },
      context: [
        {
          id: "1",
          type: "therapy",
          label: "Therapie",
          parameters: { drugs: [newer] },
          date: "2025-01-01",
        },
        { id: "2", type: "therapy", label: older, date: "2024-01-02" },
        { id: "3", type: "therapy", label: newer, date: "2020-01-01" },
      ],
    };
    for (const method of [matcher, reranked]) {
      const hits = await method.match(state, { limit: 2 });
      expect(hits.map((hit) => hit.documentId)).toEqual([newer, older]);
      expect(hits[1].score).toBeCloseTo(1.05 / 1.1, 8);
      expect(await method.match(state, { limit: 1 })).toEqual([hits[0]]);
    }
  }
});
