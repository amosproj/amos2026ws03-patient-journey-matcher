"""Store collected documents in PostgreSQL (#41).

The tables are defined in `db/init/`; `Documentation/design/storage.md` describes how rows are
written and read. The crawler is the only writer of `documents` and `crawl_runs`.
"""

import json
import os
import re
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import asynccontextmanager, suppress
from datetime import UTC, date, datetime, timedelta
from typing import Any

import asyncpg
from dotenv import dotenv_values
from pydantic import BaseModel, ConfigDict, JsonValue

from crawler.models import CollectionResult, FullTextLocator, SourceDocument, SourceName
from crawler.runner import ENV_FILE
from crawler.sources.pmc import EXTRA_KEYS as PMC_EXTRA_KEYS
from crawler.sources.pmc import LOCATOR_KIND as PMC_LOCATOR_KIND
from crawler.sources.pubmed import NOT_INDEXED, REFRESH_WINDOW, RELEASE_WINDOW
from crawler.sources.youtube import REFRESH_WITHIN

__all__ = [
    "COLUMNS",
    "DATABASE_URL",
    "RESUME_OVERLAP",
    "RefreshCandidate",
    "RunInfo",
    "StoreError",
    "StoreReport",
    "database_url",
    "document_row",
    "harvest_ranges",
    "harvested_windows",
    "last_successful_runs",
    "prepare_store",
    "pubmed_to_refresh",
    "resume_date",
    "save_refreshed",
    "save_result",
    "stored_topics",
    "videos_to_refresh",
]

DATABASE_URL = "DATABASE_URL"
CONNECT_TIMEOUT_SECONDS = 10
RESUME_OVERLAP = timedelta(days=2)
"""`--since auto` starts this long before the last successful run: sources add some records late
and date them in their own time zone. Documents found again are only refreshed."""
# Every store transaction holds this lock, so parallel runs neither deadlock on shared rows nor
# miscount what they changed.
STORE_LOCK = 41
TABLES = ("documents", "crawl_runs")

COLUMNS = (
    "id",
    "source",
    "native_id",
    "version",
    "content_type",
    "publication_types",
    "title",
    "authors",
    "venue",
    "summary",
    "language",
    "subjects",
    "published_at",
    "published_precision",
    "source_updated_at",
    "duration_seconds",
    "canonical_url",
    "doi",
    "external_ids",
    "licence",
    "full_text",
    "found_by",
    "retrieved_at",
    "expires_at",
    "extra",
)
# A new crawl of a stored document updates these without counting as a change; `id`, `source` and
# `native_id` never change.
_NOT_CONTENT = {"id", "source", "native_id", "found_by", "retrieved_at", "expires_at"}
_CONTENT = tuple(column for column in COLUMNS if column not in _NOT_CONTENT)

_DATABASE_ERRORS = (OSError, asyncpg.PostgresError, asyncpg.InterfaceError)
_URL_PASSWORD = re.compile(r"(\w+://[^:/@\s]*:)[^@\s]*@")


class StoreError(Exception):
    """The database is not configured or not reachable, lacks the schema, or refused a write."""


class RunInfo(BaseModel):
    """What ran, for the `crawl_runs` row."""

    model_config = ConfigDict(frozen=True)

    source: SourceName
    topics: list[str]
    arguments: list[str]
    started_at: datetime
    finished_at: datetime


class StoreReport(BaseModel):
    """What one store run did; the counts are also in its `crawl_runs` row."""

    run_id: int
    inserted: int
    changed: int
    unchanged: int
    cited: int
    """Stored documents not collected in this run that got a new `cited_by` entry."""
    expired: int


class RefreshCandidate(BaseModel):
    """A stored PubMed record that `pubmed-refresh` fetches again, with what it has so far."""

    model_config = ConfigDict(frozen=True)

    native_id: str
    not_indexed: bool
    """MEDLINE had not indexed it when it was fetched."""
    without_pmcid: bool
    pmc_released: bool
    """It has a PMCID but no PMC link, and PMC released it within `RELEASE_WINDOW`."""
    has_mesh: bool
    has_pmc: bool
    full_text: list[FullTextLocator]
    licence: str | None
    external_ids: dict[str, str]
    pmc_extra: dict[str, JsonValue]
    """The `extra` fields that PMC added."""


def database_url() -> str:
    """`DATABASE_URL` from the environment, else from `crawler/.env`; empty counts as unset."""
    url = os.environ.get(DATABASE_URL) or dotenv_values(ENV_FILE).get(DATABASE_URL) or ""
    if not url.strip():
        raise StoreError(f"{DATABASE_URL} is not set; add it to crawler/.env (see .env.example)")
    return url.strip()


def document_row(document: SourceDocument) -> tuple[object, ...]:
    """The `documents` row of a record, in the order of `COLUMNS`."""
    data = _storable(document.model_dump(mode="json"))
    external_ids = dict(data["external_ids"])
    if data["channel_id"] is not None:
        external_ids["channel_id"] = data["channel_id"]
    return (
        data["id"],
        data["source"],
        data["source_id"],
        data["version"],
        data["content_type"],
        data["publication_types"],
        data["title"],
        _json(data["authors"]),
        data["journal"],
        data["abstract"] or data["description"] or None,
        data["language"],
        _json(data["subjects"]),
        document.published_on,
        data["published_precision"],
        _utc(document.source_updated_at),
        data["duration_seconds"],
        data["url"],
        data["doi"],
        _json(external_ids),
        data["licence"],
        _json(data["full_text"]),
        _json(data["found_by"]),
        _utc(document.retrieved_at),
        _utc(document.refresh_after),
        _json(data["extra"]),
    )


async def prepare_store(url: str, source: SourceName, *, load_ids: bool) -> frozenset[str]:
    """Check that the database has the schema; with `load_ids`, return the stored IDs of `source`.

    Called before a crawl, so a missing database fails the run before it fetches anything.
    """
    async with _connect(url) as connection:
        try:
            missing = [
                table
                for table in TABLES
                if await connection.fetchval("SELECT to_regclass($1) IS NULL", table)
            ]
            if missing:
                raise StoreError(
                    f"the database has no {' or '.join(missing)} table; apply db/init/ "
                    "with `make db` (see Documentation/build-deploy/database.md)"
                )
            if not load_ids:
                return frozenset()
            rows = await connection.fetch(
                "SELECT id FROM documents WHERE source = $1", source.value
            )
        except _DATABASE_ERRORS as error:
            raise StoreError(f"cannot read from the database: {_describe(error)}") from error
    return frozenset(str(row["id"]) for row in rows)


async def last_successful_runs(
    url: str, source: SourceName, topics: Sequence[str]
) -> dict[str, datetime]:
    """When the last successful run of `source` started, per topic; topics without one are left
    out. Runs that reached `--max-results` count: sources list the newest results first, so a
    rerun with the same cap would only fetch the same newest documents again."""
    async with _connect(url) as connection:
        try:
            rows = await connection.fetch(_LAST_RUNS, source.value, list(topics))
        except _DATABASE_ERRORS as error:
            raise StoreError(f"cannot read from the database: {_describe(error)}") from error
    return {str(row["topic"]): row["started_at"] for row in rows}


async def harvested_windows(url: str, topics: Sequence[str]) -> dict[str, list[tuple[date, date]]]:
    """The windows that successful arXiv harvests read completely, per topic, as (first day,
    last day); topics without one are left out."""
    async with _connect(url) as connection:
        try:
            rows = await connection.fetch(_HARVESTED, list(topics))
        except _DATABASE_ERRORS as error:
            raise StoreError(f"cannot read from the database: {_describe(error)}") from error
    windows: dict[str, list[tuple[date, date]]] = {}
    for row in rows:
        windows.setdefault(str(row["topic"]), []).append((row["start"], row["until"]))
    return windows


def harvest_ranges(
    windows: Mapping[str, Sequence[tuple[date, date]]], topics: Sequence[str], first: date
) -> list[tuple[date, date | None]]:
    """The days `--since auto` lets an arXiv harvest read, as (first day, last day or None for up
    to now): each gap since `first` (arXiv's first datestamp) in the windows that were read
    completely for all the topics, and everything from `RESUME_OVERLAP` before the end of the
    last of them. Without such windows for a topic, everything from `first`."""
    covered: list[tuple[date, date]] | None = None
    for topic in topics:
        merged = _merge([(max(start, first), until) for start, until in windows.get(topic, [])])
        covered = merged if covered is None else _intersect(covered, merged)
        if not covered:
            return [(first, None)]
    if not covered:
        return [(first, None)]
    tail = max(first, covered[-1][1] - RESUME_OVERLAP)
    ranges: list[tuple[date, date | None]] = []
    day = first
    for start, until in covered:
        last = min(start, tail) - timedelta(days=1)
        if day <= last:
            ranges.append((day, last))
        day = max(day, until + timedelta(days=1))
    ranges.append((tail, None))
    return ranges


def _merge(intervals: Sequence[tuple[date, date]]) -> list[tuple[date, date]]:
    """Days as sorted intervals that neither overlap nor touch."""
    merged: list[tuple[date, date]] = []
    for start, until in sorted(interval for interval in intervals if interval[0] <= interval[1]):
        if merged and start <= merged[-1][1] + timedelta(days=1):
            merged[-1] = (merged[-1][0], max(merged[-1][1], until))
        else:
            merged.append((start, until))
    return merged


def _intersect(
    left: Sequence[tuple[date, date]], right: Sequence[tuple[date, date]]
) -> list[tuple[date, date]]:
    """The days in both lists of merged intervals."""
    both: list[tuple[date, date]] = []
    i = j = 0
    while i < len(left) and j < len(right):
        start, until = max(left[i][0], right[j][0]), min(left[i][1], right[j][1])
        if start <= until:
            both.append((start, until))
        if left[i][1] < right[j][1]:
            i += 1
        else:
            j += 1
    return _merge(both)


async def stored_topics(url: str, source: SourceName, arguments: Sequence[str]) -> frozenset[str]:
    """The topics that a successful run of `source` with exactly these arguments has stored,
    whenever that was: what `--resume` skips."""
    async with _connect(url) as connection:
        try:
            rows = await connection.fetch(_STORED_TOPICS, source.value, list(arguments))
        except _DATABASE_ERRORS as error:
            raise StoreError(f"cannot read from the database: {_describe(error)}") from error
    return frozenset(str(row["topic"]) for row in rows)


async def videos_to_refresh(url: str, channel_ids: Sequence[str]) -> list[str]:
    """Video IDs of the stored videos of the channels that expire within `REFRESH_WITHIN`,
    expired ones included."""
    async with _connect(url) as connection:
        try:
            rows = await connection.fetch(_TO_REFRESH, list(channel_ids), REFRESH_WITHIN)
        except _DATABASE_ERRORS as error:
            raise StoreError(f"cannot read from the database: {_describe(error)}") from error
    return [str(row["native_id"]) for row in rows]


async def pubmed_to_refresh(
    url: str, today: date, *, after: str = "", limit: int
) -> list[RefreshCandidate]:
    """The first `limit` stored PubMed records by `id` after `after` that may have gained MeSH
    terms or a PMC full text: those that entered PubMed within `REFRESH_WINDOW` and that MEDLINE
    had not indexed or that had no PMCID when they were fetched, and those with a PMCID but no
    PMC link that PMC released within `RELEASE_WINDOW`."""
    async with _connect(url) as connection:
        try:
            rows = await connection.fetch(
                _PUBMED_TO_REFRESH,
                list(NOT_INDEXED),
                today - REFRESH_WINDOW,
                today - RELEASE_WINDOW,
                today,
                _json([{"kind": PMC_LOCATOR_KIND}]),
                after,
                limit,
            )
        except _DATABASE_ERRORS as error:
            raise StoreError(f"cannot read from the database: {_describe(error)}") from error
    candidates = []
    for row in rows:
        extra = json.loads(row["extra"])
        candidates.append(
            RefreshCandidate.model_validate(
                dict(row)
                | {
                    "full_text": json.loads(row["full_text"]),
                    "external_ids": json.loads(row["external_ids"]),
                    "pmc_extra": {key: extra[key] for key in PMC_EXTRA_KEYS if key in extra},
                }
            )
        )
    return candidates


def resume_date(last_runs: Mapping[str, datetime], topics: Sequence[str]) -> date | None:
    """The date `--since auto` stands for: `RESUME_OVERLAP` before the oldest of the topics' last
    successful runs, so no topic misses a day. None while a topic has none yet: its first run
    goes without a date, up to `--max-results` per seed."""
    if not topics or any(topic not in last_runs for topic in topics):
        return None
    oldest = min(last_runs[topic] for topic in topics)
    return (oldest - RESUME_OVERLAP).astimezone(UTC).date()


async def save_result(
    url: str,
    result: CollectionResult,
    run: RunInfo,
    *,
    refreshed: Sequence[SourceDocument] = (),
    expire: bool = True,
) -> StoreReport:
    """Store the documents, the citations of stored documents and the run; all or nothing.

    Documents are upserted by `id`, `refreshed` ones (stored videos fetched again) like those of
    the run. `found_by` gains the new entries, `changed_at` moves only if the content changed.
    `result.citations` also holds stored documents that were skipped as known; they get the
    `cited_by` entries the run found for them. Expired rows are deleted, unless `expire` is off:
    a command over several topics leaves them to its last topic, so that each topic can fetch
    its expired videos again first.
    """
    rows = [document_row(document) for document in [*result.documents, *refreshed]]
    collected = {document.id for document in result.documents}
    citations = {
        cited_id: [{"cited_by": citing_id} for citing_id in citing_ids]
        for cited_id, citing_ids in result.citations.items()
        if cited_id not in collected
    }
    async with _connect(url) as connection:
        try:
            async with connection.transaction():
                await connection.execute("SELECT pg_advisory_xact_lock($1)", STORE_LOCK)
                flags = await connection.fetchmany(_UPSERT, rows) if rows else []
                cited = 0
                if citations:
                    status = await connection.execute(_CITE, _json(_storable(citations)))
                    cited = _count(status)
                expired = _count(await connection.execute(_EXPIRE)) if expire else 0
                inserted = sum(1 for flag in flags if flag["inserted"])
                changed = sum(1 for flag in flags if flag["changed"] and not flag["inserted"])
                report = StoreReport(
                    run_id=0,
                    inserted=inserted,
                    changed=changed,
                    unchanged=len(flags) - inserted - changed,
                    cited=cited,
                    expired=expired,
                )
                return await _log_run(connection, run, result, report)
        except _DATABASE_ERRORS as error:
            raise StoreError(f"cannot write to the database: {_describe(error)}") from error


async def save_refreshed(url: str, result: CollectionResult, run: RunInfo) -> StoreReport:
    """Store the PubMed records that `pubmed-refresh` fetched again, and the run; all or nothing.

    Unlike `save_result`, it only updates stored rows, and only those whose content changed:
    `found_by`, the citations and `created_at` stay, and an unchanged row is not written, so it
    keeps its `retrieved_at` and `changed_at` and the indexes do not read it again. A record
    deleted in the meantime is not stored again.
    """
    position = {column: number for number, column in enumerate(COLUMNS)}
    rows = [
        tuple(row[position[column]] for column in ("id", *_REFRESHED))
        for row in (document_row(document) for document in result.documents)
    ]
    async with _connect(url) as connection:
        try:
            async with connection.transaction():
                await connection.execute("SELECT pg_advisory_xact_lock($1)", STORE_LOCK)
                changed = len(await connection.fetchmany(_REFRESH, rows)) if rows else 0
                report = StoreReport(
                    run_id=0,
                    inserted=0,
                    changed=changed,
                    unchanged=len(rows) - changed,
                    cited=0,
                    expired=0,
                )
                return await _log_run(connection, run, result, report)
        except _DATABASE_ERRORS as error:
            raise StoreError(f"cannot write to the database: {_describe(error)}") from error


async def _log_run(
    connection: Any, run: RunInfo, result: CollectionResult, report: StoreReport
) -> StoreReport:
    """Write the run to `crawl_runs`; returns `report` with the ID of its row."""
    run_id = await connection.fetchval(
        _LOG_RUN,
        run.source.value,
        run.topics,
        run.arguments,
        _utc(run.started_at),
        _utc(run.finished_at),
        result.ok,
        # Without the harvest and refresh counters in the runs of other commands.
        _json(result.stats.model_dump(mode="json", exclude_none=True)),
        _json(_storable([failure.model_dump(mode="json") for failure in result.failures])),
        _storable(result.run_error) or ("interrupted" if result.interrupted else None),
        report.inserted,
        report.changed,
        report.unchanged,
        report.cited,
        report.expired,
    )
    return report.model_copy(update={"run_id": int(run_id)})


@asynccontextmanager
async def _connect(url: str) -> AsyncIterator[Any]:
    """An asyncpg connection (`Any`: asyncpg has no type hints); failures become `StoreError`."""
    try:
        connection = await asyncpg.connect(url, timeout=CONNECT_TIMEOUT_SECONDS)
    except (*_DATABASE_ERRORS, ValueError) as error:  # ValueError: e.g. a port that is no number
        raise StoreError(f"cannot connect to the database: {_describe(error)}") from error
    try:
        yield connection
    finally:
        with suppress(*_DATABASE_ERRORS):
            await connection.close()


def _merged_found_by(old: str, new: str) -> str:
    """SQL for `old` followed by the entries of `new` it lacks; jsonb ignores key order."""
    return (
        "(SELECT coalesce(jsonb_agg(entry ORDER BY first_seen), '[]'::jsonb)"
        " FROM (SELECT entry, min(seen) AS first_seen"
        f" FROM jsonb_array_elements({old} || {new}) WITH ORDINALITY AS item (entry, seen)"
        " GROUP BY entry) AS merged)"
    )


_UPSERT = f"""
INSERT INTO documents AS d ({", ".join(COLUMNS)})
VALUES ({", ".join(f"${number}" for number in range(1, len(COLUMNS) + 1))})
ON CONFLICT (id) DO UPDATE SET
    {", ".join(f"{column} = EXCLUDED.{column}" for column in _CONTENT)},
    found_by = {_merged_found_by("d.found_by", "EXCLUDED.found_by")},
    retrieved_at = EXCLUDED.retrieved_at,
    expires_at = EXCLUDED.expires_at,
    changed_at = CASE
        WHEN ({", ".join(f"d.{column}" for column in _CONTENT)})
            IS DISTINCT FROM ({", ".join(f"EXCLUDED.{column}" for column in _CONTENT)})
        THEN now()
        ELSE d.changed_at
    END
RETURNING created_at = now() AS inserted, changed_at = now() AS changed
"""

_CITE = f"""
UPDATE documents AS d
SET found_by = {_merged_found_by("d.found_by", "cited.found_by")}
FROM jsonb_each($1::jsonb) AS cited (id, found_by)
WHERE d.id = cited.id AND NOT d.found_by @> cited.found_by
"""

_REFRESHED = (*_CONTENT, "retrieved_at")
"""The columns `save_refreshed` writes, by `id`."""
_REFRESH = f"""
UPDATE documents AS d SET
    {", ".join(f"{column} = ${number}" for number, column in enumerate(_REFRESHED, 2))},
    changed_at = now()
WHERE d.id = $1
    AND ({", ".join(f"d.{column}" for column in _CONTENT)})
        IS DISTINCT FROM ({", ".join(f"${number}" for number in range(2, len(_CONTENT) + 2))})
RETURNING d.id
"""

# The dates come from the crawler (`extra.entrez_date`, `extra.pmc_release_date`), so they cast.
_PUBMED_TO_REFRESH = """
SELECT native_id, not_indexed, without_pmcid, pmc_released, full_text @> $5::jsonb AS has_pmc,
    EXISTS (SELECT FROM jsonb_array_elements(subjects) AS s WHERE s ->> 'scheme' = 'mesh')
        AS has_mesh,
    full_text, licence, external_ids, extra
FROM (
    SELECT id, native_id, subjects, full_text, licence, external_ids, extra,
        coalesce(
            extra ->> 'status' = ANY($1::text[]) AND (extra ->> 'entrez_date')::date >= $2,
            false
        ) AS not_indexed,
        coalesce(
            content_type = 'journal_article' AND NOT external_ids ? 'pmcid'
                AND (extra ->> 'entrez_date')::date >= $2,
            false
        ) AS without_pmcid,
        coalesce(
            external_ids ? 'pmcid' AND NOT full_text @> $5::jsonb
                AND (extra ->> 'pmc_release_date')::date BETWEEN $3 AND $4,
            false
        ) AS pmc_released
    FROM documents
    WHERE source = 'pubmed' AND id > $6
) AS stored
WHERE not_indexed OR without_pmcid OR pmc_released
ORDER BY id
LIMIT $7
"""

_EXPIRE = "DELETE FROM documents WHERE expires_at < now()"

_TO_REFRESH = """
SELECT native_id
FROM documents
WHERE source = 'youtube' AND external_ids ->> 'channel_id' = ANY($1::text[])
    AND expires_at < now() + $2::interval
ORDER BY expires_at, native_id
"""

_LAST_RUNS = """
SELECT topic, max(started_at) AS started_at
FROM crawl_runs, unnest(topics) AS topic
WHERE source = $1 AND ok AND topic = ANY($2::text[])
GROUP BY topic
"""

_HARVESTED = """
SELECT topic, (stats -> 'harvest' ->> 'start')::date AS start,
    (stats -> 'harvest' ->> 'until')::date AS until
FROM crawl_runs, unnest(topics) AS topic
WHERE source = 'arxiv' AND ok AND stats -> 'harvest' ->> 'until' IS NOT NULL
    AND topic = ANY($1::text[])
"""

_STORED_TOPICS = """
SELECT DISTINCT topic
FROM crawl_runs, unnest(topics) AS topic
WHERE source = $1 AND ok AND arguments = $2::text[]
"""

_LOG_RUN = """
INSERT INTO crawl_runs (
    source, topics, arguments, started_at, finished_at, ok, stats, failures, run_error,
    inserted, changed, unchanged, cited, expired
)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
RETURNING id
"""


def _json(value: object) -> str:
    """A jsonb parameter; asyncpg takes JSON as text."""
    return json.dumps(value, ensure_ascii=False)


def _storable(value: Any) -> Any:
    """`value` with text Postgres accepts: NUL characters removed, lone surrogates replaced."""
    if isinstance(value, str):
        return value.replace("\x00", "").encode("utf-8", "replace").decode("utf-8")
    if isinstance(value, list):
        return [_storable(item) for item in value]
    if isinstance(value, dict):
        return {key: _storable(item) for key, item in value.items()}
    return value


def _utc(value: datetime | None) -> datetime | None:
    """Naive datetimes are UTC in the crawler; asyncpg would read them as local time."""
    if value is None or value.tzinfo is not None:
        return value
    return value.replace(tzinfo=UTC)


def _count(status: str) -> int:
    """The row count of a command status such as `UPDATE 3`."""
    return int(status.rsplit(" ", 1)[-1])


def _describe(error: BaseException) -> str:
    """Type and message of an error, without the password should a connection URL show up."""
    return _URL_PASSWORD.sub(r"\1<redacted>@", f"{type(error).__name__}: {error}")
