import { performance } from "node:perf_hooks";
import type { Approach } from "@matcher/core";
import {
  indexChangedDocuments,
  metadataText,
  type Queryable,
} from "@matcher/db";
import {
  configuration,
  createEncoder,
  type Encoder,
  indexTable,
  type Model,
  queryText,
} from "./encoder.ts";
import { createSemanticSearch } from "./search.ts";

export { type AbstractGenerator, createAbstractGenerator } from "./abstract.ts";
export type { Model } from "./encoder.ts";
export {
  configuration,
  createEncoder,
  indexTable,
  parseModel,
  queryText,
} from "./encoder.ts";
export {
  createSemanticExplanation,
  type SemanticProgress,
} from "./explanation.ts";
export {
  createRerankedMatcher,
  createReranker,
  parseRerankModel,
  type Reranker,
  type RerankModel,
} from "./reranker.ts";

/** Texts in one request to the encoder: the most its worker takes (scripts/semantic.py). */
const REQUEST_SIZE = 16;
/** Milliseconds between two lines of progress, whatever the speed of the encoder's device. */
const PROGRESS_MS = 10_000;

export function createSemanticApproach({
  db,
  model,
  indexModels = [model],
  encoder = createEncoder(),
}: {
  db: Queryable;
  model: Model;
  indexModels?: readonly Model[];
  encoder?: Encoder;
}): Approach {
  const search = createSemanticSearch(db, model);
  const modelSettings = configuration(model);
  return {
    name: "ai_summary",
    indexer: {
      async index(log) {
        for (const indexedModel of indexModels) {
          const model = indexedModel;
          const table = indexTable(model);
          const { dimensions } = configuration(model);
          await db.query(`
          SELECT pg_advisory_xact_lock(hashtext('ai_summary_schema'));
          CREATE SCHEMA IF NOT EXISTS ai_summary;
          CREATE TABLE IF NOT EXISTS ai_summary.ready (
            index_table text PRIMARY KEY
          );
          CREATE TABLE IF NOT EXISTS ${table} (
            document_id text PRIMARY KEY REFERENCES public.documents(id) ON DELETE CASCADE,
            document_changed_at timestamptz NOT NULL,
            embedding vector(${dimensions})
          );
        `);
          let processed = 0;
          let reported = performance.now();
          log(`${model}: indexing metadata`);
          // Finding the next documents reads all of `documents`, so they come in the large default
          // batches. The encoder takes fewer texts at once: each request is stored on its own.
          const count = await indexChangedDocuments(
            db,
            table,
            async (batch) => {
              for (let start = 0; start < batch.length; start += REQUEST_SIZE) {
                const documents = batch.slice(start, start + REQUEST_SIZE);
                const texts = documents.map(metadataText);
                const inputs = texts.filter((text) => text.trim().length > 0);
                const vectors = inputs.length
                  ? await encoder.encode(model, "document", inputs)
                  : [];
                let position = 0;
                const values = texts.map((text) =>
                  text.trim() ? JSON.stringify(vectors[position++]) : null,
                );
                // One statement commits a request atomically. A document that changed since it was
                // read is not written and comes back. An older version replaces the row: deleted
                // transcripts move the version of a document back.
                await db.query(
                  `
            INSERT INTO ${table} (document_id, document_changed_at, embedding)
            SELECT batch.id, changed, vector::vector FROM
              unnest($1::text[], $2::timestamptz[], $3::text[]) AS batch(id, changed, vector)
            JOIN public.documents AS d ON d.id = batch.id
              AND date_trunc('milliseconds', d.changed_at) <= batch.changed
            ON CONFLICT (document_id) DO UPDATE SET
              document_changed_at = excluded.document_changed_at,
              embedding = excluded.embedding
          `,
                  [
                    documents.map((d) => d.id),
                    documents.map((d) => d.changed_at),
                    values,
                  ],
                );
                processed += documents.length;
                if (performance.now() - reported >= PROGRESS_MS) {
                  reported = performance.now();
                  log(`${model}: ${processed} records processed`);
                }
              }
            },
          );
          await db.query(
            "INSERT INTO ai_summary.ready VALUES ($1) ON CONFLICT DO NOTHING",
            [table],
          );
          log(`${model}: ${count} new or changed metadata records indexed`);
        }
      },
    },
    matcher: {
      async match(state, options) {
        const { trace } = options;
        await search.ready();
        const started = performance.now();
        const [vector] = await encoder.encode(model, "query", [
          queryText(state),
        ]);
        const encoded = performance.now();
        const rows = await search.rank(vector, options, state);
        trace?.("semantic", {
          ...modelSettings,
          encoder_ms: encoded - started,
          search_ms: performance.now() - encoded,
          hits: rows.length,
        });
        trace?.("semantic_hits", rows);
        return rows.map(({ documentId, score, similarity }) => ({
          documentId,
          score,
          explanation: `Matched by ${modelSettings.repository} using cosine similarity ${similarity.toFixed(3)} between the journey and source metadata.`,
        }));
      },
    },
  };
}
