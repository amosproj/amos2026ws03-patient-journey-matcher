import type { Approach } from "@matcher/core";
import { expect, test } from "vitest";
import { createVariants, selectApproaches } from "./registry.ts";

function approach(name: string): Approach {
  return {
    name,
    indexer: { index: async () => {} },
    matcher: { match: async () => [] },
  };
}

const approaches = ["keyword", "ai_summary", "graph"].map(approach);

test("selects the named approaches in the order of the list", () => {
  const names = selectApproaches(approaches, ["graph", "keyword"]).map(
    ({ name }) => name,
  );

  expect(names).toEqual(["keyword", "graph"]);
});

test("selects all approaches for no names", () => {
  expect(selectApproaches(approaches, [])).toEqual(approaches);
});

test("gives the matchers without an encoder once and what each encoder adds once per encoder", () => {
  const { sets, variants } = createVariants(
    { db: {} as never, downloader: {} as never },
    ["qwen", "bge"],
    "",
  );

  expect(variants).toEqual([
    { name: "keyword", algorithm: "keyword", set: 0 },
    { name: "graph", algorithm: "graph", set: 0 },
    { name: "graph_keyword", algorithm: "graph_keyword", set: 0 },
    { name: "ai_summary-qwen", algorithm: "ai_summary", set: 1 },
    { name: "ai_summary-bge", algorithm: "ai_summary", set: 2 },
  ]);
  expect(sets.map((set) => set.map(({ name }) => name))).toEqual([
    ["keyword", "graph", "graph_keyword"],
    ["keyword", "graph", "ai_summary", "graph_keyword"],
    ["keyword", "graph", "ai_summary", "graph_keyword"],
  ]);
});

test("gives only the matchers without an encoder for no encoder", () => {
  const { variants } = createVariants(
    { db: {} as never, downloader: {} as never },
    [],
    "",
  );

  expect(variants.map(({ name }) => name)).toEqual([
    "keyword",
    "graph",
    "graph_keyword",
  ]);
});

test("adds the reranked fusion once, as a matcher without an encoder", () => {
  const { sets, variants } = createVariants(
    { db: {} as never, downloader: {} as never },
    ["qwen"],
    "qwen-4b",
  );

  expect(variants.map(({ name }) => name)).toEqual([
    "keyword",
    "graph",
    "graph_keyword",
    "graph_keyword_rerank",
    "ai_summary-qwen",
  ]);
  expect(sets[1].map(({ name }) => name)).toContain("graph_keyword_rerank");
  expect(() =>
    createVariants({ db: {} as never, downloader: {} as never }, [], "unknown"),
  ).toThrow("RERANK_MODEL must be one of: qwen-4b, qwen-4b-q8");
});

test("refuses an unknown name and lists the known ones", () => {
  expect(() => selectApproaches(approaches, ["bm25"])).toThrow(
    "Unknown approach bm25; choose from keyword, ai_summary, graph",
  );
});
