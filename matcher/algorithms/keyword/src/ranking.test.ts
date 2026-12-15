import { expect, test, vi } from "vitest";
import { createKeywordMatcher } from "./matcher.ts";

test("proximity can promote a runner-up before the limit while preserving keyword relevance", async () => {
  const rows = [
    { id: "a", title: "PSA", summary: "Radical prostatectomy" },
    { id: "b", title: "PSA after radical prostatectomy", summary: null },
  ].map((row) => ({
    ...row,
    has_full_text: false,
    metadata_terms: ["psa", "radical prostatectomy"],
    full_text_terms: [],
  }));
  const trace = vi.fn();
  const run = (tuning?: Record<string, number>, limit = 2) => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows });
    return createKeywordMatcher({ query }).match(
      {
        focus: {
          id: "e1",
          label: "PSA nach RPE",
          type: "lab",
          date: "2026-01-01",
        },
        context: [],
      },
      { limit, tuning, trace },
    );
  };
  const baseline = await run();
  expect(baseline[0].documentId).toBe("a");
  expect(await run({ proximityWeight: 0 })).toEqual(baseline);
  expect(await run({ proximityWeight: 0.15, proximityWindow: 1 })).toEqual(
    baseline,
  );
  const tuning = { proximityWeight: 0.15 };
  const hits = await run(tuning);
  expect(hits[1].score).toBeCloseTo(1 / (baseline[1].score + 0.15 * 0.9));
  trace.mockClear();
  expect(await run(tuning, 1)).toEqual([{ ...baseline[1], score: 1 }]);
  expect(trace).toHaveBeenCalledWith("candidates", [
    expect.objectContaining({ id: "b", keywordRank: 2 }),
    expect.objectContaining({ id: "a", keywordRank: 1 }),
  ]);
});

test("recent history can reorder results without excluding distant history", async () => {
  const event = (label: string, date: string) => ({
    id: label + date,
    label,
    date,
    type: "treatment",
  });
  const rows = ["olaparib", "enzalutamide", "psa"].map((term) => ({
    id: term,
    has_full_text: false,
    metadata_terms: [term],
    full_text_terms: [],
  }));
  const run = async (
    date: string,
    tuning?: Record<string, number>,
    limit = 3,
  ) => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows });
    return createKeywordMatcher({ query }).match(
      {
        focus: event("RPE", "2016-01-01"),
        context: [
          event("Enzalutamide", date),
          event("Olaparib", "2005-01-01"),
          event("Enzalutamide", "2004-01-01"),
          event("PSA", "2016-01-01"),
        ],
      },
      { limit, tuning },
    );
  };
  const recent = "2015-12-31";
  const baseline = await run(recent, { recencyWeight: 0 });
  expect(baseline[0].documentId).toBe("olaparib");
  const mild = await run(recent, { recencyWeight: 0.02 });
  expect(mild.map((hit) => hit.documentId)).toEqual([
    "enzalutamide",
    "olaparib",
    "psa",
  ]);
  const hits = await run(recent);
  expect(hits.map((hit) => hit.documentId)).toEqual([
    "enzalutamide",
    "psa",
    "olaparib",
  ]);
  expect(hits[2].score).toBeGreaterThan(0.8);
  expect(await run(recent, undefined, 1)).toEqual([hits[0]]);
  const year = await run("2015-01-01");
  expect(year.map((hit) => hit.documentId)).toEqual([
    "psa",
    "enzalutamide",
    "olaparib",
  ]);
  // One year earns 10%, the focus day earns 20%. Normalization cancels in the ratio.
  expect(year[1].score / year[0].score).toBeCloseTo(
    (63 / 62) * (1.1 / 1.2),
    10,
  );
});
