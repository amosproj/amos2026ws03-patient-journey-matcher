import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Benchmark } from "./benchmark.ts";

// The grades of one judge of the benchmark's jury alone. Such a file can cover sources the jury
// never saw, so a variant that came after the jury can still be compared, by this one judge
// (research/approach-comparison.md).

/** What a judge marks at a source before it grades it (benchmark/v1/judge-prompt.md). */
export const judgeFlags = [
  "wrong_disease_or_population",
  "wrong_phase_or_setting",
  "lab_only",
  "insufficient",
] as const;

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
