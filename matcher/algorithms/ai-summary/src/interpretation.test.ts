import type { Encoder } from "@matcher/models";
import { expect, test, vi } from "vitest";
import {
  embeddingBatch,
  exactShapley,
  metadataPassages,
  project,
} from "./interpretation.ts";

test("batches unique texts by encoder mode and reuses them within the request", async () => {
  const encode = vi.fn(async (_model, _mode, texts: string[]) =>
    texts.map((text) => [Number(text)]),
  );
  const batch = embeddingBatch({ encode }, "qwen");
  const texts = Array.from({ length: 18 }, (_, index) => String(index));
  expect(await batch("query", [...texts, "0"])).toHaveLength(19);
  expect(encode.mock.calls.map((call) => call[2].length)).toEqual([16, 2]);
  expect(await batch("query", ["17", "0"])).toEqual([[17], [0]]);
  expect(encode).toHaveBeenCalledTimes(2);
  await batch("document", ["0"]);
  expect(encode).toHaveBeenCalledTimes(3);
});

test("reports newly completed items in input order, including cached and repeated texts", async () => {
  const encode: Encoder["encode"] = async (_model, _mode, texts, report) => {
    const vectors = texts.map((text) => [Number(text)]);
    vectors.forEach((vector, index) => {
      report?.([vector], index);
    });
    return vectors;
  };
  const batch = embeddingBatch({ encode }, "qwen");
  await batch("query", ["0"]);
  const report = vi.fn();
  expect(await batch("query", ["0", "1", "1", "2"], report)).toEqual([
    [0],
    [1],
    [1],
    [2],
  ]);
  expect(report.mock.calls).toEqual([
    [[[0]], 0],
    [[[1], [1]], 1],
    [[[2]], 3],
  ]);
});

test("splits a two-feature interaction equally and reconstructs the baseline difference", () => {
  const values = [-0.5, 0, 0.1, 0.8];
  const result = exactShapley(values);
  expect(result[0]).toBeCloseTo(0.6);
  expect(result[1]).toBeCloseTo(0.7);
  expect(result[0] + result[1]).toBeCloseTo(values[3] - values[0]);
});

test("PCA recovers known variance and yields zero coordinates on identical vectors", () => {
  expect(
    project([
      [1, 2],
      [1, 2],
    ]).points,
  ).toEqual([
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ]);
  const result = project([
    [4, 0],
    [-4, 0],
    [0, 2],
    [0, -2],
  ]);
  expect(result.variance[0]).toBeCloseTo(0.8);
  expect(result.variance[1]).toBeCloseTo(0.2);
  expect(Math.abs(result.points[0].x - result.points[1].x)).toBeCloseTo(8);
});

test("index spans refer to the unchanged metadata, including Unicode and paragraph breaks", () => {
  const { source, passages } = metadataPassages({
    title: "Test 🧪",
    summary: "First. Second!\nThird.",
    subjects: [],
  });
  expect(passages.map(({ start, end }) => source.slice(start, end))).toEqual([
    "Test 🧪",
    "First.",
    "Second!",
    "Third.",
  ]);
});

test("the sentence chart can inspect beyond the first five abstract sentences", () => {
  const resource = {
    title: "Test",
    summary: "First. Second. Third. Fourth. Fifth. Sixth.",
    subjects: [],
  };
  expect(metadataPassages(resource).passages.at(-1)?.text).toBe("Fifth.");
  expect(metadataPassages(resource, Infinity).passages.at(-1)).toMatchObject({
    kind: "abstract",
    text: "Sixth.",
  });
});
