# Software architecture

The Patient Journey Matcher is an MCP server (Model Context Protocol) for the AIlixir app. A client sends a patient journey (dated events such as diagnoses and operations) and gets back papers, preprints, videos and podcast episodes that fit the latest event. Data is collected and indexed in nightly batch jobs; a query searches the prepared index.

Contents: [1 Runtime components](#1-runtime-components) · [2 Code components](#2-code-components) · [3 Technology stack](#3-technology-stack) · [4 Explanation of the diagrams and choices](#4-explanation-of-the-diagrams-and-choices). The sprint 2 version of this page is frozen in [`Deliverables/sprint-02/software-architecture.pdf`](../../Deliverables/sprint-02/software-architecture.pdf).

## 1 Runtime components

What runs and who uses whom, read from left to right. The crawler copies metadata from the data sources into PostgreSQL, and the transcription job turns podcast audio without a transcript into text for the indexes. Each matching approach (keyword, graph and the optional `ai_summary`) has two parts: an indexer, which the indexer job runs after the crawls to build the approach's index, and a matcher, which the MCP server runs when a client calls `match_journey`. The server also offers combinations of these matchers, which have no index of their own. The optional model services run the local models: the encoders of `ai_summary`, the reranker of the combinations, the model that writes summaries and the classifier that the classification job asks for the disease classes of each document. The steps are explained in [section 4](#runtime-view).
Notation: UML component diagram; `{…}` says how and when a component runs, a labelled compartment what it offers or holds (MCP tools, schemas, models).

![Runtime components](architecture/runtime-view.svg)

`match_journey` takes the patient as a journey, a list of dated events, or as a patient graph, as the SS26 pipeline of the AIlixir app builds it with Graphiti (SS26: the AMOS project for AIlixir in the summer semester 2026). From a graph, the server derives one event per day for every matcher and keeps the graph for the relations that the graph matcher compares. All fields: [MCP interface](../user/mcp-interface.md).

## 2 Code components

How the code is split into packages, as a UML package diagram. The crawler is one uv project that runs on Crawlee for Python; the matcher is a pnpm workspace of packages named `@matcher/<name>`, and `mcp-server` serves the tools with the MCP TypeScript SDK ([technology stack](#3-technology-stack)). The crawler is shown with its main modules; helpers such as `models` and `http`, and imports of single constants, are left out. The matcher packages form three layers, and between layers the dependencies only point to the right. The interface of an approach, `Approach` with its `Indexer` and `Matcher`, is in `core`; each package in `algorithms/` implements it, and `approaches` creates them and gives the list to the programs.

![Code components](architecture/code-view.svg)

## 3 Technology stack

Only what the code uses today. Versions are pinned in `crawler/uv.lock`, `matcher/pnpm-lock.yaml` and, for the scripts of the local models, the lockfiles in `scripts/`; the models and their revisions are in the [model catalog](../../matcher/models/models.json). The [SBOM](../build-deploy/build.md#sbom) lists every package with its version and licence.

| Area | Technology | Used for | Licence |
|---|---|---|---|
| **Crawler** | Python 3.12, uv | Language, dependencies and lockfile | PSF-2.0; MIT or Apache-2.0 |
| | Crawlee for Python | Request queue with deduplication and retries | Apache-2.0 |
| | Biopython (Entrez), arxiv, google-api-python-client | PubMed, arXiv and YouTube Data API clients | Biopython (BSD-style), MIT, Apache-2.0 |
| | requests, python-dotenv, PyYAML, pydantic, py3langid | HTTP, `.env` loading, topic files, record validation, language detection | Apache-2.0, BSD-3-Clause, MIT, MIT, BSD-3-Clause |
| | asyncpg | Writing to PostgreSQL | Apache-2.0 |
| | Kev, with the model Kev-9B, on the GPU VM only | Document classes (`make classify`) | Apache-2.0 |
| **Storage** | PostgreSQL 18 | Documents, run log and the indexes of the approaches; pgvector stores the vectors of `ai_summary` | PostgreSQL |
| | pg_textsearch | BM25 ranking for the keyword index | PostgreSQL |
| **Matcher** | TypeScript on Node.js 24, pnpm | Language, workspace and lockfile | Apache-2.0, MIT, MIT |
| | MCP TypeScript SDK (`@modelcontextprotocol/server`, `/node`) | MCP server over Streamable HTTP | Apache-2.0 |
| | zod | Tool schemas, journey validation | MIT |
| | pg (node-postgres) | Database access | MIT |
| | htmlparser2, unpdf (pdf.js) | Text of XML, HTML and PDF full texts | MIT; pdf.js Apache-2.0 |
| | @orama/stemmers | English word stems for the term proximity bonus of keyword | Apache-2.0 |
| | pywhispercpp (whisper.cpp), miniaudio, with a Whisper model | Offline speech-to-text for podcast audio in the transcription job (`make transcribe`) | MIT; the models MIT |
| | PyTorch, Transformers, with the models Qwen3-Embedding-0.6B, BGE-M3 and Qwen3-Reranker-4B | Local encoder for the optional semantic matching (`make index-ai`) and reranker for `graph_keyword_rerank` and `ai_summary_rerank` | BSD-3-Clause, Apache-2.0; the models Apache-2.0, MIT |
| | llama.cpp (llama-cpp-python), with the models Gemma 4 E2B in 4 bits and Qwen3-Reranker-4B in 8 bits | Local summaries of long or missing abstracts; the reranker on a Mac | MIT; the models Apache-2.0 |
| **Build and test** | Docker Compose | PostgreSQL and one crawler container per data source | Apache-2.0 |
| | pytest, mypy, Ruff · Vitest, Biome | Tests, type checks, lint and format | MIT; Biome MIT or Apache-2.0 |
| | Make | One command per task: build, test, run ([make targets](../build-deploy/build.md)) | GPL-3.0; a build tool, not part of the product |
| | GitHub Actions | Checks on every pull request | service terms |
| **Development tools** | MCP Inspector | Manual calls to the MCP server | MIT / Apache-2.0 |
| | Debug UI (`debug/`) | Browse the database, the index and the matcher | MIT (this repository) |
| | graphiti-core, Kuzu, Gemini (in `tools/patient-graph/`) | `make graph`: patient graphs from the synthetic documents | Apache-2.0, MIT, service terms |

## 4 Explanation of the diagrams and choices

### Runtime view

1. **Crawl.** Every night one crawler job per data source runs the queries of the [topic files](../../crawler/README.md#topic-files) and upserts metadata and links into `documents`; full texts are never stored.
2. **Index.** After the crawls, the indexer job reads the new and changed documents, downloads their full texts into memory and runs the indexer of each approach.
3. **Transcribe.** The transcription job turns podcast audio without a transcript into text for the indexes. It runs offline with Whisper, on idle processor time or on the GPU VM, and the indexer never waits for it.
4. **Match.** A client calls `match_journey` and names an approach or a combination with `algorithm`; the latest event is the focus, older events are context. Where summaries are switched on, a model service writes a summary for each result whose abstract is long or missing; the database keeps it for later requests.

   By default the history bonus starts at 20% and halves every 365 days before the focus date. Set `TEMPORAL_BONUS_ENABLED=false` in the [root configuration](../../.env.example) to disable it across all methods. Restart the server after changing these settings. Graph matching weights past facts and keeps its existing priority for current therapy. Fusion combines the resulting ranks. Semantic search and both rerankers use the most recent event whose label, diagnosis, drug, procedure or test matches a phrase in the title or subject labels. This can miss translations and synonyms. The bonus applies once to the cosine similarity or the reranker probability before normalization.

5. **Fetch.** `get_source` returns the links to a source's files at its origin; the client downloads them itself.
6. **Classify.** A nightly job stores the disease classes of each document; the matcher does not use them yet.

| `algorithm` | Ranks by | Needs |
|---|---|---|
| `keyword` | BM25 on the words a source shares with the journey ([keyword matching](keyword-matching.md)) | its index |
| `graph` | Shared medical concepts and `treats` relations ([graph matching](graph-normalization.md)) | its index |
| `ai_summary` | Nearness of journey and metadata as vectors ([semantic matching](../../matcher/README.md#semantic-matching)) | its index, an encoder |
| `graph_keyword` | Graph and keyword, merged by rank fusion | both indexes |
| `graph_keyword_rerank`, `ai_summary_rerank` | The first 20 of `graph_keyword` or of `ai_summary`, reordered by the reranker | also the reranker |

Without `algorithm` the server answers with keyword. The [debug UI](../../debug/README.md) (`make debug`) shows each step with real data. On the servers, one VM runs PostgreSQL and the crawlers in Docker, and the jobs and the MCP server as systemd services; a second VM with a GPU runs the model services ([deployment](../build-deploy/deployment.md)).

### Code view

- The crawler (Python) and the matcher (TypeScript) share no code; their contract is the database schema in `db/init/`. Each approach creates the schema of its own index.
- Approaches are plug-ins: each package in `algorithms/` implements the `Approach` interface of `core`, and the programs know them only through the list in `approaches` ([adding an approach](../../matcher/algorithms/README.md)).
- The combinations have no package of their own: `createFusions` in `approaches` makes them from the matchers of the approaches, with `createFusedMatcher` of `core` for the rank fusion and `createRerankedMatcher`, a wrapper around any matcher, for the reranking.
- `models` holds the clients of the model services and the model catalog. The encoder serves `ai_summary`, the reranker the wrapper, and the summary generator the MCP server, for the results of every algorithm.
- `evaluation` imports no other package: it scores saved `match_journey` results against relevance judgments ([matching evaluation](../../research/matching-evaluation.md)).
- Not drawn: further commands of the crawler such as `harvest` and `classify`, the Python scripts of the local models in `scripts/`, and the helper tool [`tools/patient-graph/`](../../tools/patient-graph/README.md). What each package holds: [crawler](../../crawler/README.md), [matcher](../../matcher/README.md#packages).

### Choices

- **Python crawler, TypeScript matcher.** Required by the project description; the `documents` table is the interface between the two.
- **Own crawler on Crawlee instead of the JValue crawler.** Our sources are search APIs that return single records; JValue walks file trees ([crawler evaluation](../../Deliverables/sprint-02/crawler-evaluation.md)).
- **Metadata only.** Storing full texts is expensive and often not allowed by their licences, so indexes hold derived data and clients fetch the originals themselves. A transcript of podcast audio is kept only until every index has read it.
- **One PostgreSQL server** for documents and indexes, with BM25 ranking from pg_textsearch and vectors in pgvector: one service to run and back up.
- **Three approaches, one answer.** How the server found its matches does not matter to a client; which way ranks best is an internal question that `evaluation` answers on the benchmark.
- **Combinations of the approaches.** The fusion and the reranked variants reuse the three indexes, so trying one costs no new index. On the benchmark the reranker improves both lists it reorders, and reranked `ai_summary` ranks best so far (preliminary until its run on the VMs); the term proximity bonus of keyword showed no gain beyond chance and stays off ([approach comparison](../../research/approach-comparison-summary.md), [reranked AI summary](../../research/ai-summary-reranking.md)). The reranked variants are planned as the server's own choice; today it is keyword, which needs only the database.
- **No copyleft licences in the product** (course rule), for example asyncpg instead of psycopg (LGPL).
- **Health data.** The server does not store or log journeys; development uses only [synthetic patients](../../patientdata/patientdata.md).
- **Authentication.** The server accepts only local calls today; a layer for the AIlixir backend is planned.
- **Non-commercial use.** The project is non-profit, so sources are used as far as their licences allow non-commercial use ([data sources](sources.md)).
