import { expect, test } from "vitest";
import { weightedKappa } from "./agreement.ts";
import { loadBenchmark } from "./benchmark.ts";
import { compare } from "./compare.ts";
import {
  breaksScale,
  gradedBy,
  juryGrade,
  loadRulings,
  loadVotes,
  type Votes,
  withLaterGrades,
} from "./votes.ts";

const benchmark = await loadBenchmark();
const votes = await loadVotes(
  new URL("../benchmark/v1/votes-claude-opus-5-5.json", import.meta.url),
);
// The votes files of all three judges of the jury, checked alike.
const files = await Promise.all(
  (benchmark.agreement?.judges ?? []).map((judge) =>
    loadVotes(new URL(`../benchmark/v1/votes-${judge}.json`, import.meta.url)),
  ),
);

test("a judge's votes take the place of the jury's grades", () => {
  const [point] = benchmark.points;
  const own: Votes = {
    ...votes,
    judge: "judge",
    points: {
      [point.id]: [
        { source_id: "pubmed:1", grade: 3, flags: [], evidence: "a" },
        { source_id: "pubmed:2", grade: 0, flags: ["lab_only"], evidence: "b" },
      ],
    },
  };
  const graded = gradedBy({ points: [point] }, own);
  expect(graded.points[0].judgments).toEqual([
    {
      source_id: "pubmed:1",
      grade: 3,
      votes: { judge: 3 },
      flags: [],
      rank: 1,
    },
    {
      source_id: "pubmed:2",
      grade: 0,
      votes: { judge: 0 },
      flags: ["lab_only"],
      rank: 2,
    },
  ]);
  const result = compare(
    graded,
    new Map([["both", new Map([[point.id, ["pubmed:2", "pubmed:1"]]])]]),
  );
  expect(result.judges).toEqual(["judge"]);
  expect(result.variants[0].flags).toEqual({ lab_only: 1 });
  expect(result.variants[0].all.judged_10).toBe(1);
});

test("with the jury first, a source the judge graded in the jury keeps that vote", () => {
  const [point] = benchmark.points;
  const [known] = point.judgments;
  const other = (known.votes[votes.judge] + 1) % 4;
  const again: Votes = {
    ...votes,
    points: {
      [point.id]: [
        { source_id: known.source_id, grade: other, flags: [], evidence: "a" },
        { source_id: "pubmed:new", grade: 2, flags: [], evidence: "b" },
      ],
    },
  };
  const grades = (juryFirst: boolean) =>
    gradedBy({ points: [point] }, again, juryFirst).points[0].judgments.map(
      ({ grade }) => grade,
    );
  expect(grades(false)).toEqual([other, 2]);
  expect(grades(true)).toEqual([known.votes[votes.judge], 2]);
});

test.each(files)(
  "the votes file of $judge names a judge of the jury and grades no source twice for a point",
  (file) => {
    expect(benchmark.agreement?.judges).toContain(file.judge);
    const ids = benchmark.points.map(({ id }) => id);
    expect(Object.keys(file.points).sort()).toEqual([...ids].sort());
    for (const list of Object.values(file.points)) {
      const sources = list.map(({ source_id }) => source_id);
      expect(new Set(sources).size).toBe(sources.length);
    }
  },
);

test.each(files)(
  "the votes file of $judge grades every source the jury graded, so every pooled variant can be scored",
  (file) => {
    for (const { id, judgments } of benchmark.points) {
      const graded = new Set(file.points[id].map(({ source_id }) => source_id));
      expect(judgments.filter((j) => !graded.has(j.source_id))).toEqual([]);
    }
  },
);

test.each(files)(
  "the agreement in the votes file of $judge follows from its grades and its votes in the jury",
  (file) => {
    const again: [number, number][] = benchmark.points.flatMap(
      ({ id, judgments }) => {
        const now = new Map(file.points[id].map((v) => [v.source_id, v.grade]));
        return judgments.map(
          (j) =>
            [now.get(j.source_id) as number, j.votes[file.judge]] as [
              number,
              number,
            ],
        );
      },
    );
    const share = (keep: (pair: [number, number]) => boolean) =>
      again.filter(keep).length / again.length;
    expect(file.agreement.pairs).toBe(again.length);
    expect(file.agreement.same_grade).toBeCloseTo(share(([a, b]) => a === b));
    expect(file.agreement.within_one_grade).toBeCloseTo(
      share(([a, b]) => Math.abs(a - b) <= 1),
    );
    expect(file.agreement.weighted_kappa).toBeCloseTo(
      weightedKappa(
        again.map(([a]) => a),
        again.map(([, b]) => b),
      ),
    );
    // Under the lowest kappa between two judges of the jury it would not count as the same judge.
    expect(file.agreement.weighted_kappa).toBeGreaterThanOrEqual(0.88);
  },
);

test("every source the jury never saw has the votes of all three judges, and a disputed one a ruling", async () => {
  const rulings = await loadRulings(
    new URL("../benchmark/v1/rulings.json", import.meta.url),
  );
  // Throws for a source without the vote of a judge, or a disputed one without a ruling.
  const { points } = withLaterGrades(benchmark, files, rulings);
  const later = points.flatMap(({ judgments }, index) =>
    judgments.slice(benchmark.points[index].judgments.length),
  );
  // Each ruling decides one disputed source: none is left over.
  expect(later.filter((judgment) => "adjudicated" in judgment)).toHaveLength(
    Object.values(rulings.points).flat().length,
  );
});

test("the rule of the jury gives the median of three votes within one grade, else no grade", () => {
  const vote = (grade: number, ...flags: string[]) => ({ grade, flags });
  expect(juryGrade([vote(2), vote(3), vote(2)])).toBe(2);
  expect(juryGrade([vote(0), vote(0), vote(1)])).toBe(0);
  // Two grades apart.
  expect(juryGrade([vote(1), vote(3), vote(2)])).toBeUndefined();
  // Within one grade, but one vote breaks the scale.
  expect(
    juryGrade([vote(1), vote(1, "wrong_disease_or_population"), vote(0)]),
  ).toBeUndefined();
  expect(juryGrade([vote(2, "lab_only"), vote(2), vote(2)])).toBeUndefined();
  expect(juryGrade([vote(2), vote(2)])).toBeUndefined();
  expect(breaksScale(vote(1, "insufficient"))).toBe(false);
  expect(breaksScale(vote(2, "insufficient"))).toBe(true);
  expect(breaksScale(vote(0, "wrong_disease_or_population"))).toBe(false);
});

// One votes file per judge of the jury for the first point: what each says about one source of
// the pool and about sources the jury never saw.
const [first] = benchmark.points;
const [pooled] = first.judgments;
const judges = benchmark.agreement?.judges ?? [];
const file = (judge: string, grades: Record<string, number>): Votes => ({
  ...votes,
  judge,
  points: {
    [first.id]: Object.entries(grades).map(([source_id, grade]) => ({
      source_id,
      grade,
      flags: [],
      evidence: "a phrase",
    })),
  },
});
const other = (pooled.grade + 2) % 4;

test("a source the jury never saw gets its grade by the rule of the jury, and the pool keeps its judgments", () => {
  // All three now grade the pooled source two grades away from the jury's grade.
  const files = judges.map((judge, i) =>
    file(judge, { [pooled.source_id]: other, "pubmed:new": [2, 3, 2][i] }),
  );
  const [point] = withLaterGrades(
    { ...benchmark, points: [first] },
    files,
  ).points;
  expect(point.judgments.slice(0, first.judgments.length)).toEqual(
    first.judgments,
  );
  expect(point.judgments.slice(first.judgments.length)).toEqual([
    {
      source_id: "pubmed:new",
      grade: 2,
      votes: Object.fromEntries(
        judges.map((judge, i) => [judge, [2, 3, 2][i]]),
      ),
      rank: first.judgments.length + 1,
    },
  ]);
});

test("a disputed later source needs the ruling of the fourth judge", () => {
  const files = judges.map((judge, i) =>
    file(judge, { "pubmed:disputed": [0, 2, 3][i] }),
  );
  const one = { ...benchmark, points: [first] };
  expect(() => withLaterGrades(one, files)).toThrow(/disputed/);
  const rulings = {
    version: 1 as const,
    benchmark: "v1" as const,
    about: "test",
    points: {
      [first.id]: [
        {
          source_id: "pubmed:disputed",
          grade: 3,
          adjudicator: judges[0],
          reason: "The rule that decides.",
        },
      ],
    },
  };
  const [point] = withLaterGrades(one, files, rulings).points;
  expect(point.judgments.at(-1)).toEqual({
    source_id: "pubmed:disputed",
    grade: 3,
    votes: Object.fromEntries(judges.map((judge, i) => [judge, [0, 2, 3][i]])),
    adjudicated: true,
    adjudicator: judges[0],
    reason: "The rule that decides.",
    rank: first.judgments.length + 1,
  });
});

test("later grades need all three judges of the jury for every source", () => {
  const one = { ...benchmark, points: [first] };
  const full = judges.map((judge) => file(judge, { "pubmed:new": 1 }));
  expect(() => withLaterGrades(one, full.slice(0, 2))).toThrow(/three judges/);
  expect(() =>
    withLaterGrades(one, [full[0], full[1], { ...full[2], judge: "another" }]),
  ).toThrow(/three judges/);
  expect(() =>
    withLaterGrades(one, [full[0], full[1], { ...full[2], judge: judges[0] }]),
  ).toThrow(/three judges/);
  // The third judge did not grade the source.
  expect(() =>
    withLaterGrades(one, [full[0], full[1], file(judges[2], {})]),
  ).toThrow(/2 of the three judges/);
});

test("with the votes of one judge for all three, the benchmark keeps every judgment and gains the later sources", () => {
  const files = judges.map((judge) => ({ ...votes, judge }));
  const result = withLaterGrades(benchmark, files);
  let added = 0;
  for (const [index, point] of result.points.entries()) {
    const jury = benchmark.points[index].judgments;
    expect(point.judgments.slice(0, jury.length)).toEqual(jury);
    added += point.judgments.length - jury.length;
    expect(new Set(point.judgments.map((j) => j.source_id)).size).toBe(
      point.judgments.length,
    );
  }
  const graded = Object.values(votes.points).reduce((n, l) => n + l.length, 0);
  const pool = benchmark.points.reduce((n, p) => n + p.judgments.length, 0);
  expect(added).toBe(graded - pool);
});
