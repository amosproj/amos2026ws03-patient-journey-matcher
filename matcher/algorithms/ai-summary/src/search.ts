import type { JourneyState, MatchOptions } from "@matcher/core";
import {
  type DocumentRow,
  publishedBetween,
  type Queryable,
} from "@matcher/db";
import { indexTable, type Model } from "./encoder.ts";
import { eventBonus } from "./recency.ts";

type SearchFilters = Pick<
  MatchOptions,
  "contentTypes" | "publishedFrom" | "publishedTo"
>;
export type SearchOptions = SearchFilters & Pick<MatchOptions, "limit">;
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
    AND ${publishedBetween(4, 5)}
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
    async rank(
      vector: number[],
      { limit, contentTypes, publishedFrom, publishedTo }: SearchOptions,
      state: JourneyState,
    ) {
      const bonus = state.context.length ? eventBonus(state) : undefined;
      // OFFSET 0 keeps the distance calculation in the subquery so it runs once per row.
      const { rows } = await db.query<
        Pick<DocumentRow, "title" | "subjects"> & {
          document_id: string;
          similarity: number;
        }
      >(
        `
        SELECT document_id, title, subjects, 1 - distance AS similarity
        FROM (
          SELECT i.document_id, d.title, d.subjects, i.embedding <=> $1::vector AS distance
          FROM ${table} AS i JOIN public.documents AS d ON d.id = i.document_id
          WHERE ${eligible}
          OFFSET 0
        ) AS scored
        WHERE distance < 1
        ORDER BY distance, document_id
        LIMIT $3
      `,
        [
          JSON.stringify(vector),
          contentTypes ?? null,
          // Apply recency before the requested limit, within the closest 100 candidates.
          bonus ? Math.max(limit, 100) : limit,
          publishedFrom ?? null,
          publishedTo ?? null,
        ],
      );
      const ranked = rows
        .map((row) => ({
          documentId: row.document_id,
          similarity: row.similarity,
          score: row.similarity * (1 + (bonus?.(row) ?? 0)),
        }))
        .sort((a, b) => b.score - a.score);
      const best = ranked[0]?.score ?? 1;
      return ranked.slice(0, limit).map((hit, index) => ({
        ...hit,
        rank: index + 1,
        score: hit.score / best,
      }));
    },
    async resources(
      vector: number[],
      ids: string[],
      { contentTypes, publishedFrom, publishedTo }: SearchFilters,
    ) {
      const { rows } = await db.query<Resource>(
        `
        SELECT d.id, d.title, d.summary, d.subjects, i.embedding::real[] AS embedding,
               1 - (i.embedding <=> $1::vector) AS similarity
        FROM ${table} AS i JOIN public.documents AS d ON d.id = i.document_id
        WHERE ${eligible} AND d.id = ANY($3::text[])
      `,
        [
          JSON.stringify(vector),
          contentTypes ?? null,
          ids,
          publishedFrom ?? null,
          publishedTo ?? null,
        ],
      );
      return rows;
    },
  };
}
