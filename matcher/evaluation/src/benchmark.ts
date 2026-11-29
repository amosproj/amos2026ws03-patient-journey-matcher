import { readFile } from "node:fs/promises";
import { z } from "zod";

// The benchmark is a superset of judgments.json: loadGrades() reads it as it is.
export const diseaseAreas = [
  "oncology_prostate",
  "oncology_other",
  "cardiology",
  "diabetes_metabolic",
  "neurology",
  "mental_health",
  "pulmonology",
  "autoimmune",
  "infections",
] as const;

const diseaseAreaSchema = z.enum(diseaseAreas);

const edgeCaseSchema = z.enum([
  "comorbidity",
  "revised_diagnosis",
  "short_journey",
  "long_history_old_event",
  "adverse_event_switch",
  "negation_trap",
  "cross_disease_drug",
  "rare_disease",
  "suspected_unconfirmed",
]);

const benchmarkPointSchema = z.object({
  id: z.string().regex(/^bench-[a-z-]+-e\d{2}$/),
  journey: z.string().regex(/^Bench-[A-Za-z-]+$/),
  as_of: z.iso.date(),
  focus_event_id: z.string().regex(/^e\d{2}$/),
  focus: z.string().min(1),
  context: z.array(z.object({ event_id: z.string(), why: z.string() })),
  // What a source must be about, written before any matcher ran.
  intent: z.string().min(1),
  split: z.enum(["dev", "holdout"]),
  disease_area: diseaseAreaSchema,
  secondary_areas: z.array(diseaseAreaSchema).default([]),
  edge_cases: z.array(edgeCaseSchema).default([]),
  // Ordered by the expected ranking: grade, then mean vote (scripts/benchmark-jury.mjs).
  judgments: z.array(
    z.object({
      source_id: z.string().min(1),
      title: z.string().optional(),
      grade: z.number().int().min(0).max(3),
      votes: z.record(z.string(), z.number().int().min(0).max(3)),
      // Set where the fourth judge decided, with its model and the deciding rule.
      adjudicated: z.literal(true).optional(),
      adjudicator: z.string().optional(),
      reason: z.string().optional(),
      rank: z.number().int().min(1),
    }),
  ),
});

const coefficientSchema = z.number().min(-1).max(1);

const benchmarkSchema = z.object({
  version: z.literal(1),
  benchmark: z.literal("v1"),
  about: z.string().min(1),
  scale: z.record(z.enum(["0", "1", "2", "3"]), z.string()),
  points: z.array(benchmarkPointSchema).min(1),
  // How far the three judges agreed, written with the grades.
  agreement: z
    .object({
      pairs: z.number().int(),
      judges: z.array(z.string()).length(3),
      all_three_equal: z.number().min(0).max(1),
      adjudicated: z.number().int(),
      krippendorff_alpha_ordinal: coefficientSchema,
      weighted_kappa: z.array(
        z.object({ judges: z.string(), kappa: coefficientSchema }),
      ),
    })
    .optional(),
});

export type Benchmark = z.output<typeof benchmarkSchema>;

export const benchmarkPath = new URL(
  "../benchmark/v1/benchmark.json",
  import.meta.url,
);

export async function loadBenchmark(
  file: URL | string = benchmarkPath,
): Promise<Benchmark> {
  return benchmarkSchema.parse(JSON.parse(await readFile(file, "utf8")));
}
