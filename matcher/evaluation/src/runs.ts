import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

// Only the fields the evaluation needs from a match_journey result.
const matchResultSchema = z.object({
  algorithm: z.string(),
  results: z.array(
    z.object({ rank: z.number().int().min(1), source_id: z.string() }),
  ),
});

/**
 * The ranked source_ids of a run folder, which holds one match_journey result per point as
 * `<point id>.json`. A point without a file is left out.
 */
export async function loadRun(directory: string, pointIds: readonly string[]) {
  const run = new Map<string, string[]>();
  for (const id of pointIds) {
    const text = await readFile(
      path.join(directory, `${id}.json`),
      "utf8",
    ).catch(() => undefined);
    if (text === undefined) continue;
    const { results } = matchResultSchema.parse(JSON.parse(text));
    run.set(
      id,
      results.toSorted((a, b) => a.rank - b.rank).map((r) => r.source_id),
    );
  }
  return run;
}
