# Source crawler

Collects metadata from PubMed, arXiv, Zenodo, YouTube and podcast feeds, and can follow the
references of PubMed and arXiv papers (`--max-depth`; the scheduled runs do not). PubMed papers
get their full-text links from PMC, else open-access copies from OpenAlex. Writes JSON Lines to
stdout; with `--store` it also upserts them into PostgreSQL ([storage and
retrieval](../Documentation/design/storage.md)).

Modules in `src/crawler/`: `cli` starts a run, `runner` drives it with one scraper per data source
from `sources`, `links` follows the references of PubMed and arXiv papers, and `store` writes the
results; `harvest` reads the arXiv feed, and `classify` sorts stored documents into the topics.

## Setup

```sh
cd crawler
uv sync --locked
cp .env.example .env   # fill in the keys you need
```

`crawler/.env` holds `NCBI_ENTREZ_EMAIL` (PubMed, recommended), `NCBI_API_KEY` (optional),
`NCBI_REQUESTS_PER_SECOND`, `SEMANTIC_SCHOLAR_API_KEY` (arXiv references), `OPENALEX_API_KEY`
(optional), `YOUTUBE_API_KEY` (required for `youtube`) and `DATABASE_URL` (for `--store`);
[`.env.example`](.env.example) explains each. `make seed` from the repository root stores a
sample crawl of every source.

## Run

```sh
uv run crawler pubmed "prostate cancer" --max-results 10
uv run crawler pubmed --topic prostate_cancer
uv run crawler pubmed --topic prostate_cancer --store   # needs DATABASE_URL and `make db`
uv run crawler pubmed --all-topics --since auto --store   # continue from the last run
uv run crawler arxiv-harvest --topic prostate_cancer --since 2026-11-01   # arXiv's OAI-PMH feed
uv run crawler pubmed-refresh --store   # stored records that may have gained MeSH terms or a PMC link
docker compose run --rm crawler-pubmed   # the scheduled run, from the repository root
```

The scheduled runs and their options: [deployment](../Documentation/build-deploy/deployment.md#scheduled-crawls).

Sources: `pubmed`, `arxiv`, `zenodo`, `youtube`, `podcast`. `uv run crawler <source> --help`
lists the options. Each output line is a `SourceDocument` (`src/crawler/models.py`).

`arxiv-harvest` reads every record that arXiv added or changed since `--since` (without it, all of
arXiv) and keeps the papers with a term of a topic in their title or abstract
([arXiv](../Documentation/design/sources.md#notes-per-source)). With `--store` each month is a run of
its own; `--since auto` reads the months that earlier harvests did not read completely and goes on
from two days before the last one they did.

With `--store`, several topics are crawled and stored one after another, each as a run of its
own: a crawl that is stopped or crashes loses the topic it was working on and nothing else.
`--resume` skips the topics that a successful run of the same command has stored.

`--since auto` continues from each topic's last successful `--store` run, 2 days earlier; a
topic without one runs without a date. A run with a failed request, or stopped by
`--max-requests`, does not count, so the next run covers its period again.

Each document gets `extra.metadata_language`, the language of its title and abstract or
description, detected offline; it is missing where the text is too short to tell
([languages](../Documentation/design/storage.md#languages)).

`uv run crawler refresh` backfills metadata languages and OpenAlex links on stored records,
including cited papers, without recrawling or resetting the database. Use `--source pubmed`
or `--limit 50` for a smaller run, then reindex ([refresh](../Documentation/design/storage.md#refresh-stored-enrichment)).

`uv run crawler classify` (`make classify`) sorts the stored documents that the current model and question have not classified yet into
the topics with a decision model, by default Kev-9B on the GPU VM; `--limit 50` for a smaller run,
settings `CLASSIFIER_*` in `.env` ([document classes](../Documentation/design/storage.md#document-classes)).

Cited papers are kept only if they match the topic filter: a term of the topic whose papers
cite them (without `--store`: of any topic of the command), or for a single arXiv query its
words (all of them; any with `--query-mode or`). Single PubMed and `raw` queries keep every
cited paper. `--min-citations 2` looks up only the papers that at least two of the collected
papers cite, which leaves out most of them.

## Topic files

One YAML file per disease (`lung_cancer`) or field (`general_cardiology`: channels and podcasts
only) in `topics/`; the file name is the ID. Channels and feeds come from institutions only
(societies, journals, health agencies, hospitals, patient organisations), in English and active
in the last two years; channels as `/channel/<ID>` URLs. A topic with `queries` needs `terms`.
`harvest_terms` are what arXiv papers name instead of the disease, such as an examination or a
data set; too broad for cited papers, so only `arxiv-harvest` uses them. A feed may also set
`language` and `trusted_because`.

```yaml
id: prostate_cancer
label: Prostate cancer
terms: [prostate cancer, prostatic neoplasm]        # cited papers, arxiv-harvest
harvest_terms: [Gleason grading, PROSTATEx]         # arxiv-harvest only
queries: [prostate cancer, prostate cancer biopsy]  # PubMed, arXiv, Zenodo
channels:                                           # YouTube
  - name: ZERO Prostate Cancer
    url: https://www.youtube.com/channel/UC5TTkqc3lQcej4XnTXz4MqQ
podcasts:                                           # RSS feeds; key is part of the IDs
  - {key: jco, name: JCO Podcast, url: https://jcopodcast.libsyn.com/rss,
     publisher: ASCO, audience: clinicians}
```

## Check

```sh
uv run ruff check . && uv run ruff format --check . && uv run mypy src && uv run pytest
```

`make test` from the repository root also type-checks `tests/integration_support/crawl.py`.

The store tests are skipped unless `TEST_DATABASE_URL` points to a PostgreSQL database, e.g.
the local one; each test uses its own schema and drops it afterwards.
