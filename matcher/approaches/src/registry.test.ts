import type { Approach } from "@matcher/core";
import { expect, test, vi } from "vitest";
import { createFusions, createVariants, selectApproaches } from "./registry.ts";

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
    { name: "keyword-proximity", algorithm: "keyword", set: 3 },
  ]);
  expect(sets.map((set) => set.map(({ name }) => name))).toEqual([
    ["keyword", "graph", "graph_keyword"],
    ["keyword", "graph", "ai_summary", "graph_keyword"],
    ["keyword", "graph", "ai_summary", "graph_keyword"],
    ["keyword"],
  ]);
});

test("gives a tuned variant a set of its own, in which its matcher passes the tuning", async () => {
  const { sets, variants } = createVariants(
    // no rows: the keyword matcher traces its settings and finds nothing
    {
      db: { query: async () => ({ rows: [] }) } as never,
      downloader: {} as never,
    },
    [],
    "",
  );
  const proximity = async (set: number, tuning?: Record<string, number>) => {
    const steps: { step: string; data: unknown }[] = [];
    const keyword = sets[set].find(({ name }) => name === "keyword");
    await keyword?.matcher.match(
      {
        focus: {
          id: "e1",
          type: "diagnosis",
          label: "Prostatakarzinom",
          date: "2024-01-01",
        },
        context: [],
      },
      { limit: 10, tuning, trace: (step, data) => steps.push({ step, data }) },
    );
    const settings = steps.find(({ step }) => step === "settings")?.data as {
      name: string;
      value: number;
    }[];
    return settings.find(({ name }) => name === "proximityWeight")?.value;
  };
  const tuned = variants.find(({ name }) => name === "keyword-proximity");

  expect(tuned).toEqual({
    name: "keyword-proximity",
    algorithm: "keyword",
    set: 1,
  });
  expect(await proximity(1)).toBe(0.15);
  expect(await proximity(0)).toBe(0);
  expect(await proximity(1, { proximityWeight: 0.3 })).toBe(0.3);
  expect(() =>
    createVariants({ db: {} as never, downloader: {} as never }, [], "", [
      { name: "ai_summary-tuned", algorithm: "ai_summary", tuning: {} },
    ]),
  ).toThrow("ai_summary-tuned: no matcher ai_summary without an encoder");
});

test("gives only the matchers without an encoder for no encoder", () => {
  const { variants } = createVariants(
    { db: {} as never, downloader: {} as never },
    [],
    "",
    [],
  );

  expect(variants.map(({ name }) => name)).toEqual([
    "keyword",
    "graph",
    "graph_keyword",
  ]);
});

test("adds the reranked fusion once, as a matcher without an encoder, and the reranked AI summary approach once per encoder", () => {
  const { sets, variants } = createVariants(
    { db: {} as never, downloader: {} as never },
    ["qwen"],
    "qwen-4b",
    [],
  );

  expect(variants.map(({ name }) => name)).toEqual([
    "keyword",
    "graph",
    "graph_keyword",
    "graph_keyword_rerank",
    "ai_summary-qwen",
    "ai_summary_rerank-qwen",
  ]);
  expect(sets[1].map(({ name }) => name)).toContain("graph_keyword_rerank");
  expect(() =>
    createVariants({ db: {} as never, downloader: {} as never }, [], "unknown"),
  ).toThrow("RERANK_MODEL must be one of: qwen-4b, qwen-4b-q8");
});

test("reranks the first 20 of the AI summary approach", async () => {
  const match = vi.fn(async () => []);
  const [reranked] = createFusions(
    [{ ...approach("ai_summary"), matcher: { match } }],
    {} as never,
    "qwen-4b",
  );
  const state = {
    focus: { id: "e1", type: "diagnosis", label: "Asthma", date: "2024-01-01" },
    context: [],
  };

  expect(reranked?.name).toBe("ai_summary_rerank");
  await reranked?.matcher.match(state, { limit: 10 });
  expect(match).toHaveBeenCalledWith(state, { limit: 20 });
});

test("refuses an unknown name and lists the known ones", () => {
  expect(() => selectApproaches(approaches, ["bm25"])).toThrow(
    "Unknown approach bm25; choose from keyword, ai_summary, graph",
  );
});

test("names the variants of a run with CLASS_FILTER, whose matchers search only the patient's classes", async () => {
  const query = vi.fn(async (text: string, _values?: unknown[]) => ({
    rows: text.includes("unnest($1::text[]) AS class")
      ? [{ class: "prostate_cancer" }]
      : [],
  }));
  const variants = (classFilter: boolean) =>
    createVariants(
      { db: { query } as never, downloader: {} as never },
      ["qwen"],
      "",
      undefined,
      classFilter,
    );
  const names = variants(false).variants.map(({ name }) => name);
  const filtered = variants(true);
  expect(filtered.variants.map(({ name }) => name)).toEqual(
    names.map((name) => `${name}-classes`),
  );

  const state = {
    focus: {
      id: "e1",
      type: "diagnosis",
      label: "Prostatakarzinom",
      date: "2024-01-01",
    },
    context: [],
  };
  const search = async (classFilter: boolean) => {
    query.mockClear();
    const [matchers] = variants(classFilter).sets;
    await matchers
      .find(({ name }) => name === "graph_keyword")
      ?.matcher.match(state, { limit: 10 });
    return query.mock.calls
      .filter(([text]) => text.includes("d.expires_at IS NULL"))
      .map(([, values]) =>
        values?.some(
          (value) => JSON.stringify(value) === '["prostate_cancer"]',
        ),
      );
  };
  // keyword on metadata and on full texts, and graph
  expect(await search(true)).toEqual([true, true, true]);
  expect(await search(false)).toEqual([false, false, false]);
});
