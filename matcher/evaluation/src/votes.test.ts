import { expect, test } from "vitest";
import { weightedKappa } from "./agreement.ts";
import { loadBenchmark } from "./benchmark.ts";
import { compare } from "./compare.ts";
import { gradedBy, loadVotes, type Votes } from "./votes.ts";

const benchmark = await loadBenchmark();
const votes = await loadVotes(
  new URL("../benchmark/v1/votes-claude-opus-5-5.json", import.meta.url),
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

test("the votes file names a judge of the jury and grades no source twice for a point", () => {
  expect(benchmark.agreement?.judges).toContain(votes.judge);
  const ids = benchmark.points.map(({ id }) => id);
  expect(Object.keys(votes.points).sort()).toEqual([...ids].sort());
  for (const list of Object.values(votes.points)) {
    const sources = list.map(({ source_id }) => source_id);
    expect(new Set(sources).size).toBe(sources.length);
  }
});

test("the votes file grades every source the jury graded, so every pooled variant can be scored", () => {
  for (const { id, judgments } of benchmark.points) {
    const graded = new Set(votes.points[id].map(({ source_id }) => source_id));
    expect(judgments.filter((j) => !graded.has(j.source_id))).toEqual([]);
  }
});

test("the agreement in the votes file follows from its grades and the judge's votes in the jury", () => {
  const again: [number, number][] = benchmark.points.flatMap(
    ({ id, judgments }) => {
      const now = new Map(votes.points[id].map((v) => [v.source_id, v.grade]));
      return judgments.map(
        (j) =>
          [now.get(j.source_id) as number, j.votes[votes.judge]] as [
            number,
            number,
          ],
      );
    },
  );
  const share = (keep: (pair: [number, number]) => boolean) =>
    again.filter(keep).length / again.length;
  expect(votes.agreement.pairs).toBe(again.length);
  expect(votes.agreement.same_grade).toBeCloseTo(share(([a, b]) => a === b));
  expect(votes.agreement.within_one_grade).toBeCloseTo(
    share(([a, b]) => Math.abs(a - b) <= 1),
  );
  expect(votes.agreement.weighted_kappa).toBeCloseTo(
    weightedKappa(
      again.map(([a]) => a),
      again.map(([, b]) => b),
    ),
  );
  // Under the lowest kappa between two judges of the jury it would not count as the same judge.
  expect(votes.agreement.weighted_kappa).toBeGreaterThanOrEqual(0.88);
});
