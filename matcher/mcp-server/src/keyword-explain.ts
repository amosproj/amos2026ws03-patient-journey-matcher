import { keywordTermEvidence } from "@matcher/approaches";
import type { Queryable } from "@matcher/db";
import { z } from "zod";

const terms = z.array(z.string().min(1).max(500)).max(512);
const requestSchema = z.object({
  source_id: z.string().min(1).max(500),
  query: z.object({
    focus: terms,
    generic: terms,
    context: terms,
    focusWeight: z.number().int().min(1).max(20),
  }),
  matched: terms,
});

export async function explainKeyword(db: Queryable, input: unknown) {
  const validated = requestSchema.safeParse(input);
  if (!validated.success)
    return { error: "The search is too large to measure individual terms." };

  const { source_id, query, matched } = validated.data;
  const evidence = await keywordTermEvidence(db, source_id, query, matched);
  return evidence
    ? { terms: evidence }
    : { error: "This source is no longer in the keyword index." };
}
