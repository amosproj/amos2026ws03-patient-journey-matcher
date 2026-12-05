import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Benchmark } from "./benchmark.ts";

// The grades of one judge of the benchmark's jury alone. Such a file can cover sources the jury
// never saw, so a variant that came after the jury can still be compared: by this one judge, or
// by the rule of the jury once all three of its judges have such a file
// (research/approach-comparison.md).

/** What a judge marks at a source before it grades it (benchmark/v1/judge-prompt.md). */
export const judgeFlags = [
  "wrong_disease_or_population",
  "wrong_phase_or_setting",
  "lab_only",
  "insufficient",
] as const;

type Vote = { grade: number; flags: readonly string[] };

/**
 * A vote that breaks a rule of the scale: a grade above 0 for a source the judge itself flagged
 * as about another disease, or above 1 for lab research or a vague abstract.
 */
export function breaksScale({ grade, flags }: Vote): boolean {
  return (
    (flags.includes("wrong_disease_or_population") && grade > 0) ||
    ((flags.includes("lab_only") || flags.includes("insufficient")) &&
      grade > 1)
  );
}

/**
 * The rule of the jury: three votes within one grade of each other, none of them breaking the
 * scale, give their median. Any other three go to the fourth judge: undefined.
 */
export function juryGrade(votes: readonly Vote[]): number | undefined {
  const sorted = votes.map(({ grade }) => grade).sort((a, b) => a - b);
  return sorted.length === 3 &&
    sorted[2] - sorted[0] <= 1 &&
    !votes.some(breaksScale)
    ? sorted[1]
    : undefined;
}

const share = z.number().min(0).max(1);

const votesSchema = z.object({
  version: z.literal(1),
  benchmark: z.literal("v1"),
  // The judge as the benchmark names it in the votes of its judgments.
  judge: z.string().min(1),
  about: z.string().min(1),
  // How far these grades agree with the votes the same judge gave in the jury, written with them.
  agreement: z.object({
    pairs: z.number().int(),
    same_grade: share,
    within_one_grade: share,
    weighted_kappa: z.number().min(-1).max(1),
  }),
  points: z.record(
    z.string().min(1),
    z.array(
      z.object({
        source_id: z.string().min(1),
        grade: z.number().int().min(0).max(3),
        // In the file the flags the judge set, in one string.
        flags: z
          .string()
          .transform((flags) => flags.split(" ").filter(Boolean))
          .pipe(z.array(z.enum(judgeFlags))),
        // The phrase of the title or abstract that the judge relied on.
        evidence: z.string(),
      }),
    ),
  ),
});

export type Votes = z.output<typeof votesSchema>;

export async function loadVotes(file: URL | string): Promise<Votes> {
  return votesSchema.parse(JSON.parse(await readFile(file, "utf8")));
}

/**
 * The points of the benchmark with the sources and grades of this judge in place of the jury's.
 * With `juryFirst`, a source the judge also graded in the jury keeps the vote it gave there: the
 * check whether a result depends on the judge having graded the pool again.
 */
export function gradedBy(
  { points }: Pick<Benchmark, "points">,
  votes: Votes,
  juryFirst = false,
) {
  return {
    points: points.map((point) => {
      const inJury = new Map(
        point.judgments.map((j) => [j.source_id, j.votes[votes.judge]]),
      );
      return {
        ...point,
        judgments: (votes.points[point.id] ?? []).map((vote, index) => {
          const grade =
            (juryFirst ? inJury.get(vote.source_id) : undefined) ?? vote.grade;
          return {
            source_id: vote.source_id,
            grade,
            votes: { [votes.judge]: grade },
            flags: vote.flags,
            rank: index + 1,
          };
        }),
      };
    }),
  };
}

const rulingsSchema = z.object({
  version: z.literal(1),
  benchmark: z.literal("v1"),
  about: z.string().min(1),
  // Per point, what the fourth judge decided for a source the three judges disputed.
  points: z.record(
    z.string().min(1),
    z.array(
      z.object({
        source_id: z.string().min(1),
        grade: z.number().int().min(0).max(3),
        adjudicator: z.string().min(1),
        reason: z.string().min(1),
      }),
    ),
  ),
});

export type Rulings = z.output<typeof rulingsSchema>;

export async function loadRulings(file: URL | string): Promise<Rulings> {
  return rulingsSchema.parse(JSON.parse(await readFile(file, "utf8")));
}

/**
 * The sources of each point that the jury never saw and its judges graded later, with the vote
 * of each judge in the order of `files`. A source that only some of them graded is an error.
 */
export function laterVotes(
  { points, agreement }: Pick<Benchmark, "points" | "agreement">,
  files: readonly Votes[],
) {
  const judges = files.map(({ judge }) => judge);
  if (
    files.length !== 3 ||
    new Set(judges).size !== 3 ||
    judges.some((judge) => agreement && !agreement.judges.includes(judge))
  )
    throw new Error(
      "The later grades of the jury need one votes file of each of its three judges",
    );
  return points.map((point) => {
    const pooled = new Set(point.judgments.map(({ source_id }) => source_id));
    const later = new Map<string, Votes["points"][string]>();
    for (const file of files) {
      for (const vote of file.points[point.id] ?? []) {
        if (pooled.has(vote.source_id)) continue;
        later.set(vote.source_id, [...(later.get(vote.source_id) ?? []), vote]);
      }
    }
    return {
      point,
      sources: [...later]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([source_id, votes]) => {
          if (votes.length !== 3)
            throw new Error(
              `${point.id}/${source_id} has the votes of ${votes.length} of the three judges`,
            );
          return { source_id, votes, grade: juryGrade(votes) };
        }),
    };
  });
}

/**
 * The points of the benchmark with, after the jury's own judgments, one judgment for every
 * source its three judges graded later: by the rule of the jury, or where they dispute it by
 * the ruling of the fourth judge. The jury's judgments stay as they are, whatever the judges
 * said about those sources later. A disputed source without a ruling is an error.
 */
export function withLaterGrades(
  benchmark: Pick<Benchmark, "points" | "agreement">,
  files: readonly Votes[],
  rulings?: Rulings,
) {
  const judges = files.map(({ judge }) => judge);
  return {
    points: laterVotes(benchmark, files).map(({ point, sources }) => {
      const ruled = new Map(
        (rulings?.points[point.id] ?? []).map((r) => [r.source_id, r]),
      );
      const added = sources.map(({ source_id, votes, grade }, index) => {
        const ruling = ruled.get(source_id);
        if (grade === undefined && ruling === undefined)
          throw new Error(
            `${point.id}/${source_id} is disputed and has no ruling of the fourth judge`,
          );
        return {
          source_id,
          grade: grade ?? (ruling?.grade as number),
          votes: Object.fromEntries(
            judges.map((judge, i) => [judge, votes[i].grade]),
          ),
          ...(grade === undefined
            ? {
                adjudicated: true as const,
                adjudicator: ruling?.adjudicator,
                reason: ruling?.reason,
              }
            : {}),
          rank: point.judgments.length + index + 1,
        };
      });
      return { ...point, judgments: [...point.judgments, ...added] };
    }),
  };
}
