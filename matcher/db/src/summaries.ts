import type { Queryable } from "./documents.ts";

export interface SummaryStore {
  get(
    documentId: string,
    inputHash: string,
    generator: string,
  ): Promise<string | undefined>;
  put(
    documentId: string,
    inputHash: string,
    generator: string,
    summary: string,
  ): Promise<void>;
}

export function createSummaryStore(db: Queryable): SummaryStore {
  return {
    async get(documentId, inputHash, generator) {
      const { rows } = await db.query<{ summary: string }>(
        `SELECT summary FROM document_summaries
         WHERE document_id = $1 AND input_hash = $2 AND generator = $3`,
        [documentId, inputHash, generator],
      );
      return rows[0]?.summary;
    },
    async put(documentId, inputHash, generator, summary) {
      await db.query(
        `INSERT INTO document_summaries (document_id, input_hash, generator, summary)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [documentId, inputHash, generator, summary],
      );
    },
  };
}
