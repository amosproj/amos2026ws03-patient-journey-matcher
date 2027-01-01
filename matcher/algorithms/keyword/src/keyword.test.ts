import { readFileSync } from "node:fs";
import type { JourneyEvent, MatchOptions } from "@matcher/core";
import {
  createTestDatabase,
  type TestDatabase,
  testDatabaseUrl,
} from "@matcher/db/testing";
import {
  type FullText,
  type Locator,
  NO_SPEECH_TO_TEXT,
} from "@matcher/download";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { type KeywordQuery, keywordTermEvidence } from "./evidence.ts";
import { indexFullTexts } from "./full-texts.ts";
import { createKeywordMatcher } from "./matcher.ts";
import { indexMetadata } from "./metadata.ts";

const databaseUrl = testDatabaseUrl();
const LONG_AGO = new Date("2000-01-01T00:00:00Z");
const FAR_AHEAD = new Date("2999-01-01T00:00:00Z");

// own database, not a schema per test: the index lives in the fixed schema `keyword`
describe.skipIf(!databaseUrl)("with PostgreSQL", () => {
  let pool: TestDatabase["pool"];

  beforeAll(async () => {
    const database = await createTestDatabase(databaseUrl as string);
    pool = database.pool;
    return () => database.drop();
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE documents CASCADE");
  });

  /** A journey event with this label. */
  function event(label: string) {
    return { id: label, type: "followup", label, date: "2026-01-01" };
  }

  /** Stores a document as the crawler would, with the columns the index reads. */
  async function insert(
    id: string,
    title: string,
    fields: {
      content_type?: string;
      summary?: string;
      expires_at?: Date;
      full_text?: string[];
      /** The media type of the `full_text` files. */
      media_type?: string;
    } = {},
  ) {
    const [source, nativeId] = id.split(":");
    await pool.query(
      `INSERT INTO documents (id, source, native_id, content_type, title, summary, subjects,
                              canonical_url, retrieved_at, expires_at, full_text)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), $9, $10)`,
      [
        id,
        source,
        nativeId,
        fields.content_type ?? "journal_article",
        title,
        fields.summary ?? null,
        JSON.stringify([
          { scheme: "mesh", label: "Humans", id: null, major: false },
        ]),
        `https://example.org/${id}`,
        fields.expires_at ?? null,
        JSON.stringify(
          (fields.full_text ?? []).map((url) => ({
            kind: "file",
            url,
            media_type: fields.media_type ?? "application/xml",
            size: null,
          })),
        ),
      ],
    );
  }

  /** A downloader that answers by URL: the text read, or a failed download. */
  function fakeDownloader(texts: Record<string, string | Error>) {
    return {
      fullText: vi.fn(
        async (locators: readonly Locator[]): Promise<FullText> => {
          const url = locators[0]?.url;
          const text = url === undefined ? undefined : texts[url];
          if (text === undefined) {
            return { status: "skipped", text: "", detail: "no full text" };
          }
          if (text instanceof Error) {
            return { status: "failed", text: "", url, detail: text.message };
          }
          return { status: "ok", text, url, mediaType: "application/xml" };
        },
      ),
    };
  }

  test.each([
    ["Mammakarzinom", "breast carcinoma"],
    ["ADT", "adt"],
    ["COPD", "chronic obstructive pulmonary disease"],
    ["NSCLC", "non small cell lung cancer"],
    ["Strahlentherapie", "radiation therapy"],
    ["radiation therapy", "radiotherapy"],
    ["Bluthochdruck", "hypertension"],
    ["PSA", "prostate specific antigen"],
    ["MRT", "magnetic resonance imaging"],
    ["EKG", "ecg"],
    ["KHK", "coronary artery disease"],
    ["Lynparza", "olaparib"],
    ["Pembrolizumab", "keytruda"],
    ["triple-negative breast cancer", "tnbc"],
    ["PD-L1", "pdl1"],
  ])("retrieves %s under the name %s", async (label, term) => {
    await insert("pubmed:1", `Advances in ${term}`);
    await insert("pubmed:2", "Cancer therapy and lung function");
    await indexMetadata(pool);
    const hits = await createKeywordMatcher(pool).match(
      { focus: event(label), context: [] },
      { limit: 10 },
    );
    expect(hits.map((hit) => hit.documentId)).toEqual(["pubmed:1"]);
    expect(hits[0].matchedTerms).toContain(term);
  });

  test("finds an abbreviation only in full text and respects negation", async () => {
    await insert("pubmed:1", "Clinical review", {
      full_text: ["https://example.org/1.xml"],
    });
    await indexMetadata(pool);
    await indexFullTexts(
      pool,
      fakeDownloader({
        "https://example.org/1.xml": "The effects of COPD on the patients.",
      }),
    );
    const search = (label: string) =>
      createKeywordMatcher(pool).match(
        { focus: event(label), context: [] },
        { limit: 10 },
      );
    expect(await search("chronic obstructive pulmonary disease")).toMatchObject(
      [{ matchedTerms: ["copd"] }],
    );
    expect(await search("keine COPD")).toEqual([]);
  });

  test("indexes the keywords of English full texts and downloads failed ones again", async () => {
    await insert("pubmed:1", "Olaparib in prostate cancer", {
      full_text: ["https://example.org/1.xml"],
    });
    await insert("pubmed:2", "Heart failure");
    await insert("pubmed:3", "Radiotherapy", {
      full_text: ["https://example.org/3.xml"],
    });
    await insert("pubmed:4", "Strahlentherapie", {
      full_text: ["https://example.org/4.xml"],
    });
    const downloader = fakeDownloader({
      "https://example.org/1.xml": "Olaparib, olaparib and PSA.",
      "https://example.org/3.xml": new Error("HTTP 503"),
      "https://example.org/4.xml":
        "Die Patienten erhielten eine Strahlentherapie.",
    });
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);

    expect(await indexFullTexts(pool, downloader, log)).toEqual({
      indexed: 1,
      skipped: 2,
      failed: 1,
    });
    const { rows } = await pool.query(
      `SELECT document_id, status, detail, url, media_type, words, terms
       FROM keyword.full_texts ORDER BY document_id`,
    );
    expect(rows).toEqual([
      {
        document_id: "pubmed:1",
        status: "indexed",
        detail: null,
        url: "https://example.org/1.xml",
        media_type: "application/xml",
        words: 3,
        terms: "olaparib olaparib psa",
      },
      {
        document_id: "pubmed:2",
        status: "skipped",
        detail: "no full text",
        url: null,
        media_type: null,
        words: 0,
        terms: "",
      },
      {
        document_id: "pubmed:3",
        status: "failed",
        detail: "HTTP 503",
        url: "https://example.org/3.xml",
        media_type: null,
        words: 0,
        terms: "",
      },
      {
        document_id: "pubmed:4",
        status: "skipped",
        detail: "not English",
        url: "https://example.org/4.xml",
        media_type: "application/xml",
        words: 0,
        terms: "",
      },
    ]);

    downloader.fullText.mockClear();
    expect(await indexFullTexts(pool, downloader, log)).toEqual({
      indexed: 0,
      skipped: 0,
      failed: 1,
    });
    expect(downloader.fullText).toHaveBeenCalledOnce();
    // Each run reads as many as it counted first: all four, then the failed one again.
    expect(lines).toEqual([
      "full texts: 4 to read",
      "full texts: 1 indexed, 2 without text, 1 failed (tried again next run)",
      "full texts: 1 to read",
      "full texts: 0 indexed, 0 without text, 1 failed (tried again next run)",
    ]);
  });

  /** A downloader without speech-to-text, for documents that have audio only. */
  const audioOnly = {
    fullText: vi.fn(
      async (): Promise<FullText> => ({
        status: "skipped",
        text: "",
        detail: NO_SPEECH_TO_TEXT,
      }),
    ),
  };

  test("leaves audio without a transcript to the transcription job", async () => {
    await insert("podcast:1", "Olaparib, the episode", {
      full_text: ["https://example.org/1.mp3"],
      media_type: "audio/mpeg",
    });
    const none = { indexed: 0, skipped: 0, failed: 0 };
    audioOnly.fullText.mockClear();

    expect(await indexFullTexts(pool, audioOnly)).toEqual({
      ...none,
      skipped: 1,
    });
    expect(await indexFullTexts(pool, audioOnly)).toEqual(none);
    expect(audioOnly.fullText).toHaveBeenCalledOnce();
    const { rows } = await pool.query(
      "SELECT status, detail, url FROM keyword.full_texts",
    );
    expect(rows).toEqual([
      { status: "skipped", detail: NO_SPEECH_TO_TEXT, url: null },
    ]);
  });

  test("reads the stored transcript of audio, and keeps it when a document changes, but not its audio", async () => {
    await insert("podcast:1", "Olaparib, the episode", {
      full_text: ["https://example.org/1.mp3"],
      media_type: "audio/mpeg",
    });
    await indexFullTexts(pool, audioOnly);
    // The downloader gives the transcript the transcription job stored, like a downloaded text.
    const transcribed = {
      fullText: vi.fn(
        async (): Promise<FullText> => ({
          status: "ok",
          text: "Olaparib and the PSA.",
          url: "https://example.org/1.mp3",
          mediaType: "audio/mpeg",
        }),
      ),
    };
    await pool.query(
      "UPDATE keyword.full_texts SET document_changed_at = document_changed_at - interval '1 second'",
    );
    expect(await indexFullTexts(pool, transcribed)).toMatchObject({
      indexed: 1,
    });
    const none = { indexed: 0, skipped: 0, failed: 0 };
    const stored = async () =>
      (await pool.query("SELECT status, terms FROM keyword.full_texts")).rows;

    await pool.query(
      `UPDATE documents SET summary = 'New show notes',
         changed_at = changed_at + interval '1 second'`,
    );
    expect(await indexFullTexts(pool, audioOnly)).toEqual({
      ...none,
      indexed: 1,
    });
    expect(await stored()).toEqual([
      { status: "indexed", terms: "olaparib psa" },
    ]);
    expect(await indexFullTexts(pool, audioOnly)).toEqual(none);

    // Another file: the audio is to be read again.
    await pool.query(
      `UPDATE documents SET changed_at = changed_at + interval '1 second',
         full_text = jsonb_set(full_text, '{0,url}', '"https://example.org/2.mp3"')`,
    );
    expect(await indexFullTexts(pool, audioOnly)).toEqual({
      ...none,
      skipped: 1,
    });
    expect(await stored()).toEqual([{ status: "skipped", terms: "" }]);
  });

  test("ranks with the full texts too and names the terms found there", async () => {
    await insert("pubmed:1", "Prostate cancer care", {
      full_text: ["https://example.org/1.xml"],
    });
    await insert("pubmed:2", "Diabetes care", {
      full_text: ["https://example.org/2.xml"],
    });
    await insert("pubmed:3", "Heart failure care");
    await indexMetadata(pool);
    await indexFullTexts(
      pool,
      fakeDownloader({
        "https://example.org/1.xml": "Olaparib for prostate cancer",
        "https://example.org/2.xml": "Olaparib dosing in diabetes",
      }),
    );

    const hits = await createKeywordMatcher(pool).match(
      { focus: event("Olaparib"), context: [event("Prostatakarzinom")] },
      { limit: 10 },
    );

    expect(hits.map((hit) => hit.documentId)).toEqual(["pubmed:1", "pubmed:2"]);
    expect(hits.map((hit) => hit.matchedTerms)).toEqual([
      ["olaparib", "prostate cancer"],
      ["olaparib"],
    ]);
  });

  test("skips marked non-English metadata before downloading but keeps unknown and English abstracts", async () => {
    for (const id of ["de", "unknown", "en"]) {
      await insert(`pubmed:${id}`, "Olaparib", {
        full_text: [`https://example.org/${id}.xml`],
      });
    }
    await pool.query(
      `UPDATE documents SET language = 'de', extra = '{"metadata_language":"en"}' WHERE id = 'pubmed:en'`,
    );
    await pool.query(
      `UPDATE documents SET extra = '{"metadata_language":"de"}' WHERE id = 'pubmed:de'`,
    );
    const downloader = fakeDownloader({
      "https://example.org/unknown.xml": "Olaparib and the PSA.",
      "https://example.org/en.xml": "Olaparib and the PSA.",
    });
    await indexMetadata(pool);
    expect(await indexFullTexts(pool, downloader)).toEqual({
      indexed: 2,
      skipped: 1,
      failed: 0,
    });
    expect(downloader.fullText).toHaveBeenCalledTimes(2);
    const hits = await createKeywordMatcher(pool).match(
      { focus: event("Olaparib"), context: [] },
      { limit: 10 },
    );
    expect(hits.map((h) => h.documentId).sort()).toEqual([
      "pubmed:en",
      "pubmed:unknown",
    ]);
    const { rows } = await pool.query(
      `SELECT status, detail, words FROM keyword.full_texts WHERE document_id = 'pubmed:de'`,
    );
    expect(rows).toEqual([
      { status: "skipped", detail: "non-English metadata", words: 0 },
    ]);
  });

  test("removes non-English content from indexes created before filtering", async () => {
    await insert("pubmed:old", "Olaparib", {
      full_text: ["https://example.org/a.xml"],
    });
    const downloader = fakeDownloader({
      "https://example.org/a.xml": "Olaparib and the PSA.",
    });
    await indexMetadata(pool);
    await indexFullTexts(pool, downloader);
    // Keep changed_at unchanged to represent index rows built by the previous indexer.
    await pool.query(
      `UPDATE documents SET extra = '{"metadata_language":"fr"}' WHERE id = 'pubmed:old'`,
    );
    downloader.fullText.mockClear();
    await indexMetadata(pool);
    await indexFullTexts(pool, downloader);
    expect(downloader.fullText).not.toHaveBeenCalled();
    const hits = await createKeywordMatcher(pool).match(
      { focus: event("Olaparib"), context: [] },
      { limit: 10 },
    );
    expect(hits).toEqual([]);
    expect(
      (
        await pool.query(
          `SELECT terms FROM keyword.full_texts WHERE document_id = 'pubmed:old'`,
        )
      ).rows,
    ).toEqual([{ terms: "" }]);
  });

  test("lets the metadata rank stand in for a missing full text", async () => {
    // pubmed:1 leads the metadata but has no full text; pubmed:2 is second there and has one.
    await insert("pubmed:1", "Olaparib olaparib for prostate cancer");
    await insert("pubmed:2", "Olaparib in prostate cancer care", {
      full_text: ["https://example.org/2.xml"],
    });
    await indexMetadata(pool);
    await indexFullTexts(
      pool,
      fakeDownloader({
        "https://example.org/2.xml": "Olaparib for prostate cancer",
      }),
    );
    const steps = new Map<string, unknown>();

    const hits = await createKeywordMatcher(pool).match(
      { focus: event("Olaparib"), context: [event("Prostatakarzinom")] },
      { limit: 10, trace: (step, data) => steps.set(step, data) },
    );

    expect(steps.get("rankings")).toEqual({
      metadata: ["pubmed:1", "pubmed:2"],
      fullTexts: ["pubmed:2"],
    });
    // 2 / 61 for pubmed:1, 1 / 62 + 1 / 61 for pubmed:2.
    expect(hits.map((hit) => hit.documentId)).toEqual(["pubmed:1", "pubmed:2"]);
    const candidates = steps.get("candidates") as { id: string }[];
    expect(candidates[0]).toMatchObject({
      id: "pubmed:1",
      hasFullText: false,
      fullTextRank: null,
    });
    expect(
      (candidates[0] as { fullTextScore?: number }).fullTextScore,
    ).toBeCloseTo(1 / 61);
  });

  test("counts an index only for the documents in which it finds a term", async () => {
    // pubmed:1 matches in its metadata only, pubmed:2 in its full text only.
    await insert("pubmed:1", "Olaparib and prostate cancer");
    await insert("pubmed:2", "Heart failure care", {
      full_text: ["https://example.org/2.xml"],
    });
    await insert("pubmed:3", "Diabetes in older adults");
    await indexMetadata(pool);
    await indexFullTexts(
      pool,
      fakeDownloader({
        "https://example.org/2.xml": "Olaparib for prostate cancer",
      }),
    );
    // without its BM25 index, Postgres also lists pubmed:2 and pubmed:3, scored 0
    const client = await pool.connect();
    onTestFinished(() => client.release(true));
    await client.query("SET enable_indexscan = off");
    await client.query("SET enable_bitmapscan = off");
    const steps = new Map<string, unknown>();

    const hits = await createKeywordMatcher(client).match(
      { focus: event("Olaparib"), context: [event("Prostatakarzinom")] },
      { limit: 10, trace: (step, data) => steps.set(step, data) },
    );

    expect(steps.get("rankings")).toMatchObject({
      metadata: expect.arrayContaining(["pubmed:2", "pubmed:3"]),
    });
    // each found by one index, at rank 1; pubmed:1 has no full text, so its rank counts twice
    expect(hits.map((hit) => hit.documentId)).toEqual(["pubmed:1", "pubmed:2"]);
    expect(steps.get("candidates")).toContainEqual(
      expect.objectContaining({ id: "pubmed:2", metadataScore: 0 }),
    );
  });

  test("logs the full texts to read, every minute how many are read, and counts late ones in", async () => {
    // Only the interval: the database client keeps its own timers.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await insert("pubmed:1", "Olaparib");
    // Slow downloads, e.g. arXiv at one request every 15 s, each finished by the test.
    const finish: (() => void)[] = [];
    let started = () => {};
    const nextDownload = () =>
      new Promise<void>((resolve) => {
        started = resolve;
      });
    const downloader = {
      fullText: async (): Promise<FullText> => {
        await new Promise<void>((resolve) => {
          finish.push(resolve);
          started();
        });
        return { status: "failed", text: "", detail: "HTTP 503" };
      },
    };
    const lines: string[] = [];

    let download = nextDownload();
    const indexing = indexFullTexts(pool, downloader, (line) =>
      lines.push(line),
    );
    await download;
    await insert("pubmed:2", "Olaparib dosing"); // a crawl stores one more meanwhile
    vi.advanceTimersByTime(60_000);
    download = nextDownload();
    finish[0]?.();
    await download;
    vi.advanceTimersByTime(60_000);
    finish[1]?.();
    await indexing;
    vi.advanceTimersByTime(60_000);

    expect(lines).toEqual([
      "full texts: 1 to read",
      "full texts: 0 of 1 read",
      "full texts: 1 of 2 read",
      "full texts: 0 indexed, 0 without text, 2 failed (tried again next run)",
    ]);
  });

  test("indexes new and changed documents once", async () => {
    await insert("pubmed:1", "Olaparib in prostate cancer");
    await insert("pubmed:2", "Heart failure in diabetes");

    expect(await indexMetadata(pool)).toBe(2);
    expect(await indexMetadata(pool)).toBe(0);

    await pool.query(
      "UPDATE documents SET summary = 'New abstract', changed_at = now() WHERE id = 'pubmed:1'",
    );
    expect(await indexMetadata(pool)).toBe(1);
  });

  test("ranks the documents that share the most focus terms first", async () => {
    await insert(
      "pubmed:1",
      "Olaparib in metastatic castration-resistant prostate cancer",
    );
    await insert(
      "pubmed:2",
      "Olaparib maintenance in BRCA-mutated breast cancer",
    );
    await insert("pubmed:3", "Heart failure in type 2 diabetes");
    await insert("pubmed:4", "Active surveillance for prostate cancer");
    await indexMetadata(pool);

    const hits = await createKeywordMatcher(pool).match(
      { focus: event("Olaparib"), context: [event("Prostatakarzinom")] },
      { limit: 10 },
    );

    expect(hits.map((hit) => hit.documentId)).toEqual([
      "pubmed:1",
      "pubmed:2",
      "pubmed:4",
    ]);
    expect(hits[0]).toMatchObject({
      score: 1,
      matchedTerms: ["olaparib", "prostate cancer"],
    });
    expect(hits[2]?.matchedTerms).toEqual(["prostate cancer"]);
  });

  test("ranks the documents on the focus before those that share only older events", async () => {
    await insert("pubmed:1", "Cabazitaxel dosing");
    await insert(
      "pubmed:2",
      "Prostate cancer: biopsy, staging, radiotherapy, docetaxel and enzalutamide",
    );
    await indexMetadata(pool);

    const hits = await createKeywordMatcher(pool).match(
      {
        focus: event("Cabazitaxel"),
        context: [
          event("Stanzbiopsie Prostata"),
          event("Staging"),
          event("Strahlentherapie"),
          event("Docetaxel"),
          event("Enzalutamid bei Prostatakarzinom"),
        ],
      },
      { limit: 10 },
    );

    expect(hits.map((hit) => hit.documentId)).toEqual(["pubmed:1", "pubmed:2"]);
  });

  test("swapping history dates changes the top hit for the same focus", async () => {
    await insert("pubmed:1", "PSA and olaparib");
    await insert("pubmed:2", "PSA and enzalutamide");
    await indexMetadata(pool);

    const top = async (recent: string, older: string) => {
      const [hit] = await createKeywordMatcher(pool).match(
        {
          focus: event("PSA"),
          context: [
            { ...event(older), date: "2016-01-01" },
            { ...event(recent), date: "2025-12-31" },
          ],
        },
        { limit: 1 },
      );
      return hit.documentId;
    };
    expect(await top("Olaparib", "Enzalutamid")).toBe("pubmed:1");
    expect(await top("Enzalutamid", "Olaparib")).toBe("pubmed:2");
  });

  test("searches only the context terms that weigh most: of many events, then of new ones", async () => {
    await insert("pubmed:1", "Olaparib");
    await indexMetadata(pool);
    const steps = new Map<string, unknown>();
    const context = (tuning?: Record<string, number>) =>
      createKeywordMatcher(pool)
        .match(
          {
            focus: event("Olaparib"),
            // Oldest first, as the journey lists them.
            context: [
              event("PSA"),
              event("PSA unter Abirateron"),
              event("Docetaxel"),
              event("Stanzbiopsie vor Olaparib"),
              event("Enzalutamid"),
            ],
          },
          { limit: 10, tuning, trace: (step, data) => steps.set(step, data) },
        )
        .then(() => (steps.get("terms") as { context: string[] }).context);

    // PSA is in the two oldest events, enzalutamide in the newest one; olaparib is a focus term.
    // Without the places for health problems and medicines (#132).
    expect(await context({ contextTerms: 2, conditionTerms: 0 })).toEqual([
      "psa",
      "enzalutamide",
    ]);
    expect(await context({ contextTerms: 0, conditionTerms: 0 })).toEqual([]);
    expect(await context({ conditionTerms: 0 })).toEqual([
      "psa",
      "enzalutamide",
      "biopsy",
      "docetaxel",
      "abiraterone",
    ]);
  });

  test("gives older health problems and medicines places of their own (#132)", async () => {
    await insert("pubmed:1", "Olaparib");
    await indexMetadata(pool);
    const steps = new Map<string, unknown>();
    const context = (tuning?: Record<string, number>) =>
      createKeywordMatcher(pool)
        .match(
          {
            focus: event("Olaparib"),
            // Oldest first, as the journey lists them.
            context: [
              event("Bisoprolol"),
              event("PSA"),
              event("PSA unter Docetaxel"),
              event("Kein Hinweis auf Glomerulonephritis"),
            ],
          },
          { limit: 10, tuning, trace: (step, data) => steps.set(step, data) },
        )
        .then(() => (steps.get("terms") as { context: string[] }).context);

    // Off: PSA is in two events, docetaxel in a newer one than bisoprolol.
    expect(await context({ conditionTerms: 0 })).toEqual([
      "psa",
      "docetaxel",
      "bisoprolol",
    ]);
    expect(await context({ contextTerms: 2, conditionTerms: 0 })).toEqual([
      "psa",
      "docetaxel",
    ]);
    // The medicines first; the other places refill. A negated finding gets none.
    expect(await context({ contextTerms: 2, conditionTerms: 1 })).toEqual([
      "docetaxel",
      "psa",
      "bisoprolol",
    ]);
    expect(await context({ contextTerms: 1, conditionTerms: 5 })).toEqual([
      "docetaxel",
      "bisoprolol",
      "psa",
    ]);
  });

  test("gives one place to the names of one MeSH heading, in the newest words (#132)", async () => {
    await insert("pubmed:1", "Olaparib");
    await indexMetadata(pool);
    const steps = new Map<string, unknown>();
    await createKeywordMatcher(pool).match(
      {
        focus: event("Olaparib"),
        // "prostatic neoplasms" and "prostate cancer" name one heading.
        context: [event("Prostatakrebs"), event("Prostatakarzinom")],
      },
      { limit: 10, trace: (step, data) => steps.set(step, data) },
    );

    expect(steps.get("terms")).toMatchObject({
      context: ["prostate cancer"],
      searchedAs: { "prostatic neoplasms": "prostate cancer" },
    });
  });

  test("counts the older health problems and medicines conditionWeight times (#132)", async () => {
    await insert("pubmed:1", "Olaparib");
    await indexMetadata(pool);
    const steps = new Map<string, unknown>();
    const state = {
      focus: event("Olaparib"),
      context: [
        event("Bisoprolol"),
        event("PSA"),
        event("PSA unter Docetaxel"),
      ],
    };
    const terms = async (tuning: Record<string, number>) => {
      await createKeywordMatcher(pool).match(state, {
        limit: 10,
        tuning,
        trace: (step, data) => steps.set(step, data),
      });
      return steps.get("terms");
    };

    expect(
      await terms({
        focusWeight: 1,
        contextTerms: 2,
        conditionTerms: 1,
        conditionWeight: 3,
      }),
    ).toMatchObject({
      context: ["docetaxel", "psa", "bisoprolol"],
      conditions: ["docetaxel"],
      conditionWeight: 3,
      query: "olaparib lynparza docetaxel psa bisoprolol docetaxel docetaxel",
    });
    // without extra places the weight changes nothing
    expect(
      await terms({ focusWeight: 1, conditionTerms: 0, conditionWeight: 3 }),
    ).toEqual(expect.not.objectContaining({ conditions: expect.anything() }));
  });

  test("keeps older health problems and medicines, coded diagnoses first (#132)", async () => {
    // Rivaroxaban and metformin lowered after kidney function dropped (benchmark point e10).
    const { events } = JSON.parse(
      readFileSync(
        new URL(
          "../../../../patientdata/Bench-AFib-Diabetes-Kidney/timeline.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { events: JourneyEvent[] };
    const past = events.filter(({ date }) => date <= "2027-05-07");
    const focus = past.find(({ id }) => id === "e10") as JourneyEvent;
    const state = {
      focus,
      context: [
        ...past.filter((event) => event !== focus),
        event("Kein Hinweis auf Glomerulonephritis"),
      ],
    };
    await insert("pubmed:1", "Rivaroxaban dosing in venous thrombosis");
    await insert("pubmed:2", "Rivaroxaban dosing in diabetes mellitus");
    await indexMetadata(pool);
    const run = async (tuning?: Record<string, number>) => {
      const steps = new Map<string, unknown>();
      const hits = await createKeywordMatcher(pool).match(state, {
        limit: 10,
        tuning,
        trace: (step, data) => steps.set(step, data),
      });
      const { context, searchedAs } = steps.get("terms") as {
        context: string[];
        searchedAs: Record<string, string>;
      };
      return { context, searchedAs, ids: hits.map((hit) => hit.documentId) };
    };

    const off = await run({ conditionTerms: 0 });
    const on = await run({ conditionTerms: 5 });

    // Today the oldest diagnosis loses its place to units and plain words.
    expect(off.context).not.toContain("diabetes mellitus type 2");
    expect(off.context).toContain("mmhg");
    // Coded diagnoses first; the warning "bei Erbrechen, Durchfall" gets no place.
    expect(on.context.slice(0, 5)).toEqual([
      "diabetes mellitus type 2",
      "kidney failure chronic",
      "albuminuria",
      "atrial fibrillation",
      "bisoprolol",
    ]);
    // the 10 other places stay, refilled with the next terms where one moved up
    expect(on.context.slice(5)).toEqual([
      ...off.context.filter((term) => !on.context.slice(0, 5).includes(term)),
      "deutlicher",
      "nierenfunktionsverlust",
    ]);
    // for the debug UI: the codes the events name
    expect(on.searchedAs).toEqual({
      "type 2 diabetes mellitus": "diabetes mellitus type 2",
      e11: "diabetes mellitus type 2",
      n18: "kidney failure chronic",
    });
    expect(off.searchedAs).toEqual({});
    expect(on.context).not.toContain("glomerulonephritis");
    expect(on.context).not.toContain("vomiting");
    // nothing from after the dose change
    expect(on.context).not.toContain("g3b");
    expect(off.ids[0]).toBe("pubmed:1");
    expect(on.ids[0]).toBe("pubmed:2");
  });

  test("counts generic terms once, for the focus only, and not as a hit", async () => {
    await insert("pubmed:1", "Olaparib in prostate cancer");
    await insert("pubmed:2", "Rising costs: follow up after heart surgery");
    await indexMetadata(pool);
    const steps = new Map<string, unknown>();

    const hits = await createKeywordMatcher(pool).match(
      {
        focus: {
          ...event("Verlaufskontrolle unter Olaparib"),
          parameters: { psa_trend: "rising" },
        },
        context: [event("Erstvorstellung Prostatakarzinom")],
      },
      {
        limit: 10,
        tuning: { focusWeight: 2, conditionTerms: 0 },
        trace: (step, data) => steps.set(step, data),
      },
    );

    expect(steps.get("terms")).toMatchObject({
      focus: ["olaparib"],
      generic: ["follow up", "rising"],
      context: ["prostate cancer"],
      query: "olaparib olaparib lynparza follow up rising prostate cancer",
    });
    expect(hits.map((hit) => hit.documentId)).toEqual(["pubmed:1"]);
  });

  test("filters by content type and leaves out expired and deleted documents", async () => {
    await insert("pubmed:1", "Prostate cancer");
    await insert("pubmed:2", "Prostate cancer screening");
    await insert("youtube:a", "Prostate cancer explained", {
      content_type: "video",
      expires_at: FAR_AHEAD,
    });
    await insert("youtube:b", "Prostate cancer treatment", {
      content_type: "video",
      expires_at: FAR_AHEAD,
    });
    await indexMetadata(pool);
    await pool.query("DELETE FROM documents WHERE id = 'pubmed:2'");
    await pool.query(
      "UPDATE documents SET expires_at = $1 WHERE id = 'youtube:b'",
      [LONG_AGO],
    );
    const matcher = createKeywordMatcher(pool);
    const state = { focus: event("Prostata"), context: [] };

    const all = await matcher.match(state, { limit: 10 });
    const videos = await matcher.match(state, {
      limit: 10,
      contentTypes: ["video"],
    });

    expect(all.map((hit) => hit.documentId).sort()).toEqual([
      "pubmed:1",
      "youtube:a",
    ]);
    expect(videos.map((hit) => hit.documentId)).toEqual(["youtube:a"]);
  });

  test("filters by publication date, also with content type: a year counts if it overlaps, undated documents drop out", async () => {
    await insert("pubmed:1", "Prostate cancer");
    await insert("pubmed:2", "Prostate cancer screening");
    await insert("pubmed:3", "Prostate cancer treatment");
    await insert("youtube:a", "Prostate cancer explained", {
      content_type: "video",
      expires_at: FAR_AHEAD,
    });
    // pubmed:2 known only to the year, pubmed:3 undated
    await pool.query(
      `UPDATE documents SET published_at = v.published::date, published_precision = v.unit
       FROM (VALUES ('pubmed:1', '2024-06-15', 'day'), ('pubmed:2', '2024-01-01', 'year'),
                    ('youtube:a', '2024-06-20', 'day')) AS v(id, published, unit)
       WHERE documents.id = v.id`,
    );
    await indexMetadata(pool);
    const matcher = createKeywordMatcher(pool);
    const state = { focus: event("Prostata"), context: [] };
    const ids = async (options: Omit<MatchOptions, "limit">) =>
      (await matcher.match(state, { limit: 10, ...options }))
        .map((hit) => hit.documentId)
        .sort();

    expect(await ids({})).toEqual([
      "pubmed:1",
      "pubmed:2",
      "pubmed:3",
      "youtube:a",
    ]);
    expect(await ids({ publishedFrom: "2024-06-16" })).toEqual([
      "pubmed:2",
      "youtube:a",
    ]);
    expect(await ids({ publishedTo: "2024-06-15" })).toEqual([
      "pubmed:1",
      "pubmed:2",
    ]);
    expect(await ids({ publishedFrom: "2025-01-01" })).toEqual([]);
    expect(
      await ids({ contentTypes: ["video"], publishedTo: "2024-06-19" }),
    ).toEqual([]);
    expect(
      await matcher.match(state, {
        limit: 10,
        contentTypes: ["video"],
        publishedFrom: "2024-06-16",
      }),
    ).toMatchObject([{ documentId: "youtube:a", score: 1 }]);
  });

  test("filters by class: a document with several counts once, one without classes drops out", async () => {
    await insert("pubmed:1", "Prostate cancer");
    await insert("pubmed:2", "Prostate cancer screening");
    await insert("pubmed:3", "Prostate cancer treatment");
    await insert("youtube:a", "Prostate cancer explained", {
      content_type: "video",
      expires_at: FAR_AHEAD,
    });
    await pool.query(
      `INSERT INTO document_classes (document_id, class, probability, classifier)
       VALUES ('pubmed:1', 'prostate_cancer', 0.9, 'test'), ('pubmed:1', 'depression', 0.1, 'test'),
              ('pubmed:2', 'depression', 1, 'test'), ('youtube:a', 'prostate_cancer', 1, 'test')`,
    );
    await indexMetadata(pool);
    const matcher = createKeywordMatcher(pool);
    const ids = async (options: Omit<MatchOptions, "limit">) =>
      (
        await matcher.match(
          { focus: event("Prostata"), context: [] },
          { limit: 10, ...options },
        )
      )
        .map((hit) => hit.documentId)
        .sort();

    expect(await ids({ classes: ["prostate_cancer", "depression"] })).toEqual([
      "pubmed:1",
      "pubmed:2",
      "youtube:a",
    ]);
    expect(
      await ids({ classes: ["prostate_cancer"], contentTypes: ["video"] }),
    ).toEqual(["youtube:a"]);
    expect(await ids({})).toHaveLength(4);
  });

  test("traces its settings, terms, rankings and candidates", async () => {
    await insert("pubmed:1", "Prostate cancer care", {
      full_text: ["https://example.org/1.xml"],
    });
    await insert("pubmed:2", "Olaparib dosing");
    await insert("pubmed:3", "Heart failure care");
    await indexMetadata(pool);
    await indexFullTexts(
      pool,
      fakeDownloader({
        "https://example.org/1.xml": "Olaparib for prostate cancer",
      }),
    );
    const matcher = createKeywordMatcher(pool);
    const state = {
      focus: event("Olaparib nach 3"),
      context: [event("Prostatakarzinom")],
    };
    const options = {
      limit: 10,
      tuning: { focusWeight: 2, conditionTerms: 0 },
    };
    const steps = new Map<string, unknown>();

    const hits = await matcher.match(state, {
      ...options,
      trace: (step, data) => steps.set(step, data),
    });

    expect(hits).toEqual(await matcher.match(state, options));
    expect([...steps.keys()]).toEqual([
      "settings",
      "terms",
      "rankings",
      "candidates",
    ]);
    expect(steps.get("settings")).toContainEqual({
      name: "focusWeight",
      value: 2,
      default: 12,
      min: 1,
      max: 20,
      whole: true,
    });
    expect(steps.get("terms")).toEqual({
      focus: ["olaparib"],
      focusWeight: 2,
      generic: [],
      context: ["prostate cancer"],
      query: "olaparib olaparib lynparza prostate cancer",
      searchedAs: {},
      events: [
        {
          id: "Olaparib nach 3",
          label: "Olaparib nach 3",
          date: "2026-01-01",
          words: [
            { word: "olaparib", term: "olaparib" },
            { word: "nach", term: null },
            { word: "3", term: null },
          ],
        },
        {
          id: "Prostatakarzinom",
          label: "Prostatakarzinom",
          date: "2026-01-01",
          words: [{ word: "prostatakarzinom", term: "prostate cancer" }],
        },
      ],
    });
    expect(steps.get("rankings")).toMatchObject({ fullTexts: ["pubmed:1"] });
    const candidates = steps.get("candidates") as {
      id: string;
      score: number | null;
      recencyBonus: number;
      metadataScore: number | null;
      fullTextScore: number | null;
      metadataBm25: number | null;
      fullTextBm25: number | null;
    }[];
    const first = candidates.find(({ id }) => id === "pubmed:1");
    expect(first).toMatchObject({
      hasFullText: true,
      fullTextRank: 1,
      metadataTerms: ["prostate cancer"],
      fullTextTerms: ["olaparib", "prostate cancer"],
    });
    // The two parts rank fusion adds up: weight / (60 + rank) per index.
    expect(first?.fullTextScore).toBeCloseTo(1 / 61);
    expect(first?.score).toBeCloseTo(
      (first?.metadataScore ?? 0) +
        (first?.fullTextScore ?? 0) +
        (first?.recencyBonus ?? 0),
      10,
    );
    // BM25 of each index, positive; nothing from an index that did not return it.
    expect(first?.metadataBm25).toBeGreaterThan(0);
    expect(first?.fullTextBm25).toBeGreaterThan(0);
    const query = steps.get("terms") as KeywordQuery;
    const [drug, brand, diagnosis] =
      (await keywordTermEvidence(pool, "pubmed:1", query)) ?? [];
    expect(drug).toMatchObject({ term: "olaparib", metadata: 0 });
    expect(brand).toMatchObject({ term: "lynparza", metadata: 0, fullText: 0 });
    expect(drug.fullText).toBeGreaterThan(0);
    expect(diagnosis).toMatchObject({ term: "prostate cancer", metadata: 1 });
    expect(diagnosis.fullText).toBeGreaterThan(0);
    expect(await keywordTermEvidence(pool, "pubmed:2", query)).toEqual([
      { term: "olaparib", metadata: 1, fullText: null },
      { term: "lynparza", metadata: 0, fullText: null },
      { term: "prostate cancer", metadata: 0, fullText: null },
    ]);
    // Without a full text, the metadata rank counts for it too.
    const second = candidates.find(({ id }) => id === "pubmed:2");
    expect(second).toMatchObject({ hasFullText: false, fullTextBm25: null });
    expect(second?.fullTextScore).toBeCloseTo(second?.metadataScore ?? 0);
    // A candidate that matches no term is dropped: it has no score.
    expect(
      candidates.filter(({ score }) => score !== null).map(({ id }) => id),
    ).toEqual(hits.map((hit) => hit.documentId));
  });

  test("explains terms that contribute to BM25 even when only part of the term is present", async () => {
    await insert("pubmed:1", "Olaparib for prostate", {
      full_text: ["https://example.org/1.xml"],
    });
    await indexMetadata(pool);
    await indexFullTexts(
      pool,
      fakeDownloader({
        "https://example.org/1.xml": "Olaparib follow-up for prostate",
      }),
    );
    const matcher = createKeywordMatcher(pool);
    const state = {
      focus: event("Olaparib"),
      context: [event("Prostatakarzinom")],
    };
    const steps = new Map<string, unknown>();
    const hits = await matcher.match(state, {
      limit: 10,
      trace: (step, data) => steps.set(step, data),
    });
    expect(hits).toMatchObject([
      { documentId: "pubmed:1", score: 1, matchedTerms: ["olaparib"] },
    ]);
    expect(steps.get("candidates")).toMatchObject([
      {
        id: "pubmed:1",
        metadataTerms: ["olaparib"],
        fullTextTerms: ["olaparib"],
      },
    ]);

    const evidence = await keywordTermEvidence(
      pool,
      "pubmed:1",
      steps.get("terms") as KeywordQuery,
    );
    const partial = evidence?.find(({ term }) => term === "prostate cancer");
    expect(partial?.metadata).toBeGreaterThan(0);
    expect(partial?.fullText).toBeGreaterThan(0);
    expect(await matcher.match(state, { limit: 10 })).toEqual(hits);
  });

  test("ranks by other constants when tuned, and refuses values out of range", async () => {
    // Each leads one index and is second in the other.
    await insert("pubmed:1", "Olaparib", {
      full_text: ["https://example.org/1.xml"],
    });
    await insert("pubmed:2", "Prostate cancer care", {
      full_text: ["https://example.org/2.xml"],
    });
    await indexMetadata(pool);
    await indexFullTexts(
      pool,
      fakeDownloader({
        "https://example.org/1.xml": "Prostate cancer and the kidney",
        "https://example.org/2.xml": "Olaparib and olaparib for the patient",
      }),
    );
    const matcher = createKeywordMatcher(pool);
    const state = {
      focus: event("Olaparib"),
      context: [event("Prostatakarzinom")],
    };
    const ids = async (tuning?: Record<string, number>) =>
      (await matcher.match(state, { limit: 10, tuning })).map(
        (hit) => hit.documentId,
      );

    // A tie, in the order of the IDs.
    expect(await ids()).toEqual(["pubmed:1", "pubmed:2"]);
    expect(await ids({ fullTextWeight: 5 })).toEqual(["pubmed:2", "pubmed:1"]);
    await expect(ids({ candidates: 0 })).rejects.toThrow(
      "candidates must be a whole number from 1 to 1000, not 0",
    );
  });

  test("adds the proximity bonus from title and summary when tuned, and traces the pairs found", async () => {
    // Shorter, so first by BM25; its two terms stand in different fields.
    await insert("pubmed:1", "PSA", { summary: "Radical prostatectomy" });
    await insert("pubmed:2", "PSA after radical prostatectomy", {
      summary:
        "A long report on diet, sleep, exercise, travel, work and family life of older men in three countries.",
    });
    await indexMetadata(pool);
    const matcher = createKeywordMatcher(pool);
    const state = { focus: event("PSA nach RPE"), context: [] };
    const steps = new Map<string, unknown>();
    const ids = async (tuning?: Record<string, number>) =>
      (
        await matcher.match(state, {
          limit: 10,
          tuning,
          trace: (step, data) => steps.set(step, data),
        })
      ).map((hit) => hit.documentId);

    expect(await ids()).toEqual(["pubmed:1", "pubmed:2"]);
    expect(steps.has("proximityPairs")).toBe(false);
    expect(await ids({ proximityWeight: 1 })).toEqual(["pubmed:2", "pubmed:1"]);
    expect(steps.get("proximityPairs")).toEqual([
      ["psa", "radical prostatectomy"],
    ]);
    // Per result only the pairs found in it, and how many were not.
    expect(steps.get("proximityDetails")).toMatchObject({
      "pubmed:1": { score: 0, pairs: [], notFound: 1 },
      "pubmed:2": {
        score: 0.9,
        notFound: 0,
        pairs: [
          {
            field: "title",
            distance: 1,
            excerpt: "PSA after radical prostatectomy",
          },
        ],
      },
    });
  });

  test("finds nothing for an event without search terms", async () => {
    await insert("pubmed:1", "Prostate cancer");
    await indexMetadata(pool);

    const hits = await createKeywordMatcher(pool).match(
      { focus: event("nach und zur"), context: [] },
      { limit: 10 },
    );

    expect(hits).toEqual([]);
  });
});
