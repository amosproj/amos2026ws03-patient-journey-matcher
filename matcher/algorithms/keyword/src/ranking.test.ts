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
