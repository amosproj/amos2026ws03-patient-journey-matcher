import { keywordTermEvidence } from "@matcher/approaches";
import type { Queryable } from "@matcher/db";
import { z } from "zod";

const MAX_PROBES = 512;
const terms = z.array(z.string().min(1).max(500)).max(MAX_PROBES);
const requestSchema = z.object({
  source_id: z.string().min(1).max(500),
  query: z
    .object({
      focus: terms,
      generic: terms,
      context: terms,
      focusWeight: z.number().int().min(1).max(20),
      conditions: terms.optional(),
      conditionWeight: z.number().int().min(1).max(20).optional(),
    })
    .refine(
      ({ focus, generic, context }) =>
        new Set([...focus, ...generic, ...context]).size <= MAX_PROBES,
    ),
});

export async function explainKeyword(db: Queryable, input: unknown) {
  const validated = requestSchema.safeParse(input);
  if (!validated.success)
    return { error: "The search is too large to measure individual terms." };

  const { source_id, query } = validated.data;
  const evidence = await keywordTermEvidence(db, source_id, query);
  return evidence
    ? { terms: evidence }
    : { error: "This source is no longer in the keyword index." };
}
