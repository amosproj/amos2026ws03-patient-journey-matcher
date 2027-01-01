// Benchmark v1 (#90): run the matchers on the benchmark points, time them, choose the documents
// of the corpus snapshot and copy them into a database of their own. Steps:
// research/benchmark-dataset.md.
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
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
// Read once, so that a timed call does not wait for the file.
const timelines = new Map();
function timeline(journey) {
  if (!timelines.has(journey))
    timelines.set(
      journey,
      json(path.join(root, "patientdata", journey, "timeline.json")),
    );
  return timelines.get(journey);
}

const corpusFile = path.join(
  root,
  "matcher/evaluation/benchmark/v1/corpus.tsv",
);
const [command, out, count, only] = process.argv.slice(2);
if (
  !["pool", "latency", "check", "select", "copy", "freeze"].includes(command) ||
  (!out && command !== "freeze") ||
  !process.env.DATABASE_URL
)
  throw Error(
    "Usage: DATABASE_URL=... [SEMANTIC_MODELS=qwen,bge] node scripts/benchmark-v1.mjs pool OUT [LIMIT [VARIANT,...]] | latency OUT [REPEATS [VARIANT,...]] | check RUNS | select OUT [SIZE] | copy TARGET_DATABASE_URL | freeze",
  );
const { points } = await loadBenchmark();
const { createPool } = await source("db/src/index.ts");
const db = createPool(process.env.DATABASE_URL);

// The MCP tool over every variant of the matchers on `database` (createVariants of the registry):
// one server and client per set of matchers, as a server runs one encoder.
async function connect(database, cacheMs) {
  const require = createRequire(path.join(matcher, "mcp-server/package.json"));
  const { Client } = require("@modelcontextprotocol/client");
  const { InMemoryTransport } = require("@modelcontextprotocol/server");
  const { createVariants } = await source("approaches/src/registry.ts");
  const { createDocumentStore } = await source("db/src/index.ts");
  const { createDownloader } = await source("download/src/downloader.ts");
  const { createMatchService } = await source("mcp-server/src/match.ts");
  const { buildServer } = await source("mcp-server/src/server.ts");
  const { sets, variants } = createVariants({
    db: database,
    downloader: createDownloader(),
  });
  const clients = [];
  for (const matchers of sets) {
    const client = new Client({ name: "benchmark-v1", version: "1" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await buildServer(
      createMatchService(matchers, createDocumentStore(database), cacheMs),
    ).connect(serverSide);
    await client.connect(clientSide);
    clients.push(client);
  }
  return {
    variants: variants.map((v) => ({ ...v, client: clients[v.set] })),
    close: () => Promise.all(clients.map((client) => client.close())),
  };
}

// The variants named on the command line, by variant or by algorithm; all of them for none.
const chosen = (variants, names) =>
  names
    ? variants.filter(
        ({ name, algorithm }) =>
          names.includes(name) || names.includes(algorithm),
      )
    : variants;

// match_journey for one point. An approach without an index in this database answers
// NOT_AVAILABLE: undefined then, so the caller leaves it out.
async function match(client, point, algorithm, limit) {
  const reply = await client.callTool({
    name: "match_journey",
    arguments: {
      journey: { ...(await timeline(point.journey)), as_of: point.as_of },
      algorithm,
      limit,
    },
  });
  if (!reply.isError) return reply.structuredContent;
  const error = JSON.parse(reply.content[0].text);
  if (error.error_code !== "NOT_AVAILABLE")
    throw Error(`${point.id}/${algorithm}: ${error.message}`);
  console.log(`${algorithm}: ${error.message}`);
}

// The first LIMIT results of every variant, or of the named ones, for every point, one file
// each, as `pnpm evaluate` reads them: OUT/<variant>/<point id>.json.
async function pool(limit, names) {
  const { variants, close } = await connect(db);
  for (const { name, algorithm, client } of chosen(variants, names)) {
    for (const point of points) {
      const answer = await match(client, point, algorithm, limit);
      if (!answer) break;
      if (answer.degraded) throw Error(`${point.id}/${name}: degraded result`);
      const results = answer.results.map(({ rank, source_id, title }) => ({
        rank,
        source_id,
        title,
      }));
      await write(
        path.join(out, name, `${point.id}.json`),
        `${JSON.stringify({ algorithm, results }, null, 2)}\n`,
      );
    }
  }
  await close();
}

// Whether this database gives the first 10 of RUNS/<variant>/<point id>.json, as `pool` writes them,
// for every variant it has an index of: the check of a snapshot that was built, cloned or got a
// new index. A variant without an index here is named and left out. A list that differs, or a
// variant with an index and no stored list to compare, sets the exit code.
async function check(runs) {
  const { variants, close } = await connect(db);
  let compared = 0;
  for (const { name, algorithm, client } of variants) {
    const differ = [];
    let equal = 0;
    let unstored = 0;
    let available = true;
    for (const point of points) {
      const answer = await match(client, point, algorithm, 10);
      if (!answer) {
        available = false;
        break;
      }
      if (answer.degraded) throw Error(`${point.id}/${name}: degraded result`);
      const results = answer.results.map(({ rank, source_id, title }) => ({
        rank,
        source_id,
        title,
      }));
      const stored = await readFile(
        path.join(runs, name, `${point.id}.json`),
        "utf8",
      ).catch(() => undefined);
      if (stored === undefined) unstored++;
      else if (
        stored === `${JSON.stringify({ algorithm, results }, null, 2)}\n`
      )
        equal++;
      else differ.push(point.id);
    }
    if (!available) {
      console.log(`${name}: no index in this database`);
      continue;
    }
    console.log(
      `${name}: ${equal} of ${points.length} lists as stored${differ.length ? `; different: ${differ.join(", ")}` : ""}${unstored ? `; ${unstored} not stored` : ""}`,
    );
    compared += equal + differ.length;
    if (differ.length > 0 || equal + differ.length === 0) process.exitCode = 1;
  }
  await close();
  if (compared === 0) {
    console.log(`No list compared: is ${runs} the folder of the lists?`);
    process.exitCode = 1;
  }
}

// The statement timeout of the MCP server (SEARCH_TIMEOUT_MS in mcp-server/src/main.ts).
const SEARCH_TIMEOUT_MS = 10_000;

// How long match_journey takes for every variant on this database: the round trip of the MCP
// tool with the server's statement timeout and without its answer cache. One pass over the
// points that is not timed, except for the first call of each variant, then REPEATS timed ones.
// Within a pass every point is asked of every variant, in an order that turns with each call, so
// a slower or faster stretch of the machine falls on all variants alike. A variant without an
// index here is left out; a degraded answer (a search over the timeout) counts with its time.
// Writes OUT/latency-<database>.json, one session of every variant; named variants are only
// printed, as a file must not mix sessions.
async function latency(repeats, names) {
  const timed = createPool(process.env.DATABASE_URL, SEARCH_TIMEOUT_MS);
  const round = (ms) => Math.round(ms * 10) / 10;
  try {
    const { variants, close } = await connect(timed, 0);
    const { rows } = await timed.query(
      "SELECT current_database() AS name, (SELECT count(*)::int FROM documents) AS documents",
    );
    const [{ name: database, documents }] = rows;
    // What the times depend on: kept with the file and with each variant.
    const conditions = {
      measured_at: new Date().toISOString(),
      documents,
      cpu: os.cpus()[0]?.model,
      cores: os.cpus().length,
      memory_gb: Math.round(os.totalmem() / 2 ** 30),
      load_average: os.loadavg().map((load) => Math.round(load * 100) / 100),
      node: process.version,
      statement_timeout_ms: SEARCH_TIMEOUT_MS,
      points: points.length,
      repeats,
      order: "turns with each call",
    };
    let active = chosen(variants, names);
    const times = new Map(
      active.map(({ name }) => [
        name,
        new Map(points.map(({ id }) => [id, []])),
      ]),
    );
    const first = new Map();
    const degraded = new Map(active.map(({ name }) => [name, 0]));
    let call = 0;
    for (let pass = 0; pass <= repeats; pass++) {
      for (const point of points) {
        await timeline(point.journey);
        const shift = call++ % active.length;
        for (const variant of [
          ...active.slice(shift),
          ...active.slice(0, shift),
        ]) {
          const start = performance.now();
          const answer = await match(
            variant.client,
            point,
            variant.algorithm,
            10,
          );
          const ms = performance.now() - start;
          if (!answer) {
            active = active.filter((other) => other !== variant);
            continue;
          }
          if (!first.has(variant.name)) first.set(variant.name, ms);
          if (pass === 0) continue;
          if (answer.degraded)
            degraded.set(variant.name, degraded.get(variant.name) + 1);
          times.get(variant.name).get(point.id).push(ms);
        }
      }
    }
    await close();
    const measured = {};
    for (const { name } of active) {
      const all = [...times.get(name).values()].flat().sort((a, b) => a - b);
      const percentile = (p) => round(all[Math.ceil(p * all.length) - 1]);
      measured[name] = {
        calls: all.length,
        degraded: degraded.get(name),
        first_call_ms: round(first.get(name)),
        p50_ms: percentile(0.5),
        p95_ms: percentile(0.95),
        mean_ms: round(all.reduce((sum, ms) => sum + ms, 0) / all.length),
        max_ms: round(all.at(-1)),
        conditions,
        // The median of each point, to see which journeys are slow.
        median_ms: Object.fromEntries(
          [...times.get(name)].map(([id, ms]) => [
            id,
            round(ms.sort((a, b) => a - b)[Math.floor(ms.length / 2)]),
          ]),
        ),
      };
    }
    console.log(`${documents} documents in ${database}`);
    console.table(
      Object.fromEntries(
        Object.entries(measured).map(
          ([name, { conditions: _, median_ms: __, ...summary }]) => [
            name,
            summary,
          ],
        ),
      ),
    );
    if (names) {
      console.log(
        "Named variants are only printed: a latency file holds one session of every variant.",
      );
      return;
    }
    const file = path.join(out, `latency-${database}.json`);
    await write(
      file,
      `${JSON.stringify({ database, measured_to: new Date().toISOString(), variants: measured }, null, 2)}\n`,
    );
    console.log(`written to ${file}`);
  } finally {
    await timed.end();
  }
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
// applied), with their transcripts and what the indexes hold of their current
// version: the full texts, the graph index and the embeddings of every encoder of
// models.json, and their classes. Any other document gets a skipped full text row, so no indexer
// downloads anything for it. The source is the full database, while its documents
// still equal corpus.tsv, or a snapshot. From a snapshot the copy is complete: only
// the keyword index is built after it, and nothing is asked of PubTator3 or an
// encoder (research/benchmark-dataset.md).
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
    const { ensureGraphSchema } = await source(
      "algorithms/graph/src/schema.ts",
    );
    await ensureGraphSchema(into);
    const current = `document_changed_at = (SELECT ${VERSION} FROM documents d WHERE d.id = t.document_id)`;
    const tables = [
      ["documents", "id = ANY($1)"],
      ["transcripts", "document_id = ANY($1) AND status <> 'failed'"],
      [
        "keyword.full_texts",
        `document_id = ANY($1) AND status <> 'failed' AND ${current}`,
      ],
      // As the source has the papers, with a retry that is due: the graph indexer would ask
      // PubTator3 for those again and could get other annotations than were graded.
      ["graph.documents", `document_id = ANY($1) AND ${current}`],
    ];
    // A snapshot from before the classes has no table of them.
    const { rows: classes } = await db.query(
      "SELECT to_regclass('public.document_classes') IS NOT NULL AS exists",
    );
    if (classes[0].exists)
      tables.push(["document_classes", "document_id = ANY($1)"]);
    else console.log("document_classes: not in the source");
    // The embeddings of every encoder of models.json that the source has an index of, so that
    // only documents without one are encoded again; the table as its indexer creates it.
    const { configuration } = await source("models/src/encoder.ts");
    const { indexTable } = await source(
      "algorithms/ai-summary/src/schema.ts",
    );
    const catalog = await json(path.join(matcher, "models/models.json"));
    const embeddings = [];
    const { rows: marked } = await db.query(
      "SELECT to_regclass('ai_summary.ready') IS NOT NULL AS exists",
    );
    for (const model of Object.keys(catalog.encoders.models)) {
      const name = indexTable(model);
      const { rows } = await db.query(
        `SELECT to_regclass($1) IS NOT NULL AS indexed, ${marked[0].exists ? "EXISTS (SELECT FROM ai_summary.ready WHERE index_table = $1)" : "false"} AS ready`,
        [name],
      );
      if (!rows[0].indexed) {
        console.log(`${model}: no index in the source`);
        continue;
      }
      await into.query(`
        CREATE SCHEMA IF NOT EXISTS ai_summary;
        CREATE TABLE IF NOT EXISTS ai_summary.ready (index_table text PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS ${name} (
          document_id text PRIMARY KEY REFERENCES public.documents(id) ON DELETE CASCADE,
          document_changed_at timestamptz NOT NULL,
          embedding vector(${configuration(model).dimensions})
        )`);
      tables.push([name, `document_id = ANY($1) AND ${current}`]);
      embeddings.push({ model, name, ready: rows[0].ready });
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
    await into.query("REFRESH MATERIALIZED VIEW graph.concept_names");
    const copied = await corpusLines(into, ids);
    if (copied.join("\n") !== expected.join("\n"))
      throw Error("The copied documents differ from corpus.tsv");
    console.log(`${copied.length} documents copied, all as in corpus.tsv`);
    // What is complete needs no indexer: an encoder index is ready when the source's was and
    // every document has a current embedding; the graph index when every document has a row.
    const { rows: graph } = await into.query(
      "SELECT count(*)::int AS rows FROM graph.documents",
    );
    console.log(
      `graph: ${graph[0].rows} of ${ids.length} documents${graph[0].rows < ids.length ? ", the rest with make index APPROACHES=graph, which asks PubTator3" : ""}`,
    );
    for (const { model, name, ready } of embeddings) {
      const { rows } = await into.query(
        `SELECT count(*)::int AS vectors FROM ${name} WHERE embedding IS NOT NULL`,
      );
      const complete = ready && rows[0].vectors === ids.length;
      if (complete)
        await into.query(
          "INSERT INTO ai_summary.ready VALUES ($1) ON CONFLICT DO NOTHING",
          [name],
        );
      console.log(
        `${model}: ${rows[0].vectors} of ${ids.length} embeddings${complete ? ", ready" : ", the rest with make index-ai"}`,
      );
    }
  } finally {
    await into.end();
  }
}

// Makes this database read-only for every new session, as a snapshot must stay. Only a database
// with as many documents as corpus.tsv is frozen, so that the DATABASE_URL of the full database
// cannot freeze it. One run that adds an index has `options=-c default_transaction_read_only=off`
// in its own DATABASE_URL.
async function freeze() {
  const expected =
    (await readFile(corpusFile, "utf8")).trim().split("\n").length - 1;
  const { rows } = await db.query(
    "SELECT format('ALTER DATABASE %I SET default_transaction_read_only = on', current_database()) AS statement, current_database() AS name, (SELECT count(*)::int FROM documents) AS documents",
  );
  const [{ statement, name, documents }] = rows;
  if (documents !== expected)
    throw Error(
      `${name} holds ${documents} documents, corpus.tsv ${expected}: only a snapshot is frozen`,
    );
  await db.query(statement);
  console.log(`${name} is read-only for every new session`);
}

try {
  if (command === "copy") await copy(out);
  else if (command === "freeze") await freeze();
  else if (command === "check") await check(out);
  else if (command === "pool")
    await pool(Number(count ?? 10), only?.split(","));
  else if (command === "latency")
    await latency(Number(count ?? 5), only?.split(","));
  else await select(Number(count ?? 10_000));
} finally {
  await db.end();
}
