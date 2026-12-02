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

  test("keeps one summary per document across store instances, separates inputs and models, and preserves source metadata", async () => {
    const first = createSummaryStore(database.pool);
    await first.put("pubmed:1", "input1", "gemma-v1", "Generated text");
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
    // The summary of another input or model replaces the row: no older version is left behind.
    await restarted.put("pubmed:1", "input2", "gemma-v2", "Newer text");
    expect(await restarted.get("pubmed:1", "input2", "gemma-v2")).toBe(
      "Newer text",
    );
    expect(
      await restarted.get("pubmed:1", "input1", "gemma-v1"),
    ).toBeUndefined();
    const { rows } = await database.pool.query(
      `SELECT summary, (SELECT count(*)::int FROM document_summaries) AS stored
       FROM documents WHERE id = 'pubmed:1'`,
    );
    expect(rows[0]).toEqual({ summary: "Source abstract", stored: 1 });
    await database.pool.query("DELETE FROM documents WHERE id = 'pubmed:1'");
    expect(
      await restarted.get("pubmed:1", "input2", "gemma-v2"),
    ).toBeUndefined();
  });
});
