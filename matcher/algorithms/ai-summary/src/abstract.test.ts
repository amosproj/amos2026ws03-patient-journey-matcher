import { expect, test, vi } from "vitest";
import { createAbstractSelector } from "./abstract.ts";

test("selects representative sentences across the source in reading order within an abstract-length budget", async () => {
  const sentences = Array.from(
    { length: 60 },
    (_, i) =>
      `Sentence ${i} describes the population and its measurements at the follow-up visit.`,
  );
  const encode = vi.fn(async (_model, _mode, texts: string[]) =>
    texts.map((s) => (s === sentences[59] ? [1, 0] : [0.9, 0.1])),
  );
  const select = createAbstractSelector("bge", { encode });
  const result = await select(sentences.join(" "), AbortSignal.timeout(1000));
  const picked = sentences.filter((sentence) => result?.includes(sentence));
  expect(result).toBe(picked.join(" "));
  expect(result?.split(" ").length).toBeGreaterThanOrEqual(150);
  expect(result?.split(" ").length).toBeLessThanOrEqual(250);
  expect(picked).toContain(sentences[59]);
  expect(
    encode.mock.calls.every(
      ([model, mode, batch]) =>
        model === "bge" && mode === "document" && batch.length <= 4,
    ),
  ).toBe(true);
});

test("retains the stated objective and conclusion even when their embeddings are atypical", async () => {
  const middle = Array.from(
    { length: 35 },
    (_, i) => `Observation ${i} was recorded during follow-up.`,
  );
  const objective = "OBJECTIVE: We compared two recording methods.";
  const conclusion = "CONCLUSIONS: Missing follow-up limits this comparison.";
  middle.splice(3, 0, objective);
  middle.splice(32, 0, conclusion);
  const select = createAbstractSelector("qwen", {
    encode: async (_model, _mode, texts) =>
      texts.map((text) => (text.startsWith("Observation") ? [1, 0] : [0, 1])),
  });
  const summary = await select(middle.join(" "), AbortSignal.timeout(1000));
  expect(summary).toContain(objective);
  expect(summary).toContain(conclusion);
});
