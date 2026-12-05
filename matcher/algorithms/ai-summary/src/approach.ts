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

export type { Model } from "./encoder.ts";
export {
  configuration,
  createEncoder,
  indexTable,
  parseModel,
  queryText,
} from "./encoder.ts";

class SemanticNotReady extends Error {
  readonly code = "NOT_AVAILABLE";
}

export { type AbstractGenerator, createAbstractGenerator } from "./abstract.ts";

/** Texts in one request to the encoder: the most its worker takes (scripts/semantic.py). */
const REQUEST_SIZE = 16;
/** Milliseconds between two lines of progress, whatever the speed of the encoder's device. */
const PROGRESS_MS = 10_000;

// Keep the debug comparison to the focus and three recent history entries.
const HISTORY_COMPARISONS = 3;

function cosine(a: number[], b: number[]): number {
  const dot = a.reduce((sum, value, index) => sum + value * b[index], 0);
  return Math.max(-1, Math.min(1, dot / (Math.hypot(...a) * Math.hypot(...b))));
}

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
  const table = indexTable(model);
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
        const ready = await db.query<{ ready: boolean }>(`
          SELECT to_regclass('ai_summary.ready') IS NOT NULL AS ready
        `);
        if (!ready.rows[0]?.ready)
          throw new SemanticNotReady(
            "Run make index-ai to build the semantic indexes.",
          );
        const indexed = await db.query(
          "SELECT 1 FROM ai_summary.ready WHERE index_table = $1",
          [table],
        );
        if (!indexed.rows.length)
          throw new SemanticNotReady(
            "Run make index-ai to build the semantic indexes.",
          );
        const started = performance.now();
        const [vector] = await encoder.encode(model, "query", [
          queryText(state),
        ]);
        const encoded = performance.now();
        // shortcut: an exact search that reads every vector, about 0.25 s per 100,000 documents;
        // add an HNSW index (with hnsw.iterative_scan, for the filters) before the VM corpus is served.
        // OFFSET 0 keeps the subquery apart, so the distance is computed once per row, not three times.
        const result = await db.query<{
          document_id: string;
          similarity: number;
          embedding?: number[];
        }>(
          `
          SELECT document_id, 1 - distance AS similarity${trace ? ", embedding::real[] AS embedding" : ""}
          FROM (
            SELECT i.document_id, i.embedding <=> $1::vector AS distance${trace ? ", i.embedding" : ""}
            FROM ${table} AS i JOIN public.documents AS d ON d.id = i.document_id
            WHERE i.embedding IS NOT NULL
              AND i.document_changed_at >= date_trunc('milliseconds', d.changed_at)
              AND (d.expires_at IS NULL OR d.expires_at > now())
              AND ($2::text[] IS NULL OR d.content_type = ANY($2))
            OFFSET 0
          ) AS scored
          WHERE distance < 1
          ORDER BY distance, document_id
          LIMIT $3
        `,
          [JSON.stringify(vector), options.contentTypes ?? null, options.limit],
        );
        trace?.("semantic", {
          ...modelSettings,
          encoder_ms: encoded - started,
          search_ms: performance.now() - encoded,
          hits: result.rows.length,
        });
        const best = result.rows[0]?.similarity ?? 1;
        if (trace && result.rows.length) {
          const events = [
            state.focus,
            ...state.context
              .toSorted((a, b) => b.date.localeCompare(a.date))
              .slice(0, HISTORY_COMPARISONS),
          ];
          // Compare against the same stored embeddings the ranking used.
          const variants = await encoder
            .encode(
              model,
              "query",
              events.map((event) => queryText(state, event)),
            )
            .catch(() => undefined);
          trace("semantic_hits", {
            available: variants !== undefined,
            historyCompared: events.length - 1,
            historyTotal: state.context.length,
            hits: result.rows.map(({ document_id, similarity, embedding }) => ({
              documentId: document_id,
              similarity,
              events:
                variants && embedding
                  ? events.map(({ id, label, date }, index) => ({
                      id,
                      label,
                      date,
                      focus: index === 0,
                      change: similarity - cosine(variants[index], embedding),
                    }))
                  : [],
            })),
          });
        }
        return result.rows.map((row) => ({
          documentId: row.document_id,
          score: Math.min(1, Math.max(0, row.similarity / best)),
          explanation: `Matched by ${modelSettings.repository} using cosine similarity ${row.similarity.toFixed(3)} between the journey and source metadata.`,
        }));
      },
    },
  };
}
