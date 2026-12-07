import type { Benchmark } from "./benchmark.ts";
import { evaluate, type PointScore, type Run } from "./evaluate.ts";
import { benjaminiHochberg, signFlipTest } from "./significance.ts";

// Several matchers on the same benchmark, by the rule of research/benchmarking-metrics.md: the
// same points and grades for all, tests over journeys, and the scores with each judge's votes.

// A judgment may carry the flags of its judge: the jury's are not kept, those of a single judge
// are (votes.ts).
type Jury = Benchmark["points"][number];
type Point = Omit<Jury, "judgments"> & {
  judgments: (Pick<
    Jury["judgments"][number],
    "source_id" | "grade" | "votes"
  > & {
    flags?: readonly string[];
  })[];
};
export type Metric = Exclude<keyof PointScore, "point_id">;
export type Scores = Record<Metric, number> & { points: number };

const METRICS = [
  "ndcg_10_fixed",
  "ndcg_10",
  "precision_5",
  "off_target_10",
  "judged_10",
] as const satisfies readonly Metric[];

/** What a difference is tested on: the target and the two guards that come from grades. */
export const TESTED = [
  "ndcg_10_fixed",
  "precision_5",
  "off_target_10",
] as const satisfies readonly Metric[];

const mean = (values: readonly number[]) =>
  values.length === 0
    ? 0
    : values.reduce((sum, value) => sum + value, 0) / values.length;

const groupBy = <T>(items: readonly T[], keys: (item: T) => string[]) => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    for (const key of keys(item)) {
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
  }
  return groups;
};

/** The scores of a run at every point, graded by the jury or by one of its judges alone. */
function pointScores(points: readonly Point[], run: Run, judge?: string) {
  const graded = {
    points: points.map(({ id, judgments }) => ({
      id,
      judgments: judgments.flatMap(({ source_id, grade, votes }) => {
        const counted = judge === undefined ? grade : votes[judge];
        return counted === undefined ? [] : [{ source_id, grade: counted }];
      }),
    })),
  };
  return new Map(
    evaluate(graded, run).points.map((score) => [score.point_id, score]),
  );
}

export function compare(
  { points }: { points: readonly Point[] },
  runs: ReadonlyMap<string, Run>,
) {
  const names = [...runs.keys()];
  const judges = [
    ...new Set(
      points.flatMap((p) => p.judgments.flatMap((j) => Object.keys(j.votes))),
    ),
  ];
  const journeys = groupBy(points, (point) => [point.journey]);
  const first10 = (name: string, point: Point) =>
    (runs.get(name)?.get(point.id) ?? []).slice(0, 10);
  for (const name of names) {
    const missing = points.filter((point) => !runs.get(name)?.has(point.id));
    if (missing.length > 0) {
      throw new Error(
        `${name} has no result for ${missing.map(({ id }) => id).join(", ")}`,
      );
    }
  }

  const byJury = new Map(
    names.map((name) => [name, pointScores(points, runs.get(name) as Run)]),
  );
  const byJudge = new Map(
    judges.map((judge) => [
      judge,
      new Map(
        names.map((name) => [
          name,
          pointScores(points, runs.get(name) as Run, judge),
        ]),
      ),
    ]),
  );
  const scoresOf = (
    scores: ReadonlyMap<string, PointScore>,
    group: readonly Point[],
  ): Scores => ({
    points: group.length,
    ...(Object.fromEntries(
      METRICS.map((metric) => [
        metric,
        mean(group.map(({ id }) => scores.get(id)?.[metric] ?? 0)),
      ]),
    ) as Record<Metric, number>),
  });
  const grouped = (
    scores: ReadonlyMap<string, PointScore>,
    keys: (point: Point) => string[],
  ) =>
    Object.fromEntries(
      [...groupBy(points, keys)]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, group]) => [key, scoresOf(scores, group)]),
    );

  const variants = names.map((name) => {
    const scores = byJury.get(name) as Map<string, PointScore>;
    // The first 10 of every point with their grades; a source without one is null.
    const results = points.flatMap((point) => {
      const judged = new Map(
        point.judgments.map((judgment) => [judgment.source_id, judgment]),
      );
      return first10(name, point).map((source_id) => ({
        point,
        source_id,
        grade: judged.get(source_id)?.grade ?? null,
        flags: judged.get(source_id)?.flags ?? [],
      }));
    });
    const elsewhere = (point: Point, source_id: string) =>
      names.some(
        (other) => other !== name && first10(other, point).includes(source_id),
      );
    const alone = results.filter(
      ({ point, source_id }) => !elsewhere(point, source_id),
    );
    return {
      name,
      all: scoresOf(scores, points),
      split: grouped(scores, ({ split }) => [split]),
      disease_area: grouped(scores, ({ disease_area }) => [disease_area]),
      edge_case: grouped(scores, ({ edge_cases }) => edge_cases),
      judge: Object.fromEntries(
        judges.map((judge) => [
          judge,
          scoresOf(
            byJudge.get(judge)?.get(name) as Map<string, PointScore>,
            points,
          ),
        ]),
      ),
      /** Points without a result, and points without a source of grade 2 or 3 in the first 10. */
      empty: points.filter((point) => first10(name, point).length === 0).length,
      without_fit: points.filter(
        (point) =>
          !results.some((r) => r.point === point && (r.grade ?? 0) >= 2),
      ).length,
      /** How many of the first 10 have each grade, over all points. */
      grades: Object.fromEntries(
        [3, 2, 1, 0, null].map((grade) => [
          grade ?? "none",
          results.filter((r) => r.grade === grade).length,
        ]),
      ),
      /** The first 10 by data source: how many, and their mean grade. */
      sources: Object.fromEntries(
        [...groupBy(results, ({ source_id }) => [source_id.split(":")[0]])]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([source, found]) => [
            source,
            {
              results: found.length,
              mean_grade: mean(found.map(({ grade }) => grade ?? 0)),
            },
          ]),
      ),
      /** How many of the first 10 the judge flagged, by flag; empty where no flags are kept. */
      flags: Object.fromEntries(
        [...groupBy(results, ({ flags }) => [...flags])]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([flag, found]) => [flag, found.length]),
      ),
      /** Sources of grade 2 or 3, and of grade 3, that no other variant has in its first 10. */
      alone: {
        fitting: alone.filter(({ grade }) => (grade ?? 0) >= 2).length,
        grade_3: alone.filter(({ grade }) => grade === 3).length,
      },
      by_point: Object.fromEntries(scores),
    };
  });

  // A positive difference: the first variant scores higher.
  const difference = (
    scores: ReadonlyMap<string, ReadonlyMap<string, PointScore>>,
    [a, b]: readonly [string, string],
    metric: Metric,
    group: readonly Point[],
  ) =>
    mean(
      group.map(
        ({ id }) =>
          (scores.get(a)?.get(id)?.[metric] ?? 0) -
          (scores.get(b)?.get(id)?.[metric] ?? 0),
      ),
    );
  const pairsOf = names.flatMap((a, index) =>
    names.slice(index + 1).map((b) => [a, b] as const),
  );
  // One test per pair of variants over the journeys, corrected for the number of pairs.
  const tests = (
    scores: ReadonlyMap<string, ReadonlyMap<string, PointScore>>,
    metric: Metric,
  ) => {
    const perJourney = pairsOf.map((pair) =>
      [...journeys.values()].map((group) =>
        difference(scores, pair, metric, group),
      ),
    );
    const p = perJourney.map(signFlipTest);
    const q = benjaminiHochberg(p);
    return pairsOf.map((pair, index) => ({
      difference: difference(scores, pair, metric, points),
      p: p[index],
      q: q[index],
      journeys_higher: perJourney[index].filter((d) => d > 1e-9).length,
      journeys_lower: perJourney[index].filter((d) => d < -1e-9).length,
      split: Object.fromEntries(
        [...groupBy(points, ({ split }) => [split])]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([split, group]) => [
            split,
            difference(scores, pair, metric, group),
          ]),
      ),
    }));
  };
  const tested = TESTED.map((metric) => tests(byJury, metric));
  const perJudge = judges.map((judge) =>
    tests(
      byJudge.get(judge) as Map<string, Map<string, PointScore>>,
      "ndcg_10_fixed",
    ),
  );
  const pairs = pairsOf.map(([a, b], index) => ({
    a,
    b,
    ...(Object.fromEntries(
      TESTED.map((metric, m) => [metric, tested[m][index]]),
    ) as Record<(typeof TESTED)[number], (typeof tested)[number][number]>),
    /** The difference in `ndcg_10_fixed` with the votes of each judge alone. */
    judge: Object.fromEntries(
      judges.map((judge, j) => [judge, perJudge[j][index]]),
    ),
    /** How far the two first 10 overlap, from 0 to 1 (Jaccard), as the mean over the points. */
    overlap: mean(
      points.map((point) => {
        const [x, y] = [first10(a, point), first10(b, point)];
        const shared = x.filter((id) => y.includes(id)).length;
        const union = x.length + y.length - shared;
        return union === 0 ? 1 : shared / union;
      }),
    ),
  }));

  return {
    points: points.length,
    journeys: journeys.size,
    judges,
    variants,
    pairs,
  };
}
