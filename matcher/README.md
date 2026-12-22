# Matcher

The TypeScript side: MCP server, indexer job, transcription job and matching approaches, as one pnpm workspace. Packages and how they depend on each other: [code components](../Documentation/design/architecture.md#2-code-components); commands: [build](../Documentation/build-deploy/build.md#development); adding an approach: [matching approaches](algorithms/README.md).

## Dependencies

```text
mcp-server, indexer  →  approaches  →  algorithms/*  →  core, db, download, models, terminology
demo                 →  mcp-server (its contract), approaches
transcriber          →  db, download
evaluation           (no matcher package)
```

Programs reach the approaches only through `approaches` and the contracts in `core`; they also use `db`, `download` and `models` directly. Approaches import neither each other nor the programs; `core`, `db`, `download` and `terminology` import no other matcher package, `models` only the types of `core`. A package can only import what its `package.json` lists.

## Packages

| Package                                | Holds                                                                                                                                                                                                                                                                                                       |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mcp-server`, `indexer`, `transcriber` | The programs: the MCP server, the indexer job and the transcription job                                                                                                                                                                                                                                     |
| `demo`                                 | The [demo UI](#demo-ui): a page and a small server that hands its requests to the MCP server                                                                                                                                                                                                                |
| `evaluation`                           | Scores saved `match_journey` results against relevance judgments ([matching evaluation](../research/matching-evaluation.md))                                                                                                                                                                                |
| `approaches`                           | The list of the approaches and of their combinations (`createApproaches`, `createFusions`), and the wrapper that reorders the first hits of any matcher with the reranker (`createRerankedMatcher`)                                                                                                         |
| `algorithms/*`                         | One package per approach ([matching approaches](algorithms/README.md))                                                                                                                                                                                                                                      |
| `core`                                 | The interfaces of an approach and rank fusion (`createFusedMatcher`)                                                                                                                                                                                                                                        |
| `models`                               | The clients of the local models: the encoder of `ai_summary` (`createEncoder`), the reranker (`createReranker`) and the generator of the summaries (`createAbstractGenerator`). Their catalog [`models.json`](models/models.json) is shared with the worker [`scripts/semantic.py`](../scripts/semantic.py) |
| `db`                                   | Connects to PostgreSQL (`createPool`, a pool of reusable connections for `DATABASE_URL`), reads documents (`DocumentStore`) and stored transcripts (`storedTranscripts`), and feeds each index its new and changed documents (`indexChangedDocuments`)                                                      |
| `download`                             | Downloads full texts and audio (`Downloader`), reads their text (`extractText`) and transcribes audio (`createTranscriber`)                                                                                                                                                                                 |
| `terminology`                          | The German MeSH with its ICD-10 mappings (`mesh`, `icdToMesh`) and the name lookup that the keyword and graph approaches share (`normalizeName`, `nameIndex`, `phraseLookup`)                                                                                                                               |

## Rules

- **Files are named after their content** (`contracts.ts`, `downloader.ts`); programs start in `src/main.ts` (`evaluation`: `src/cli.ts` and `src/compare-cli.ts`); `index.ts` only re-exports (as in `db`).
- **Factories get their dependencies:** `createX(dependencies)`; only `main.ts` creates the database pool and the downloader.
- **Tests sit next to the code** (`x.test.ts`); database tests use `createTestDatabase()`, skip without `TEST_DATABASE_URL` and must run on CI.
- **Checks:** `pnpm lint`, `pnpm typecheck` (strict, no unused code) and `pnpm test`; `make test` and CI run them.

## Demo UI

Shows a match to an audience. `make -j2 start demo` starts the MCP server and the page on http://127.0.0.1:8770; for the AI approaches, run `make start-ai` and `make demo` in two terminals. The page is a client like any other: it shows what `match_journey` and `get_source` answer, and stores nothing.

- **Patient:** a synthetic journey of [`patientdata/`](../patientdata/patientdata.md), or your own `timeline.json` or `graph.json`, chosen or dropped on the page. Synthetic data only.
- **Current event:** drag the ring, click an event, use the arrow keys or a clicker, or play the journey; the sources follow. The address keeps the place, so a reload returns to it.
- **Why a source fits:** point at a source to see which events its terms come from, open it for its summary and files.
- **Which approach is best:** Benchmark shows the ranking quality and response time of each approach from the [comparison of the approaches](../research/approach-comparison-summary.md).

Limits:

- An approach that names no `matched_terms`, such as `ai_summary`, cannot be traced to events; the page shows its `explanation` instead.
- The row of an event follows from the words of its `type`; a type without a known word counts as a visit.
- The graph shows up to 11 facts on each side, the latest ones, and none about who treated the patient.
- Labels stay in the language of the file. Pictures and episodes load from their origin, so they need the internet.

## Semantic matching

From the repository root:

```sh
make index-ai   # build Qwen and BGE-M3 indexes; rerun after new crawls
make debug-ai   # start the encoder, MCP server and debug UI
```

These commands prepare dependencies, models and the database; they need Linux, macOS or WSL. The first index build can take time; interrupted builds resume. Open the printed URL and choose an encoder under Index › AI or the AI algorithm on the Matcher screen. Ctrl+C stops the services. `make start-ai` runs the encoder and MCP server alone.

Semantic matching uses titles, abstracts or descriptions and subjects, capped at 512 tokens. By default, `make debug-ai` and `make start-ai` also load Gemma 4 E2B in Google's 4-bit build (3.4 GB, run by llama.cpp), which generates summaries for matched abstracts over the configured character threshold (2,000 by default), or from downloadable full text when an abstract is missing. Plain `make start` uses Gemma if `SUMMARY_URL` or `SEMANTIC_URL` names such a worker. Set `SUMMARY_PROVIDER=gemini`, `GEMINI_API_KEY`, and optionally `GEMINI_MODEL` to use Google's Gemini API. Set `SUMMARY_PROVIDER=none` for no summaries and no summary model in memory. See [settings](../.env.example). Generated summaries are labelled and [stored for reuse](../Documentation/design/storage.md). Without the generator or readable full text, results keep their source abstract when available. MCP uses `algorithm: "ai_summary"` with the server's configured encoder.

**Combinations.** `graph_keyword` merges graph and keyword by rank fusion and needs no setting. With `RERANK_MODEL` set to a reranker of [`models.json`](models/models.json), the encoder's worker also serves that reranker, and `match_journey` offers `graph_keyword_rerank` and, with an encoder (`SEMANTIC_MODEL`), `ai_summary_rerank`: the first 20 of `graph_keyword` or of `ai_summary`, or `limit` if larger, reordered by the reranker's probability that each title, abstract and subject list fits the journey, both cut to 512 tokens. `qwen-4b` is the bf16 build for an NVIDIA GPU; `RERANK_MODEL=qwen-4b-q8` takes its 8-bit build, run by llama.cpp, for a Mac without one. When the reranker does not answer, the results keep the order of `graph_keyword` or `ai_summary` and are marked `degraded`.

The local models use a GPU when they find one, an NVIDIA one or that of a Mac, on our server [the GPU VM](../Documentation/build-deploy/deployment.md#the-gpu-vm); `SEMANTIC_DEVICE` and `SUMMARY_DEVICE` name another device ([settings](../.env.example)). To try another model, add it to [`models/models.json`](models/models.json) and name it: `make index-ai SEMANTIC_MODELS=<name>` for an encoder, which gets an index of its own, `SUMMARY_MODEL=<name>` for a summary model.

With the encoder running and `TEST_DATABASE_URL` set, `SEMANTIC_SMOKE=1 pnpm exec vitest run mcp-server/src/semantic-live.test.ts` from `matcher/` checks real-model indexing on a small synthetic fixture.
