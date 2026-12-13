import type { Queryable } from "@matcher/db";
import { expect, test, vi } from "vitest";
import { createSemanticSearch } from "./search.ts";

test("semantic search applies the latest matching date once before limiting", async () => {
  const rows = ["Olaparib", "Enzalutamide"].map((title) => ({
    document_id: title,
    title,
    subjects: [],
    similarity: 0.8,
  }));
  const db: Queryable = { query: vi.fn().mockResolvedValue({ rows }) };
  const search = createSemanticSearch(db, "qwen");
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
    const hits = await search.rank([1], { limit: 2 }, state);
    expect(hits.map((hit) => hit.documentId)).toEqual([newer, older]);
    expect(hits[1].score).toBeCloseTo(1.05 / 1.1, 8);
    expect(await search.rank([1], { limit: 1 }, state)).toEqual([hits[0]]);
  }
});
