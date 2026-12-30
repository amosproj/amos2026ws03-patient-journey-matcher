# Build, run and test

Run the commands from the repository root. Each `make` target runs the `uv`, `pnpm`, `docker compose` or script commands shown in the [`Makefile`](../../Makefile), so you can also run them directly. No credentials are needed, except for `make graph`.

## Prerequisites

| Tool | Version |
|---|---|
| [Git](https://git-scm.com/downloads) | any recent |
| [Docker](https://docs.docker.com/get-docker/) with Compose | any recent, for the [database](database.md) and `make sbom` |
| [uv](https://docs.astral.sh/uv/getting-started/installation/) | 0.13 or newer |
| [Node.js](https://nodejs.org/en/download) | 24 LTS |
| [pnpm](https://pnpm.io/installation) | 12, pinned in `matcher/package.json` |
| [Make](https://www.gnu.org/software/make/) | any recent |

## Make targets

| Command | What it does |
|---|---|
| `make build` | Installs the locked dependencies of `crawler/` and `matcher/`, and type-checks `matcher/` |
| `make test` | Builds, then runs the crawler and matcher checks of [CI](#ci); with the root `.env`, the database tests use the database from `make db` |
| `make test-integration` | Builds, then runs only the [end-to-end tests](#end-to-end-tests) |
| `make db` | Starts the [database](database.md) and applies `db/init/`; needs the root `.env` |
| `make seed` | Runs `make db`, then stores a sample crawl of every source ([`scripts/seed.py`](../../scripts/seed.py)) |
| `make index` | Builds, then updates the indexes of enabled approaches ([keyword](../design/keyword-matching.md), [graph](../design/graph-normalization.md), [semantic](../../matcher/README.md#semantic-matching)) |
| `WHISPER_MODEL=tiny-q5_1 make transcribe` | Builds, then runs the [transcription job](../design/keyword-matching.md#speech-to-text) until you stop it: speech-to-text for podcast audio that has no transcript, for the indexes. It reads no file until you set how many at once: [options](#options) or the debug UI |
| `make start` | Builds, then starts the MCP server on `http://127.0.0.1:3000/mcp`; needs the root `.env` |
| `make demo` | Builds, then starts the [demo UI](../../matcher/README.md#demo-ui) on `http://127.0.0.1:8770`; it asks the MCP server, so `make -j2 start demo` starts both |
| `make index-ai` | Prepares the local encoder and indexes metadata with Qwen and BGE-M3 |
| `make classify` | Sorts the documents without classes into the crawl topics with a decision model, by default Kev-9B of the [GPU VM](deployment.md#the-gpu-vm) ([document classes](../../research/document-classes.md)); settings `CLASSIFIER_*` in [`crawler/.env`](../../crawler/.env.example) |
| `make benchmark-graph` | Compares graph, keyword and their fusion on the synthetic patients, against an indexed database ([compare matchers](../../research/matching-evaluation.md#compare-matchers)) |
| `make debug-ai` | Starts the encoder, MCP server and debug UI together |
| `make start-ai` | Starts the encoder and MCP server together |
| `make debug` | Starts the [debug UI](../../debug/README.md) for the crawler, the database, the index and the matcher on `http://127.0.0.1:8765` |
| `make graph PATIENT=Patient-5` | Builds the [patient graph](../user/mcp-interface.md#patient-graph) of one synthetic patient and writes `patientdata/Patient-5/graph.json` with the [patient graph tool](../../tools/patient-graph/README.md); needs `GEMINI_API_KEY` |
| `make sbom` | Writes the [SBOM](#sbom) `sbom.spdx.json` and `sbom.cdx.json` |

## Run the matcher locally

```sh
cp .env.example .env   # choose your own POSTGRES_PASSWORD
make seed              # database plus sample documents
make index             # keyword and graph indexes; the first run is slow, see Limitations
make start             # MCP server, keep it running
```

Then call it from a second terminal with the MCP Inspector: [MCP interface, try it](../user/mcp-interface.md#try-it). To see each step of the pipeline with this data, start the [debug UI](../../debug/README.md) with `make debug`.

## Options

| Option | Effect |
|---|---|
| `make index APPROACHES=keyword` | Indexes only the named approaches |
| `MCP_PORT=3001 make start` | Starts the MCP server on another port; `make demo` asks the server on the same `MCP_PORT` |
| `DEMO_PORT=9001 make demo` | Starts the demo UI on another port |
| `POSTGRES_PORT=5433` in `.env` | Publishes the database on another port, if 5432 is taken |
| `make debug PORT=9000` | Starts the debug UI on another port |
| `DATABASE_URL=… make index`, `TEST_DATABASE_URL=… make test` | Uses another database; a variable that is set wins over `.env` |
| `YOUTUBE_API_KEY` in `crawler/.env` | `make seed` also crawls YouTube; without it, YouTube is skipped |
| `GEMINI_API_KEY` in `tools/patient-graph/.env` or the environment | Needed by `make graph` ([patient graph tool](../../tools/patient-graph/README.md)) |
| `VERTEX_LLM_MODEL=… GEMINI_PACER_MIN_INTERVAL_S=5 make graph PATIENT=Patient-5` | Another model than the default `gemini-3.5-flash-lite`, and 5 s between Graphiti's LLM calls, which make up most requests |
| `WHISPER_MODEL=base-q5_1 make transcribe WORKERS=2` | Transcribes with another [Whisper model](../../research/sources/podcasts.md#whisper-models) than the smallest recommended one (`tiny-q5_1`), and sets the number of files read at once without the debug UI |
| `cd crawler && uv run crawler refresh` | Backfills metadata languages and OpenAlex links of stored documents without crawling again; run `make index` afterwards ([refresh](../design/storage.md#refresh-stored-enrichment)) |
| `cd crawler && uv run python ../scripts/coverage.py` | After indexing: reports full-text links, read and indexed texts, pending rows and failures |
| `cd crawler && uv run crawler pubmed --topic prostate_cancer --max-results 200 --store` | Adds more documents; needs `DATABASE_URL` in `crawler/.env` ([connecting](database.md#connecting)). Run `make index` afterwards. Other sources and flags: [crawler](../../crawler/README.md) |

## Development

The Python crawler and the TypeScript matcher are separate projects with their own lockfiles. Commit `crawler/uv.lock` and `matcher/pnpm-lock.yaml` with every dependency change (`tools/patient-graph/uv.lock` for the [patient graph tool](../../tools/patient-graph/README.md), and `scripts/semantic.py.lock` and `scripts/transcribe.py.lock` for the scripts of the local models).

**Crawler (`crawler/`, Python 3.12, uv).** `uv sync --locked` installs the locked dependencies into `crawler/.venv`. Checks: `uv run pytest`, `uv run mypy src`, `uv run ruff check .`, `uv run ruff format .`. Add a dependency with `uv add <package>`, a dev tool with `uv add --dev <package>`. API keys and flags: [crawler](../../crawler/README.md).

**Matcher (`matcher/`, TypeScript, Node.js 24, pnpm workspace).** `pnpm install --frozen-lockfile` installs all packages. Checks: `pnpm typecheck`, `pnpm test`, `pnpm lint`, `pnpm test:integration`. Add a dependency to one package with `pnpm --filter @matcher/indexer add <package>`, a shared dev tool with `pnpm add -w -D <package>`. Package rules: [matcher](../../matcher/README.md).

**Database tests.** The store tests of the crawler, the database tests of the matcher packages and the end-to-end tests are skipped unless `TEST_DATABASE_URL` points to a PostgreSQL database; the root `.env` sets it for `make`.

### End-to-end tests

The tests in [`matcher/mcp-server/src/integration/`](../../matcher/mcp-server/src/integration/) run the whole workflow with the real components: the crawler stores documents in a new database, the indexer downloads and indexes their full texts, and an MCP client calls `match_journey` and `get_source` over HTTP. A local HTTP server stands in for Zenodo, PubMed, PMC, PubTator3 and the podcast feeds, so the tests need no internet access and no credentials. Run them with `make db` and `make test-integration`; `make test` and CI run them too.

Not covered: the live data sources, the quality of the ranking, the `ai_summary` approach with a real model, the combinations (except `ai_summary_rerank` while the encoder is down), reading a valid PDF, and transcribing audio with Whisper.

### CI

[`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) runs on every pull request, on every push to `main`, and on demand. The `crawler` job runs the crawler checks above, with a PostgreSQL service container for the store tests. The `matcher` job starts the database from `compose.yaml`, installs the crawler for the end-to-end tests, and runs the matcher checks above. The `sbom` job checks that the [SBOM](#sbom) still fits the lockfiles and `db/Dockerfile`. Each job stops at the first failure.

- `tools/patient-graph/` is not checked; it has only an import test (`uv run pytest` in that folder).
- The crawler tests use fakes shaped like the API responses and never call the live APIs.
- There is no vulnerability or licence scan.
- A failed check blocks merging only once a repository admin makes `crawler` and `matcher` required status checks for `main`.

### SBOM

`make sbom` writes the SBOM in SPDX 3.0 to [`sbom.spdx.json`](../../sbom.spdx.json) and in CycloneDX 1.7 to [`sbom.cdx.json`](../../sbom.cdx.json): the third-party packages that the projects need to run, from every lockfile, and PostgreSQL, pgvector and pg_textsearch from `db/Dockerfile`, each with its licence. Run it after every dependency change; the `sbom` job in CI fails until you do. How it works: [`scripts/sbom.py`](../../scripts/sbom.py).

- Not included: the operating system packages of the Docker images, Python and Node.js.
- PostgreSQL has only its major version: the image tag in `db/Dockerfile` names no minor version.
- Licences that the package metadata leaves unclear are set by hand in `scripts/sbom.py`; `make sbom` names every package that still has no SPDX licence ID.

## Limitations

- **Index before you query.** Without `make index`, `match_journey` answers `degraded: true` with no results.
- **The first `make index` is slow, mostly because of arXiv.** arxiv.org asks for 15 s between requests ([request budgets](../design/sources.md#request-budgets)), and a paper without an HTML version needs a second download, the PDF. The indexer reads 500 documents at a time from all hosts in parallel and prints its progress every minute. Ctrl+C is safe: the next run continues with the documents not read yet and retries failed downloads. Later runs read only new and changed documents.
- **A changed indexer reads only new and changed documents.** To rebuild the keyword index from scratch, drop it and run `make index`. As no index keeps a transcript, `make transcribe` then reads the podcast audio again:

  ```sh
  docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DROP SCHEMA keyword CASCADE" -c "DELETE FROM transcripts"'
  ```
- **The seed is a small sample.** Journeys on diseases it barely covers find little. How the ranking can go wrong: [keyword matching](../design/keyword-matching.md#known-limitations).
- **Local use only.** The server listens on `127.0.0.1` and has no authentication.
- **Old database volumes** may warn "collation version mismatch": [database](database.md#data-and-initialization).
