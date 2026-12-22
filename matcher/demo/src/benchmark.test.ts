import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { readBenchmark } from "./benchmark.ts";

const folder = fileURLToPath(
  new URL("../../../research/approach-comparison/", import.meta.url),
);
const FILES = [
  "comparison.json",
  "latency-benchmark_v1.json",
  "latency-patient_journey_matcher.json",
];
let copy: string | undefined;

afterEach(async () => {
  if (copy) await rm(copy, { recursive: true });
  copy = undefined;
});

/** A copy of the comparison with `file` changed by `change`. */
// biome-ignore lint/suspicious/noExplicitAny: the test changes what it knows to be there
async function changed(file: string, change: (data: any) => void) {
  const to = await mkdtemp(join(tmpdir(), "benchmark-"));
  copy = to;
  await Promise.all(
    FILES.map((name) => cp(join(folder, name), join(to, name))),
  );
  const data = JSON.parse(await readFile(join(copy, file), "utf8"));
  change(data);
  await writeFile(join(copy, file), JSON.stringify(data));
  return to;
}

test("every approach of the page, the best ranking first", async () => {
  const benchmark = await readBenchmark(folder);
  expect(benchmark).toMatchObject({
    journeys: 19,
    points: 37,
    judges: 3,
    rankedOn: 10_000,
    timedOn: 790_029,
    isClearlyBest: true,
  });
  expect(benchmark.approaches.map(({ algorithm }) => algorithm)).toEqual([
    "ai_summary_rerank",
    "graph_keyword_rerank",
    "ai_summary",
    "graph_keyword",
    "keyword",
    "graph",
  ]);
  expect(benchmark.approaches[0]).toEqual({
    algorithm: "ai_summary_rerank",
    quality: 0.694151,
    seconds: expect.closeTo(4.064, 3),
  });
});

test("a lead that one judge alone does not confirm is not clear", async () => {
  const one = await changed("comparison.json", ({ pairs }) => {
    pairs[0].judge["gemini-4-neon"].q = 0.2;
  });
  expect((await readBenchmark(one)).isClearlyBest).toBe(false);
});

test("an approach without a response time is left out", async () => {
  const untimed = await changed(
    "latency-patient_journey_matcher.json",
    ({ variants }) => {
      delete variants.graph;
    },
  );
  const { approaches } = await readBenchmark(untimed);
  expect(approaches.map(({ algorithm }) => algorithm)).not.toContain("graph");
  expect(approaches).toHaveLength(5);
});
