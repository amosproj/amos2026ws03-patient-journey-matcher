// Benchmark v1 (#90): run the matchers on the benchmark points, choose the documents of the
// corpus snapshot and copy them into a database of their own. Steps: research/benchmark-dataset.md.
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadBenchmark } from "../matcher/evaluation/src/benchmark.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const matcher = path.join(root, "matcher");
const source = (relative) =>
  import(pathToFileURL(path.join(matcher, relative)));
const json = async (file) => JSON.parse(await readFile(file, "utf8"));
const write = async (file, text) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
};
const timeline = (journey) =>
  json(path.join(root, "patientdata", journey, "timeline.json"));

const corpusFile = path.join(
  root,
  "matcher/evaluation/benchmark/v1/corpus.tsv",
);
const [command, out, count, only] = process.argv.slice(2);
if (
  !["pool", "select", "copy"].includes(command) ||
  !out ||
  !process.env.DATABASE_URL
)
  throw Error(
    "Usage: DATABASE_URL=... node scripts/benchmark-v1.mjs pool OUT [LIMIT [ALGORITHM,...]] | select OUT [SIZE] | copy TARGET_DATABASE_URL",
  );
const { points } = await loadBenchmark();
const { createPool } = await source("db/src/index.ts");
const db = createPool(process.env.DATABASE_URL);

// The first LIMIT results of every matcher, or of the named ones, for every
// point, one file each, as `pnpm evaluate` reads them: OUT/<algorithm>/<point id>.json.
async function pool(limit, names) {
  const require = createRequire(path.join(matcher, "mcp-server/package.json"));
  const { Client } = require("@modelcontextprotocol/client");
  const { InMemoryTransport } = require("@modelcontextprotocol/server");
  const { createApproaches, createFusions } = await source(
    "approaches/src/registry.ts",
  );
  const { createDocumentStore } = await source("db/src/index.ts");
  const { createDownloader } = await source("download/src/downloader.ts");
  const { createMatchService } = await source("mcp-server/src/match.ts");
  const { buildServer } = await source("mcp-server/src/server.ts");
  const approaches = createApproaches({ db, downloader: createDownloader() });
  const matchers = [...approaches, ...createFusions(approaches)];
  const client = new Client({ name: "benchmark-v1", version: "1" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await buildServer(
    createMatchService(matchers, createDocumentStore(db)),
  ).connect(serverSide);
  await client.connect(clientSide);
  for (const { name: algorithm } of matchers) {
    if (names && !names.includes(algorithm)) continue;
    for (const point of points) {
      const reply = await client.callTool({
        name: "match_journey",
        arguments: {
          journey: { ...(await timeline(point.journey)), as_of: point.as_of },
          algorithm,
          limit,
        },
      });
      if (reply.isError) {
        const error = JSON.parse(reply.content[0].text);
        // An approach without an index in this database is left out.
        if (error.error_code !== "NOT_AVAILABLE")
          throw Error(`${point.id}/${algorithm}: ${error.message}`);
        console.log(`${algorithm}: ${error.message}`);
        break;
      }
      if (reply.structuredContent.degraded)
        throw Error(`${point.id}/${algorithm}: degraded result`);
      const results = reply.structuredContent.results.map(
        ({ rank, source_id, title }) => ({ rank, source_id, title }),
      );
      await write(
        path.join(out, algorithm, `${point.id}.json`),
        `${JSON.stringify({ algorithm, results }, null, 2)}\n`,
      );
    }
  }
  await client.close();
}

// The ICD-10 codes of the events up to the point, as MeSH descriptors.
async function diagnoses(point) {
  const { icdToMesh } = await source("terminology/src/icd.ts");
  const { events } = await timeline(point.journey);
  const codes = events
    .filter(({ date }) => date <= point.as_of)
    .flatMap(({ parameters = {} }) =>
      Object.entries(parameters)
        .filter(([key]) => key.toLowerCase().includes("icd"))
        .flatMap(([, value]) => value),
    );
  return [...new Set(codes.map(icdToMesh).filter(Boolean))].map((mesh) =>
    mesh.replace(/^mesh:/, ""),
  );
}

// The snapshot: the pooled documents, the newest PubMed papers indexed with
// the diagnoses of each point (the graph approach has no index of the whole
// corpus), the best BM25 matches of each point's English focus and intent,
// and a fixed random sample of the rest, up to SIZE documents. No YouTube
// videos: their data must be deleted within 30 days.
async function select(size) {
  const chosen = new Set();
  for (const algorithm of await readdir(out, { withFileTypes: true })) {
    if (!algorithm.isDirectory()) continue;
    const folder = path.join(out, algorithm.name);
    for (const file of await readdir(folder)) {
      const { results } = await json(path.join(folder, file));
      for (const { source_id } of results) chosen.add(source_id);
    }
  }
  for (const point of points) {
    for (const mesh of await diagnoses(point)) {
      const { rows } = await db.query(
        `SELECT id FROM documents
          WHERE source = 'pubmed'
            AND subjects @> jsonb_build_array(jsonb_build_object('scheme', 'mesh', 'id', $1::text, 'major', true))
          ORDER BY published_at DESC NULLS LAST, id
          LIMIT 20`,
        [mesh],
      );
      for (const { id } of rows) chosen.add(id);
    }
    // The English description of the point finds what the German journey
    // misses, and the near misses that it names.
    const { rows } = await db.query(
      `SELECT k.document_id AS id FROM keyword.documents k
        WHERE k.document_id NOT LIKE 'youtube:%'
        ORDER BY k.content <@> to_bm25query($1, 'keyword.documents_content_idx')
        LIMIT 30`,
      [`${point.focus} ${point.intent}`],
    );
    for (const { id } of rows) chosen.add(id);
  }
  const pooled = [...chosen].filter((id) => !id.startsWith("youtube:"));
  const { rows: sample } = await db.query(
    `SELECT id FROM documents
      WHERE source <> 'youtube' AND NOT (id = ANY($1))
      ORDER BY md5(id || ':benchmark-v1')
      LIMIT $2`,
    [pooled, Math.max(0, size - pooled.length)],
  );
  const ids = [...pooled, ...sample.map(({ id }) => id)];
  const lines = await corpusLines(db, ids);
  await write(corpusFile, `id\tsource\tmetadata_sha256\n${lines.join("\n")}\n`);
  const digest = createHash("sha256").update(lines.join("\n")).digest("hex");
  console.log(
    `${lines.length} documents: ${pooled.length} pooled, ${sample.length} sampled, sha256 ${digest}`,
  );
}

// One line per document, with a hash of what the matchers read of it, so a
// copy of the snapshot can be checked against corpus.tsv.
async function corpusLines(database, ids) {
  const { rows } = await database.query(
    `SELECT id, source,
            encode(sha256(convert_to(title || E'\\n' || coalesce(summary, '') || E'\\n' || subjects::text, 'UTF8')), 'hex') AS metadata
       FROM documents WHERE id = ANY($1) ORDER BY id`,
    [ids],
  );
  return rows.map((row) => `${row.id}\t${row.source}\t${row.metadata}`);
}

// The version an index stores for a document, as documentsToIndex() of @matcher/db reads it.
const VERSION = `date_trunc('milliseconds', greatest(d.changed_at,
  (SELECT r.read_at FROM transcripts r WHERE r.document_id = d.id AND r.status <> 'failed')))`;

// Copies the documents of corpus.tsv into the empty database TARGET (db/init
// applied), with their transcripts, and the full texts and embeddings the
// indexes hold of their current version; any other document gets a skipped full
// text row, so no indexer downloads anything for it. `make index` and
// `make index-ai` with DATABASE_URL=TARGET then build the rest of the indexes.
async function copy(target) {
  const expected = (await readFile(corpusFile, "utf8"))
    .trim()
    .split("\n")
    .slice(1);
  const ids = expected.map((line) => line.split("\t")[0]);
  const into = createPool(target);
  try {
    const { createSchema } = await source("algorithms/keyword/src/schema.ts");
    await createSchema(into);
    const current = `document_changed_at = (SELECT ${VERSION} FROM documents d WHERE d.id = t.document_id)`;
    const tables = [
      ["documents", "id = ANY($1)"],
      ["transcripts", "document_id = ANY($1) AND status <> 'failed'"],
      [
        "keyword.full_texts",
        `document_id = ANY($1) AND status <> 'failed' AND ${current}`,
      ],
    ];
    // The embeddings of the AI summary approach, so that only documents
    // without one are encoded again; the table as its indexer creates it.
    const { rows: models } = await db.query(
      `SELECT 'ai_summary.' || table_name AS name FROM information_schema.tables
        WHERE table_schema = 'ai_summary' AND table_name <> 'ready'`,
    );
    for (const { name } of models) {
      await into.query(`
        CREATE SCHEMA IF NOT EXISTS ai_summary;
        CREATE TABLE IF NOT EXISTS ai_summary.ready (index_table text PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS ${name} (
          document_id text PRIMARY KEY REFERENCES public.documents(id) ON DELETE CASCADE,
          document_changed_at timestamptz NOT NULL,
          embedding vector(1024)
        )`);
      tables.push([name, `document_id = ANY($1) AND ${current}`]);
    }
    for (const [table, where] of tables) {
      const { rows } = await into.query(
        `SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) AS columns
           FROM pg_attribute
          WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = ''`,
        [table],
      );
      const { columns } = rows[0];
      for (let start = 0; start < ids.length; start += 100) {
        const batch = await db.query(
          `SELECT coalesce(jsonb_agg(t), '[]') AS rows FROM ${table} t WHERE ${where}`,
          [ids.slice(start, start + 100)],
        );
        await into.query(
          `INSERT INTO ${table} (${columns})
           SELECT ${columns} FROM jsonb_populate_recordset(NULL::${table}, $1)`,
          [JSON.stringify(batch.rows[0].rows)],
        );
      }
    }
    await into.query(
      `INSERT INTO keyword.full_texts (document_id, document_changed_at, status, detail, words, terms, fetched_at)
       SELECT d.id, ${VERSION}, 'skipped', 'not read in the snapshot', 0, '', now() FROM documents d
        WHERE NOT EXISTS (SELECT 1 FROM keyword.full_texts f WHERE f.document_id = d.id)`,
    );
    const copied = await corpusLines(into, ids);
    if (copied.join("\n") !== expected.join("\n"))
      throw Error("The copied documents differ from corpus.tsv");
    console.log(`${copied.length} documents copied, all as in corpus.tsv`);
  } finally {
    await into.end();
  }
}

try {
  if (command === "copy") await copy(out);
  else if (command === "pool")
    await pool(Number(count ?? 10), only?.split(","));
  else await select(Number(count ?? 10_000));
} finally {
  await db.end();
}
