import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { MatchResult } from "@matcher/mcp-server/contract";

type Algorithm = MatchResult["algorithm"];

/** What the page shows of the comparison of the approaches. */
export interface Benchmark {
  journeys: number;
  points: number;
  judges: number;
  /** The documents of the snapshot that the ranking was measured on. */
  rankedOn: number;
  /** The documents of the database that the response time was measured on. */
  timedOn: number;
  /** The best ranking first. */
  approaches: {
    algorithm: Algorithm;
    /** nDCG@10 with the fixed divisor: 1 would be ten sources of grade 3. */
    quality: number;
    /** The median response time on the database of `timedOn`. */
    seconds: number;
  }[];
  /** Whether the first is ahead of every other beyond chance, for the jury and for each judge. */
  isClearlyBest: boolean;
}

/** The variant of the comparison that each approach runs as with the default settings. */
const VARIANTS: Record<Algorithm, string | undefined> = {
  keyword: "keyword",
  graph: "graph",
  graph_keyword: "graph_keyword",
  graph_keyword_rerank: "graph_keyword_rerank",
  ai_summary: "ai_summary-qwen",
  ai_summary_rerank: "ai_summary_rerank-qwen",
};
/** A corrected p-value below this is beyond chance (research/benchmarking-metrics.md). */
const CHANCE = 0.05;

interface Difference {
  difference: number;
  /** The p-value, corrected for the number of comparisons. */
  q: number;
}

interface Comparison {
  points: number;
  journeys: number;
  judges: string[];
  variants: { name: string; all: { ndcg_10_fixed: number } }[];
  pairs: {
    a: string;
    b: string;
    ndcg_10_fixed: Difference;
    judge: Record<string, Difference | undefined>;
  }[];
}

interface Latency {
  variants: Record<
    string,
    { p50_ms: number; conditions: { documents: number } } | undefined
  >;
}

/**
 * Reads the comparison of the approaches in `research/approach-comparison/`, again on every
 * call, so a new run shows without a restart. An approach without both measurements is left out.
 */
export async function readBenchmark(folder: string): Promise<Benchmark> {
  const read = async (file: string) =>
    JSON.parse(await readFile(join(folder, file), "utf8"));
  const [comparison, snapshot, full]: [Comparison, Latency, Latency] =
    await Promise.all([
      read("comparison.json"),
      read("latency-benchmark_v1.json"),
      read("latency-patient_journey_matcher.json"),
    ]);
  const quality = new Map(
    comparison.variants.map(({ name, all }) => [name, all.ndcg_10_fixed]),
  );
  const approaches = Object.entries(VARIANTS)
    .flatMap(([algorithm, variant]) => {
      if (!variant) return [];
      const score = quality.get(variant);
      const time = full.variants[variant];
      if (score === undefined || !time) return [];
      return [
        {
          algorithm: algorithm as Algorithm,
          variant,
          quality: score,
          seconds: time.p50_ms / 1000,
        },
      ];
    })
    .sort((a, b) => b.quality - a.quality);

  /** Whether `first` is ahead of `other` beyond chance, for the jury and each judge alone. */
  const isAhead = (first: string, other: string) => {
    const pair = comparison.pairs.find(
      ({ a, b }) =>
        (a === first && b === other) || (a === other && b === first),
    );
    if (!pair) return false;
    const sign = pair.a === first ? 1 : -1;
    return [
      pair.ndcg_10_fixed,
      ...comparison.judges.map((j) => pair.judge[j]),
    ].every((test) => test && sign * test.difference > 0 && test.q < CHANCE);
  };
  const [best, ...rest] = approaches;
  const documents = (latency: Latency) =>
    Object.values(latency.variants)[0]?.conditions.documents ?? 0;

  return {
    journeys: comparison.journeys,
    points: comparison.points,
    judges: comparison.judges.length,
    rankedOn: documents(snapshot),
    timedOn: documents(full),
    approaches: approaches.map(({ algorithm, quality, seconds }) => ({
      algorithm,
      quality,
      seconds,
    })),
    isClearlyBest:
      best !== undefined &&
      rest.every(({ variant }) => isAhead(best.variant, variant)),
  };
}
