import type { MatchOptions } from "@matcher/core";
import type { DocumentRow, Queryable } from "@matcher/db";
import { indexTable, type Model } from "./encoder.ts";

export type SearchOptions = Pick<MatchOptions, "contentTypes" | "limit">;
type Resource = Pick<DocumentRow, "id" | "title" | "summary" | "subjects"> & {
  similarity: number;
  embedding: number[];
};

class SemanticNotReady extends Error {
  readonly code = "NOT_AVAILABLE";
}

export function createSemanticSearch(db: Queryable, model: Model) {
  const table = indexTable(model);
  const eligible = `
    i.embedding IS NOT NULL
    AND i.document_changed_at >= date_trunc('milliseconds', d.changed_at)
    AND (d.expires_at IS NULL OR d.expires_at > now())
    AND ($2::text[] IS NULL OR d.content_type = ANY($2))
  `;
  return {
    async ready() {
      const schema = await db.query<{ ready: boolean }>(
        "SELECT to_regclass('ai_summary.ready') IS NOT NULL AS ready",
      );
      const indexed =
        schema.rows[0]?.ready &&
        (
          await db.query(
            "SELECT 1 FROM ai_summary.ready WHERE index_table = $1",
            [table],
          )
        ).rows.length;
      if (!indexed)
        throw new SemanticNotReady(
          "Run make index-ai to build the semantic indexes.",
        );
    },
    async rank(vector: number[], { limit, contentTypes }: SearchOptions) {
      const { rows } = await db.query<{
        document_id: string;
        similarity: number;
      }>(
        `
        SELECT document_id, 1 - distance AS similarity
        FROM (
          SELECT i.document_id, i.embedding <=> $1::vector AS distance
          FROM ${table} AS i JOIN public.documents AS d ON d.id = i.document_id
          WHERE ${eligible}
          OFFSET 0
        ) AS scored
        WHERE distance < 1
        ORDER BY distance, document_id
        LIMIT $3
      `,
        [JSON.stringify(vector), contentTypes ?? null, limit],
      );
      const best = rows[0]?.similarity ?? 1;
      return rows.map(({ document_id, similarity }, index) => ({
        documentId: document_id,
        rank: index + 1,
        similarity,
        score: Math.min(1, Math.max(0, similarity / best)),
      }));
    },
    async resources(
      vector: number[],
      ids: string[],
      contentTypes: SearchOptions["contentTypes"],
    ) {
      const { rows } = await db.query<Resource>(
        `
        SELECT d.id, d.title, d.summary, d.subjects, i.embedding::real[] AS embedding,
               1 - (i.embedding <=> $1::vector) AS similarity
        FROM ${table} AS i JOIN public.documents AS d ON d.id = i.document_id
        WHERE ${eligible} AND d.id = ANY($3::text[])
      `,
        [JSON.stringify(vector), contentTypes ?? null, ids],
      );
      return rows;
    },
  };
}
