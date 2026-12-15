import { text } from "node:stream/consumers";
import { createApproaches, createFusions } from "@matcher/approaches";
import { temporalWeight } from "@matcher/core";
import {
  createDocumentStore,
  createPool,
  createSummaryStore,
  storedTranscripts,
} from "@matcher/db";
import { createDownloader } from "@matcher/download";
import { createAbstractGenerator } from "@matcher/models";
import { explain, explainSource } from "./explain.ts";
import { createMcpHttpServer } from "./http.ts";
import { explainKeyword } from "./keyword-explain.ts";
import { createMatchService } from "./match.ts";
import { explainSemantic } from "./semantic-explain.ts";
import { createDocumentSummarizer } from "./summaries.ts";

const port = Number(process.env.MCP_PORT ?? 3000);
// A wrong TEMPORAL_WEIGHT stops this program here, not at its first match.
temporalWeight();
// A search that runs longer is answered as degraded, instead of holding the database.
const SEARCH_TIMEOUT_MS = 10_000;
const pool = createPool(undefined, SEARCH_TIMEOUT_MS);
const downloader = createDownloader({ transcript: storedTranscripts(pool) });
// Matchers read their indexes; the summarizer can download full text and persist generated text.
const approaches = createApproaches({
  db: pool,
  downloader,
});
// `node src/main.ts explain` answers the one `match_journey` request on stdin with the steps
// of the match, `node src/main.ts get_source` the one `get_source` request; both without a
// server. The debug UI runs them (debug/README.md).
const command = process.argv[2];
const streamSemantic =
  command === "semantic_explain" && process.argv[3] === "--stream";
const evidence =
  command === "semantic_explain" || command === "keyword_explain";
const once = command === "explain" || command === "get_source" || evidence;
// Such a command has no next request that could get a summary written after its answer: it
// waits for the summaries, as long as the debug UI allows (MATCH_TIMEOUT in debug/matching.py),
// and ends one that is still being written.
const ONCE_SUMMARY_WAIT_MS = 180_000;
const answered = new AbortController();
// Without a generator the server writes no summaries.
const generator = evidence ? undefined : createAbstractGenerator();
const service = createMatchService(
  [...approaches, ...createFusions(approaches, pool)],
  createDocumentStore(pool),
  undefined,
  generator &&
    createDocumentSummarizer({
      store: createSummaryStore(pool),
      downloader,
      generator,
      signal: once ? answered.signal : undefined,
    }),
  Number(process.env.SUMMARY_THRESHOLD_CHARACTERS || 2_000),
  once ? ONCE_SUMMARY_WAIT_MS : undefined,
);

if (once) {
  const writeRecord = (record: unknown) => console.log(JSON.stringify(record));
  const heartbeat = streamSemantic
    ? setInterval(() => writeRecord({ type: "heartbeat" }), 5_000).unref()
    : undefined;
  try {
    const request: unknown = JSON.parse(await text(process.stdin));
    const answer =
      command === "explain"
        ? await explain(service, request)
        : command === "semantic_explain"
          ? await explainSemantic(
              pool,
              process.env.SEMANTIC_MODEL ?? "",
              request,
              streamSemantic
                ? (data) => writeRecord({ type: "progress", data })
                : undefined,
            )
          : command === "keyword_explain"
            ? await explainKeyword(pool, request)
            : await explainSource(service, request);
    writeRecord(streamSemantic ? { type: "result", data: answer } : answer);
  } finally {
    clearInterval(heartbeat);
    answered.abort();
    await pool.end();
  }
} else {
  createMcpHttpServer(service).listen(port, "127.0.0.1", () => {
    console.log(`MCP server listening on http://127.0.0.1:${port}/mcp`);
  });
}
