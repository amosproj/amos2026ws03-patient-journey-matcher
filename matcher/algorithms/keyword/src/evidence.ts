import type { Queryable } from "@matcher/db";
import { focusAliases } from "./synonyms.ts";

// pg_textsearch returns negative scores, with the strongest match first.
export const metadataDistance = (query: string) =>
  `k.content <@> to_bm25query(${query}, 'keyword.documents_content_idx')`;
export const fullTextDistance = (query: string) =>
  `f.terms <@> to_bm25query(${query}, 'keyword.full_texts_terms_idx')`;

export interface KeywordQuery {
  focus: readonly string[];
  generic: readonly string[];
  context: readonly string[];
  focusWeight: number;
  /** The older health problems and medicines among `context`, counted `conditionWeight` times (#132). */
  conditions?: readonly string[];
  conditionWeight?: number;
}

export function keywordQueryTerms({
  focus,
  generic,
  context,
  focusWeight,
  conditions = [],
  conditionWeight = 1,
}: KeywordQuery): string[] {
  return [
    ...Array.from({ length: focusWeight }, () => focus).flat(),
    ...focusAliases(focus),
    ...generic,
    ...context,
    // `context` holds them once
    ...Array.from({ length: conditionWeight - 1 }, () => conditions).flat(),
  ];
}

/** Re-score just the selected source. The first probe is the original query. */
export async function keywordTermEvidence(
  db: Queryable,
  documentId: string,
  query: KeywordQuery,
) {
  // BM25 can count part of a multiword term that failed the whole-term check.
  const weighted = keywordQueryTerms(query);
  const terms = [...new Set(weighted)];
  const { rows } = await db.query<{
    ordinal: number;
    metadata: number;
    full_text: number | null;
  }>(
    `
      SELECT omitted.ordinal::int,
             CASE WHEN probe.text = '' THEN 0
                  ELSE -(${metadataDistance("probe.text")}) END AS metadata,
             CASE WHEN f.document_id IS NULL THEN NULL WHEN probe.text = '' THEN 0
                  ELSE -(${fullTextDistance("probe.text")}) END AS full_text
      FROM keyword.documents AS k
      LEFT JOIN keyword.full_texts AS f ON f.document_id = k.document_id AND f.status = 'indexed'
      CROSS JOIN unnest($3::text[]) WITH ORDINALITY AS omitted(term, ordinal)
      CROSS JOIN LATERAL (
        SELECT array_to_string(array_remove($2::text[], omitted.term), ' ') AS text
        OFFSET 0
      ) AS probe
      WHERE k.document_id = $1
      ORDER BY omitted.ordinal
    `,
    [documentId, weighted, [null, ...terms]],
  );
  const [baseline, ...probes] = rows;
  if (!baseline) return;

  const fraction = (before: number | null, after: number | null) =>
    before != null && before > 0 && after != null
      ? (before - after) / before
      : null;
  return probes.map(({ ordinal, metadata, full_text }) => ({
    term: terms[ordinal - 2],
    metadata: fraction(baseline.metadata, metadata),
    fullText: fraction(baseline.full_text, full_text),
  }));
}
