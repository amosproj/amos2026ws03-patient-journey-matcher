import type { Hit, Matcher } from "@matcher/core";
import type { DocumentRow, DocumentStore } from "@matcher/db";
import { expect, test, vi } from "vitest";
import { createMatchService } from "./match.ts";

const RETRIEVED = new Date("2026-11-01T12:00:00Z");

function document(id: string): DocumentRow {
  return {
    id,
    source: "pubmed",
    native_id: id.split(":")[1] ?? id,
    version: null,
    content_type: "journal_article",
    publication_types: [],
    title: `Title of ${id}`,
    authors: [],
    venue: null,
    summary: null,
    language: "en",
    subjects: [],
    published_at: null,
    published_precision: null,
    source_updated_at: null,
    duration_seconds: null,
    canonical_url: `https://example.org/${id}`,
    doi: null,
    external_ids: {},
    licence: null,
    full_text: [],
    found_by: [],
    retrieved_at: RETRIEVED,
    expires_at: null,
    extra: {},
    created_at: RETRIEVED,
    changed_at: RETRIEVED,
  };
}

/** A store that has the documents with these IDs; `dropped` are accepted drops. */
function store(ids: string[], dropped: string[] = []): DocumentStore {
  return {
    getDocuments: async (asked, options) =>
      asked
        .filter((id) => ids.includes(id))
        .filter((id) => !(options?.withoutDrops && dropped.includes(id)))
        .map(document),
    getDocument: async (id) => (ids.includes(id) ? document(id) : undefined),
    documentsToIndex: async () => [],
    countToIndex: async () => 0,
  };
}

/** The keyword approach, its matcher answering with these hits. */
function keyword(hits: Hit[] | Error) {
  return {
    name: "keyword",
    matcher: {
      match: vi.fn<Matcher["match"]>(async () => {
        if (hits instanceof Error) throw hits;
        return hits;
      }),
    },
  };
}

const journey = {
  patient_id: "Patient-1",
  events: [
    { id: "e1", type: "lab_test", label: "PSA", date: "2026-01-10" },
    { id: "e2", type: "followup", label: "Nachsorge", date: "2026-03-01" },
  ],
};

test("leaves accepted drops out of the results", async () => {
  const approach = keyword([
    { documentId: "pubmed:1", score: 1 },
    { documentId: "pubmed:2", score: 0.5 },
  ]);
  const service = createMatchService(
    [approach],
    store(["pubmed:1", "pubmed:2"], ["pubmed:1"]),
  );

  const result = await service.matchJourney({
    journey,
    algorithm: "keyword",
    limit: 10,
  });

  expect(result.results.map((entry) => entry.source_id)).toEqual(["pubmed:2"]);
});

test("answers with the stored documents of the matcher's hits, in its order", async () => {
  const approach = keyword([
    {
      documentId: "pubmed:2",
      score: 1,
      matchedTerms: ["psa"],
      explanation: "Matched PSA.",
    },
    { documentId: "pubmed:9", score: 0.8 },
    { documentId: "pubmed:1", score: 0.5 },
  ]);
  const service = createMatchService(
    [approach],
    store(["pubmed:1", "pubmed:2"]),
  );

  const result = await service.matchJourney({
    journey,
    algorithm: "keyword",
    limit: 10,
    content_types: ["journal_article"],
  });

  expect(approach.matcher.match).toHaveBeenCalledWith(
    { focus: journey.events[1], context: [journey.events[0]] },
    {
      limit: 10,
      contentTypes: ["journal_article"],
      partFailed: expect.any(Function),
    },
  );
  expect(result).toMatchObject({
    algorithm: "keyword",
    focus_event_id: "e2",
    degraded: false,
    results: [
      {
        rank: 1,
        source_id: "pubmed:2",
        score: 1,
        matched_terms: ["psa"],
        explanation: "Matched PSA.",
      },
      { rank: 2, source_id: "pubmed:1", score: 0.5 },
    ],
  });
});

test("answers degraded when the matcher fails, and logs only the SQLSTATE", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const service = createMatchService(
    [
      keyword(
        Object.assign(new Error("relation does not exist"), { code: "42P01" }),
      ),
    ],
    store([]),
  );

  const result = await service.matchJourney({
    journey,
    algorithm: "keyword",
    limit: 10,
  });

  expect(result).toEqual({
    algorithm: "keyword",
    focus_event_id: "e2",
    results: [],
    degraded: true,
    degraded_reason: "The keyword index could not be searched.",
  });
  expect(log).toHaveBeenCalledWith("keyword search failed: 42P01");
});

test("says when the search took too long", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const timeout = Object.assign(
    new Error("canceling statement due to statement timeout"),
    {
      code: "57014",
    },
  );
  const result = await createMatchService(
    [keyword(timeout)],
    store([]),
  ).matchJourney({
    journey,
    algorithm: "keyword",
    limit: 10,
  });
  expect(result.degraded_reason).toBe(
    "The keyword search took longer than allowed.",
  );
});

test("answers degraded with the results of the parts that worked when one part of a fusion fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const fused = {
    name: "graph_keyword",
    matcher: {
      match: vi.fn<Matcher["match"]>(async (_state, { partFailed }) => {
        partFailed?.(
          "graph",
          Object.assign(new Error("timeout"), { code: "57014" }),
        );
        return [{ documentId: "pubmed:1", score: 1 }];
      }),
    },
  };
  const service = createMatchService([fused], store(["pubmed:1"]));
  const request = { journey, algorithm: "graph_keyword" as const, limit: 10 };
  const result = await service.matchJourney(request);
  expect(result).toMatchObject({
    results: [{ source_id: "pubmed:1" }],
    degraded: true,
    degraded_reason:
      "The graph search took longer than allowed; the results are without it.",
  });
  // A degraded answer is not kept.
  await service.matchJourney(request);
  expect(fused.matcher.match).toHaveBeenCalledTimes(2);
});

test("answers a repeated request from memory, but searches again for a traced one", async () => {
  const approach = keyword([{ documentId: "pubmed:1", score: 1 }]);
  const service = createMatchService([approach], store(["pubmed:1"]));
  const request = { journey, algorithm: "keyword" as const, limit: 10 };
  const first = await service.matchJourney(request);
  expect(await service.matchJourney({ ...request })).toBe(first);
  expect(approach.matcher.match).toHaveBeenCalledTimes(1);
  await service.matchJourney({ ...request, limit: 5 });
  await service.matchJourney(request, { trace: () => {} });
  expect(approach.matcher.match).toHaveBeenCalledTimes(3);
});

test("passes a trace and tuning on, and traces the journey and why a search failed", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const approach = keyword(new Error("relation does not exist"));
  const steps: [string, unknown][] = [];
  const trace = (step: string, data: unknown) => steps.push([step, data]);
  const tuning = { focusWeight: 5 };

  await createMatchService([approach], store([])).matchJourney(
    { journey, algorithm: "keyword", limit: 10 },
    { trace, tuning },
  );

  expect(approach.matcher.match).toHaveBeenCalledWith(expect.anything(), {
    limit: 10,
    trace,
    tuning,
    partFailed: expect.any(Function),
  });
  expect(steps).toEqual([
    ["journey", { focus: "e2", context: ["e1"] }],
    ["error", { name: "Error", message: "relation does not exist" }],
  ]);
});

test("refuses an algorithm without a matcher", async () => {
  const service = createMatchService([keyword([])], store([]));

  await expect(
    service.matchJourney({ journey, algorithm: "graph", limit: 10 }),
  ).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
});

test("answers get_source with the stored document and its download links", async () => {
  const service = createMatchService([], store(["pubmed:1"]));

  expect(await service.getSource("pubmed:1")).toMatchObject({
    source_id: "pubmed:1",
    url: "https://example.org/pubmed:1",
    downloads: [],
  });
});

test("refuses a source that is not stored", async () => {
  const service = createMatchService([], store([]));

  await expect(service.getSource("pubmed:1")).rejects.toMatchObject({
    code: "SOURCE_NOT_FOUND",
    message: "Unknown source pubmed:1.",
  });
});

test.each([
  null,
  undefined,
  42,
  "PRIVATE_MARKER",
  { name: "PRIVATE_MARKER", code: "PRIVATE_MARKER", message: "PRIVATE_MARKER" },
])(
  "unknown thrown values degrade safely without leaking to ordinary logs: %j",
  async (thrown) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const service = createMatchService(
        [
          {
            name: "keyword",
            matcher: {
              match: async () => {
                throw thrown;
              },
            },
          },
        ],
        store([]),
      );
      const result = await service.matchJourney({
        journey,
        algorithm: "keyword",
        limit: 10,
      });
      expect(result.degraded).toBe(true);
      expect(result.results).toEqual([]);
      expect(JSON.stringify(result)).not.toContain("PRIVATE_MARKER");
      expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE_MARKER");
    } finally {
      log.mockRestore();
    }
  },
);
