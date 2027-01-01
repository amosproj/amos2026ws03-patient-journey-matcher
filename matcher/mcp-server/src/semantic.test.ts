import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import {
  createSemanticApproach,
  createSemanticExplanation,
  indexTable,
} from "@matcher/ai-summary";
import { createApproaches, selectApproaches } from "@matcher/approaches";
import type { MatchOptions } from "@matcher/core";
import { createDocumentStore, type Queryable } from "@matcher/db";
import {
  createTestDatabase,
  type TestDatabase,
  testDatabaseUrl,
} from "@matcher/db/testing";
import { createDownloader } from "@matcher/download";
import {
  configuration,
  createEncoder,
  type Model,
  queryText,
  WorkerError,
} from "@matcher/models";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";
import { matchJourneyInputSchema, matchResultSchema } from "./contract.ts";
import { createMcpHttpServer } from "./http.ts";
import { createMatchService } from "./match.ts";
import { explainSemantic } from "./semantic-explain.ts";

const journey = {
  patient_id: "synthetic",
  as_of: "2026-02-01",
  events: [
    {
      id: "e1",
      type: "operation",
      label: "Prostatektomie",
      date: "2026-01-01",
    },
    {
      id: "e2",
      type: "followup",
      label: "Keine Metastasen",
      date: "2026-02-01",
      parameters: { psa: 0.01, bone_mets: false },
    },
    {
      id: "future",
      type: "therapy",
      label: "Future treatment",
      date: "2026-03-01",
    },
  ],
};
const vector = (axis: number) =>
  Array.from({ length: 1024 }, (_, i) => Number(i === axis));

/** An encoder worker on a free port of this machine that answers each request with `answer`. */
async function worker(
  answer: (
    body: { texts: string[]; mode: "query" | "document"; offsets?: boolean },
    path?: string,
  ) => unknown,
) {
  const server = createServer(async (request, response) => {
    const sent = await text(request);
    const answered = await answer(sent ? JSON.parse(sent) : {}, request.url);
    // no answer: HTTP 503, as from a worker that is not ready
    response.statusCode = answered === undefined ? 503 : 200;
    response.end(JSON.stringify(answered ?? null));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("keeps negative findings and numeric values in the focus before history", () => {
  const text = queryText({
    focus: journey.events[1],
    context: [journey.events[0]],
  });
  expect(text).toContain("Keine Metastasen");
  expect(text).toContain("bone_mets: false");
  expect(text).toContain("psa: 0.01");
  expect(text.indexOf("Keine Metastasen")).toBeLessThan(
    text.indexOf("Prostatektomie"),
  );
  expect(text).not.toContain("synthetic");
});

test("refuses malformed or unnormalized inference responses", async () => {
  let vectors: unknown;
  const answering = await worker(() => (vectors === null ? null : { vectors }));
  try {
    vectors = [[Number.NaN]];
    await expect(
      createEncoder(answering.url).encode("qwen", "query", ["test"]),
    ).rejects.toMatchObject({
      kind: "invalid",
      message: "Invalid embedding vector",
    });
    vectors = [];
    await expect(
      createEncoder(answering.url).encode("qwen", "query", ["test"]),
    ).rejects.toMatchObject({
      kind: "invalid",
      message: "Invalid embedding count",
    });
    vectors = null; // the whole answer is null
    await expect(
      createEncoder(answering.url).encode("qwen", "query", ["test"]),
    ).rejects.toMatchObject({ kind: "invalid" });
    vectors = [Array(1024).fill(0)];
    await expect(
      createEncoder(answering.url).encode("bge", "query", ["test"]),
    ).rejects.toThrow("Invalid embedding");
  } finally {
    await answering.close();
  }
});

test("sends only the start of a long text, and no half of a character pair", async () => {
  const sent: string[][] = [];
  const answering = await worker(({ texts }) => {
    sent.push(texts);
    return { vectors: texts.map(() => vector(0)) };
  });
  try {
    await createEncoder(answering.url).encode("qwen", "document", [
      "word ".repeat(120_000), // 600,000 characters: the worker refuses over 500,000
      `${"a".repeat(19_999)}\u{1F48A} and more`, // the cut lands inside the emoji
      "short",
    ]);
    expect(sent[0].map((text) => text.length)).toEqual([20_000, 20_000, 5]);
    expect(sent[0].every((text) => text.isWellFormed())).toBe(true);
  } finally {
    await answering.close();
  }
});

test.each([
  { device: "cpu", sizes: [4, 4, 4, 4] },
  { device: "mps", sizes: [4, 4, 4, 4] },
  { device: null, sizes: [4, 4, 4, 4] },
  { device: "cuda", sizes: [16] },
])(
  "batches long query requests for worker device $device",
  async ({ device, sizes }) => {
    const batches: string[][] = [];
    let healthChecks = 0;
    const answering = await worker(({ texts }, path) => {
      if (path === "/health") {
        healthChecks++;
        return device ? { device } : undefined;
      }
      batches.push(texts);
      return { vectors: texts.map((text) => vector(Number(text))) };
    });
    try {
      const texts = Array.from({ length: 16 }, (_, index) => String(index));
      const encoder = createEncoder(answering.url);
      expect(await encoder.encode("qwen", "query", texts)).toEqual(
        texts.map((text) => vector(Number(text))),
      );
      expect(batches.map(({ length }) => length)).toEqual(sizes);
      batches.length = 0;
      const report = vi.fn();
      await encoder.encode("qwen", "document", texts, report);
      expect(batches.map(({ length }) => length)).toEqual(sizes);
      expect(report.mock.calls.flatMap(([vectors]) => vectors)).toEqual(
        texts.map((text) => vector(Number(text))),
      );
      expect(healthChecks).toBe(device ? 1 : 2);
    } finally {
      await answering.close();
    }
  },
);

test("shares a health check per encoder and refreshes the device after expiry", async () => {
  let now = 0;
  let device = "cuda";
  let healthChecks = 0;
  const sizes: number[] = [];
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const answering = await worker(({ texts }, path) => {
    if (path === "/health") {
      healthChecks++;
      return { device };
    }
    sizes.push(texts.length);
    return { vectors: texts.map(() => vector(0)) };
  });
  try {
    const texts = Array<string>(8).fill("test");
    const encoder = createEncoder(answering.url);
    await encoder.encode("qwen", "query", ["test"]);
    await encoder.encode("qwen", "document", texts);
    expect(healthChecks).toBe(0);

    sizes.length = 0;
    await Promise.all([
      encoder.encode("qwen", "query", texts),
      encoder.encode("qwen", "query", texts),
    ]);
    expect(healthChecks).toBe(1);
    expect(sizes).toEqual([8, 8]);

    device = "cpu";
    now = 9_999;
    sizes.length = 0;
    await encoder.encode("qwen", "query", texts);
    await createEncoder(answering.url).encode("qwen", "query", texts);
    expect(healthChecks).toBe(2);
    expect(sizes).toEqual([8, 4, 4]);

    now = 10_000;
    sizes.length = 0;
    await encoder.encode("qwen", "query", texts);
    expect(healthChecks).toBe(3);
    expect(sizes).toEqual([4, 4]);
  } finally {
    clock.mockRestore();
    await answering.close();
  }
});

// The names of the indexes that exist: a change to what is hashed would leave them unused.
test("the index tables keep their names, whatever device the worker runs on", () => {
  expect(indexTable("qwen")).toBe("ai_summary.qwen_c090b2ac8c6c4a46");
  expect(indexTable("bge")).toBe("ai_summary.bge_7b089efd428f8771");
  expect(configuration("qwen")).not.toHaveProperty("device");
});

describe.skipIf(!testDatabaseUrl())(
  "semantic retrieval with PostgreSQL",
  () => {
    let database: TestDatabase;
    const encode = vi.fn(async (model: Model, mode: string, texts: string[]) =>
      texts.map((text) =>
        vector(
          mode === "query" ||
            (model === "qwen" ? text.includes("Alpha") : text.includes("Beta"))
            ? 0
            : 1,
        ),
      ),
    );
    beforeAll(async () => {
      database = await createTestDatabase(testDatabaseUrl() as string);
      await database.pool.query(`
      INSERT INTO documents (id, source, native_id, content_type, title, summary, canonical_url, retrieved_at)
      VALUES ('pubmed:a', 'pubmed', 'a', 'journal_article', 'Alpha', 'Original abstract.', 'https://example.org/a', now()),
             ('pubmed:b', 'pubmed', 'b', 'journal_article', 'Beta', NULL, 'https://example.org/b', now()),
             ('youtube:v', 'youtube', 'v', 'video', 'Alpha Beta', 'Video description', 'https://example.org/v', now())
    `);
      return () => database.drop();
    });

    test("indexes independently, returns original abstracts, filters before limit, and excludes future events", async () => {
      for (const model of ["qwen", "bge"] as const) {
        const approach = createSemanticApproach({
          db: database.pool,
          model,
          encoder: { encode },
        });
        const service = createMatchService(
          [approach],
          createDocumentStore(database.pool),
        );
        const request = matchJourneyInputSchema.parse({
          journey,
          algorithm: "ai_summary",
          content_types: ["journal_article"],
          limit: 1,
        });
        await expect(service.matchJourney(request)).rejects.toMatchObject({
          code: "NOT_AVAILABLE",
        });
        await approach.indexer.index(() => {});
        encode.mockClear();
        const result = matchResultSchema.parse(
          await service.matchJourney(request),
        );
        expect(result.degraded).toBe(false);
        expect(result.results[0]).toMatchObject({
          source_id: model === "qwen" ? "pubmed:a" : "pubmed:b",
          score: 1,
        });
        expect(result.results[0].summary).toBe(
          model === "qwen" ? "Original abstract." : undefined,
        );
        expect(encode.mock.calls[0][2][0]).not.toContain("Future treatment");
        await approach.indexer.index(() => {});
        expect(encode).toHaveBeenCalledTimes(1);
      }
    });

    test("filters by publication date; undated documents drop out", async () => {
      // known only to the month
      await database.pool.query(
        "UPDATE documents SET published_at = '2024-03-01', published_precision = 'month' WHERE id = 'pubmed:a'",
      );
      const { matcher } = createSemanticApproach({
        db: database.pool,
        model: "qwen",
        encoder: { encode },
      });
      const ids = async (options: Omit<MatchOptions, "limit">) =>
        (
          await matcher.match(
            { focus: journey.events[1], context: [] },
            { limit: 10, ...options },
          )
        ).map((hit) => hit.documentId);

      expect(await ids({})).toEqual(["pubmed:a", "youtube:v"]);
      expect(await ids({ publishedFrom: "2024-03-15" })).toEqual(["pubmed:a"]);
      expect(await ids({ publishedTo: "2024-02-29" })).toEqual([]);

      await database.pool.query(
        `INSERT INTO document_classes (document_id, class, probability, classifier)
         VALUES ('youtube:v', 'prostate_cancer', 0.9, 'test'), ('youtube:v', 'depression', 0.1, 'test')`,
      );
      expect(await ids({ classes: ["prostate_cancer", "depression"] })).toEqual(
        ["youtube:v"],
      );
      expect(await ids({ classes: ["gout"] })).toEqual([]);

      const answering = await worker(async ({ mode, offsets, texts }, path) =>
        path === "/health"
          ? undefined
          : offsets
            ? { visibleEnd: 5 }
            : { vectors: await encode("qwen", mode, texts) },
      );
      vi.stubEnv("SEMANTIC_URL", answering.url);
      try {
        const request = {
          journey,
          algorithm: "ai_summary",
          published_from: "2024-03-15",
          published_to: "2024-03-15",
        };
        expect(
          await explainSemantic(database.pool, "qwen", {
            request,
            source_id: "pubmed:a",
            sentences: true,
          }),
        ).toEqual({
          kind: "sentences",
          passages: [{ kind: "title", text: "Alpha", change: 1 }],
        });
        expect(
          await explainSemantic(database.pool, "qwen", {
            request,
            source_id: "pubmed:a",
            edits: [{ index: 0, label: "Edited focus" }],
          }),
        ).toMatchObject({
          kind: "comparison",
          rows: [
            { id: "pubmed:a", original: { rank: 1 }, modified: { rank: 1 } },
          ],
        });
        expect(
          await explainSemantic(database.pool, "qwen", {
            request,
            source_id: "youtube:v",
            sentences: true,
          }),
        ).toHaveProperty("error");
        expect(
          await explainSemantic(database.pool, "qwen", {
            request: {
              ...request,
              published_from: undefined,
              published_to: "2024-02-29",
            },
            source_id: "pubmed:a",
            sentences: true,
          }),
        ).toHaveProperty("error");

        // only youtube:v has the patient's class
        vi.stubEnv("CLASS_FILTER", "1");
        const [first, ...others] = journey.events;
        const explained = (source_id: string) =>
          explainSemantic(database.pool, "qwen", {
            request: {
              algorithm: "ai_summary",
              journey: {
                ...journey,
                events: [
                  { ...first, parameters: { icd_code: "C61" } },
                  ...others,
                ],
              },
            },
            source_id,
            sentences: true,
          });
        expect(await explained("youtube:v")).toHaveProperty("passages");
        expect(await explained("pubmed:a")).toHaveProperty("error");
      } finally {
        vi.unstubAllEnvs();
        await answering.close();
      }
    });

    test("both configured encoders accept the same request through MCP HTTP", async () => {
      for (const model of ["qwen", "bge"] as const) {
        const approach = createSemanticApproach({
          db: database.pool,
          model,
          encoder: { encode },
        });
        const server = createMcpHttpServer(
          createMatchService([approach], createDocumentStore(database.pool)),
        );
        await new Promise<void>((resolve) =>
          server.listen(0, "127.0.0.1", resolve),
        );
        const address = server.address() as { port: number };
        const client = new Client({ name: "semantic-test", version: "1" });
        try {
          await client.connect(
            new StreamableHTTPClientTransport(
              new URL(`http://127.0.0.1:${address.port}/mcp`),
            ),
          );
          const result = await client.callTool({
            name: "match_journey",
            arguments: {
              journey,
              algorithm: "ai_summary",
              content_types: ["journal_article"],
              limit: 1,
            },
          });
          expect(
            matchResultSchema.parse(result.structuredContent).results[0]
              .source_id,
          ).toBe(model === "qwen" ? "pubmed:a" : "pubmed:b");
        } finally {
          await client.close();
          await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          );
        }
      }
    });

    test("measures each event against the stored hit and preserves semantic ranks", async () => {
      const encodeQuery = vi.fn(
        async (_model: Model, mode: string, texts: string[]) =>
          texts.map((text) =>
            text.includes(mode === "query" ? "Keine Metastasen" : "Alpha")
              ? vector(0)
              : vector(1),
          ),
      );
      const approach = createSemanticApproach({
        db: database.pool,
        model: "qwen",
        encoder: { encode: encodeQuery },
      });
      const state = { focus: journey.events[1], context: [journey.events[0]] };
      await approach.indexer.index(() => {});
      encodeQuery.mockClear();
      const ordinary = await approach.matcher.match(state, { limit: 1 });
      expect(encodeQuery).toHaveBeenCalledTimes(1);
      encodeQuery.mockClear();
      const trace = vi.fn();
      expect(await approach.matcher.match(state, { limit: 1, trace })).toEqual(
        ordinary,
      );
      expect(encodeQuery).toHaveBeenCalledTimes(1);
      expect(trace).toHaveBeenCalledWith("semantic_hits", [
        {
          documentId: ordinary[0].documentId,
          rank: 1,
          similarity: 1,
          score: 1,
        },
      ]);
      const diagnose = createSemanticExplanation(database.pool, "qwen", {
        encode: encodeQuery,
        visibleDocumentEnd: async () => 5,
      });
      const input = {
        state,
        documentId: ordinary[0].documentId,
        searchOptions: { limit: 1 },
      };
      expect(await diagnose(input)).toMatchObject({
        model: { result: { rank: 1, score: 1, similarity: 1 } },
        events: [
          { id: "e2", change: 1 },
          { id: "e1", change: 0 },
        ],
        heatmap: [
          [1, 0],
          [0, 1],
        ],
        passages: [
          { label: "Title", inWindow: "full", change: 1 },
          { label: "Abstract 1", inWindow: "outside", change: null },
        ],
      });
      encodeQuery.mockClear();
      const onProgress = vi.fn();
      expect(await diagnose({ ...input, sentences: true, onProgress })).toEqual(
        {
          kind: "sentences",
          passages: [{ kind: "title", text: "Alpha", change: 1 }],
        },
      );
      expect(onProgress).toHaveBeenLastCalledWith({
        stage: "sentences",
        completed: 1,
        total: 1,
        passages: [{ kind: "title", text: "Alpha", change: 1 }],
      });
      expect(
        encodeQuery.mock.calls.map(([, mode, texts]) => [mode, texts.length]),
      ).toEqual([
        ["query", 1],
        ["document", 1],
        ["document", 1],
      ]);
      expect(await diagnose({ ...input, experiment: true })).toMatchObject({
        baseline: 0,
        full: 1,
        events: [{ value: 1 }, { value: 0 }],
      });
      expect(
        await diagnose({
          ...input,
          variant: { focus: state.context[0], context: [] },
        }),
      ).toMatchObject({
        kind: "comparison",
        rows: [
          { id: "pubmed:a", original: { rank: 1 }, modifiedSimilarity: 0 },
          { id: "pubmed:b", modified: { rank: 1, similarity: 1 } },
        ],
      });
    });

    test("updates changed rows and cascades document deletion", async () => {
      const approach = createSemanticApproach({
        db: database.pool,
        model: "qwen",
        encoder: { encode },
      });
      await database.pool.query(
        "UPDATE documents SET title = 'Beta', changed_at = now() WHERE id = 'pubmed:a'",
      );
      await approach.indexer.index(() => {});
      const rows = await database.pool.query(
        `SELECT embedding::text FROM ${indexTable("qwen")} WHERE document_id = 'pubmed:a'`,
      );
      expect(JSON.parse(rows.rows[0].embedding)[1]).toBe(1);
      await database.pool.query("DELETE FROM documents WHERE id = 'pubmed:a'");
      const remaining = await database.pool.query(
        `SELECT 1 FROM ${indexTable("qwen")} WHERE document_id = 'pubmed:a'`,
      );
      expect(remaining.rows).toEqual([]);
    });

    test("expired documents are excluded even before physical deletion", async () => {
      await database.pool.query(
        "UPDATE documents SET expires_at = now() - interval '1 day' WHERE id = 'youtube:v'",
      );
      const approach = createSemanticApproach({
        db: database.pool,
        model: "qwen",
        encoder: { encode },
      });
      expect(
        await approach.matcher.match(
          { focus: journey.events[1], context: [] },
          { limit: 10 },
        ),
      ).toEqual([]);
    });

    test("a ready index answers with the results of keyword during an inference outage", async () => {
      await database.pool.query(
        "INSERT INTO documents (id, source, native_id, content_type, title, canonical_url, retrieved_at) VALUES ('pubmed:olaparib', 'pubmed', 'olaparib', 'journal_article', 'Olaparib', 'https://example.org', now())",
      );
      onTestFinished(async () => {
        await database.pool.query(
          "DELETE FROM documents WHERE id = 'pubmed:olaparib'",
        );
      });
      const [keyword] = selectApproaches(
        createApproaches({ db: database.pool, downloader: createDownloader() }),
        ["keyword"],
      );
      await keyword.indexer.index(() => {});
      const approach = createSemanticApproach({
        db: database.pool,
        model: "qwen",
        encoder: {
          encode: async () => {
            throw new WorkerError("private input must not escape", "http", 500);
          },
        },
      });
      const service = createMatchService(
        [approach, keyword],
        createDocumentStore(database.pool),
      );
      const result = await service.matchJourney(
        matchJourneyInputSchema.parse({
          journey: {
            ...journey,
            events: [{ ...journey.events[1], label: "Olaparib" }],
          },
          algorithm: "ai_summary",
        }),
      );
      expect(result).toMatchObject({
        algorithm: "keyword",
        degraded: true,
        degraded_reason:
          "The encoder failed with HTTP 500; these are the results of keyword.",
      });
      expect(result.results.map((hit) => hit.source_id)).toEqual([
        "pubmed:olaparib",
      ]);
      expect(JSON.stringify(result)).not.toContain("private input");
    });

    test("resumes committed batches after an encoder failure", async () => {
      // One more than a request holds: the first request is stored, the second fails.
      for (let index = 0; index < 17; index++) {
        await database.pool.query(
          "INSERT INTO documents (id, source, native_id, content_type, title, canonical_url, retrieved_at) VALUES ($1, 'pubmed', $2, 'journal_article', 'Alpha', 'https://example.org', now())",
          [`pubmed:resume${index}`, `resume${index}`],
        );
      }
      await database.pool.query(
        "DELETE FROM ai_summary.ready WHERE index_table = $1",
        [indexTable("qwen")],
      );
      let calls = 0;
      const failing = createSemanticApproach({
        db: database.pool,
        model: "qwen",
        encoder: {
          encode: async (_model, _mode, texts) => {
            calls++;
            if (calls === 2) throw new Error("temporary inference failure");
            return texts.map(() => vector(0));
          },
        },
      });
      await expect(failing.indexer.index(() => {})).rejects.toThrow(
        "temporary inference failure",
      );
      const partial = await database.pool.query(
        `SELECT document_id FROM ${indexTable("qwen")} WHERE document_id LIKE 'pubmed:resume%'`,
      );
      expect(partial.rows).toHaveLength(16);
      await expect(
        failing.matcher.match(
          { focus: journey.events[1], context: [] },
          { limit: 10 },
        ),
      ).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
      encode.mockClear();
      await createSemanticApproach({
        db: database.pool,
        model: "qwen",
        encoder: { encode },
      }).indexer.index(() => {});
      expect(encode).toHaveBeenCalledTimes(1);
      expect(encode.mock.calls[0][2]).toHaveLength(1);
      const complete = await database.pool.query(
        `SELECT document_id FROM ${indexTable("qwen")} WHERE document_id LIKE 'pubmed:resume%'`,
      );
      expect(complete.rows).toHaveLength(17);
    });

    test("asks for the next documents per batch, and the encoder for 16 texts at most", async () => {
      for (let index = 0; index < 35; index++) {
        await database.pool.query(
          "INSERT INTO documents (id, source, native_id, content_type, title, canonical_url, retrieved_at) VALUES ($1, 'pubmed', $2, 'journal_article', 'Alpha', 'https://example.org', now())",
          [`pubmed:batch${index}`, `batch${index}`],
        );
      }
      let lookups = 0;
      const db: Queryable = {
        query(text, values) {
          // The query of `documentsToIndex`, which reads all of `documents`.
          if (text.includes("LEFT JOIN")) lookups++;
          return database.pool.query(text, values);
        },
      };
      const requests: number[] = [];
      await createSemanticApproach({
        db,
        model: "qwen",
        encoder: {
          encode: async (_model, _mode, texts) => {
            requests.push(texts.length);
            return texts.map(() => vector(0));
          },
        },
      }).indexer.index(() => {});
      expect(requests).toEqual([16, 16, 3]);
      expect(lookups).toBe(2); // the 35 documents, then none
      const stored = await database.pool.query(
        `SELECT 1 FROM ${indexTable("qwen")} WHERE document_id LIKE 'pubmed:batch%' AND embedding IS NOT NULL`,
      );
      expect(stored.rows).toHaveLength(35);
    });

    // `DELETE FROM transcripts` is the documented way to have the audio read again.
    test("keeps indexing when deleted transcripts move the version of a document back", async () => {
      const db = database.pool;
      await db.query(`
        INSERT INTO documents (id, source, native_id, content_type, title, canonical_url, retrieved_at, changed_at)
        VALUES ('podcast:1', 'podcast', '1', 'podcast_episode', 'Alpha', 'https://example.org', now(), now() - interval '2 days');
        INSERT INTO transcripts (document_id, url, status, text, model, read_at)
        VALUES ('podcast:1', 'https://example.org/a.mp3', 'ok', 'Text.', 'tiny', now() - interval '1 day')`);
      const index = () =>
        createSemanticApproach({
          db,
          model: "qwen",
          encoder: { encode },
        }).indexer.index(() => {});
      await index();
      await db.query("DELETE FROM transcripts");
      await index();
      const { rows } = await db.query(
        `SELECT i.document_changed_at = date_trunc('milliseconds', d.changed_at) AS current
         FROM ${indexTable("qwen")} AS i JOIN documents AS d ON d.id = i.document_id
         WHERE d.id = 'podcast:1'`,
      );
      expect(rows).toEqual([{ current: true }]);
    });

    test("does not store a document with the version it had before it changed", async () => {
      await database.pool.query(
        "UPDATE documents SET title = 'Alpha', changed_at = now() WHERE id = 'pubmed:b'",
      );
      const stored: (number | null)[] = [];
      const db: Queryable = {
        async query(text, values) {
          const result = await database.pool.query(text, values);
          // The statement that stores the vectors of one request.
          if (text.includes("unnest(")) stored.push(result.rowCount);
          return result;
        },
      };
      await createSemanticApproach({
        db,
        model: "qwen",
        encoder: {
          encode: async (_model, _mode, texts) => {
            // The document changes while its first version is encoded; a second later, so that
            // the two versions differ in milliseconds on any machine.
            if (stored.length === 0) {
              await database.pool.query(
                "UPDATE documents SET title = 'Beta', changed_at = now() + interval '1 second' WHERE id = 'pubmed:b'",
              );
            }
            return texts.map(() => vector(0));
          },
        },
      }).indexer.index(() => {});
      // Not with the version read first: it is passed again and stored with the new one.
      expect(stored).toEqual([0, 1]);
    });
  },
);
