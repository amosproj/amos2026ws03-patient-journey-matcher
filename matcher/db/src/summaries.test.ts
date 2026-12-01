import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, test } from "vitest";
import { createSummaryStore } from "./summaries.ts";
import {
  createTestDatabase,
  type TestDatabase,
  testDatabaseUrl,
} from "./testing.ts";

const url = testDatabaseUrl();
describe.skipIf(!url)("persisted document summaries", () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createTestDatabase(url as string);
    await database.pool.query(`
      INSERT INTO documents (id, source, native_id, content_type, title, summary, canonical_url, retrieved_at)
      VALUES ('pubmed:1', 'pubmed', '1', 'journal_article', 'Title', 'Source abstract', 'https://example.com', now())
    `);
    return () => database.drop();
  });

  test("keeps summaries across store instances, separates inputs and models, and preserves source metadata", async () => {
    const first = createSummaryStore(database.pool);
    await first.put("pubmed:1", "input1", "gemma-v1", "Generated text");
    await first.put("pubmed:1", "input1", "gemma-v1", "Concurrent result");
    const restarted = createSummaryStore(database.pool);
    expect(await restarted.get("pubmed:1", "input1", "gemma-v1")).toBe(
      "Generated text",
    );
    expect(
      await restarted.get("pubmed:1", "input2", "gemma-v1"),
    ).toBeUndefined();
    expect(
      await restarted.get("pubmed:1", "input1", "gemma-v2"),
    ).toBeUndefined();
    const { rows } = await database.pool.query(
      "SELECT summary FROM documents WHERE id = 'pubmed:1'",
    );
    expect(rows[0].summary).toBe("Source abstract");
    await database.pool.query("DELETE FROM documents WHERE id = 'pubmed:1'");
    expect(
      await restarted.get("pubmed:1", "input1", "gemma-v1"),
    ).toBeUndefined();
  });

  test("upgrades the legacy cache without deleting existing summaries and can run twice", async () => {
    await database.pool.query(`
      ALTER TABLE document_summaries RENAME TO modern_summaries;
      CREATE TABLE document_summaries (
        document_id text PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
        summary text, provider text NOT NULL, model text NOT NULL,
        source_kind text, claim uuid NOT NULL, lease_until timestamptz NOT NULL,
        generated_at timestamptz
      );
      INSERT INTO documents (id, source, native_id, content_type, title, canonical_url, retrieved_at)
      VALUES ('pubmed:legacy', 'pubmed', 'legacy', 'journal_article', 'Title', 'https://example.com', now());
      INSERT INTO document_summaries (document_id, summary, provider, model, claim, lease_until)
      VALUES ('pubmed:legacy', 'Preserved legacy summary', 'local', 'previous-model', gen_random_uuid(), now());
    `);
    const sql = await readFile(
      new URL("../../../db/init/05-document-summaries.sql", import.meta.url),
      "utf8",
    );
    await database.pool.query(sql);
    await database.pool.query(sql);
    expect(
      (
        await database.pool.query(
          "SELECT summary FROM document_summaries_legacy",
        )
      ).rows[0].summary,
    ).toBe("Preserved legacy summary");
    const store = createSummaryStore(database.pool);
    await store.put("pubmed:legacy", "source-hash", "gemma", "Current summary");
    expect(await store.get("pubmed:legacy", "source-hash", "gemma")).toBe(
      "Current summary",
    );
  });
});
