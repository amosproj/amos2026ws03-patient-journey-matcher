"""The store against PostgreSQL at `TEST_DATABASE_URL`; each test gets its own schema."""

import asyncio
import json
import os
from collections.abc import Iterable, Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import asyncpg
import pytest

from crawler import cli
from crawler.links.base import LinkExtractor
from crawler.models import (
    CitationProvenance,
    CollectionResult,
    CollectionStats,
    FullTextLocator,
    HarvestStats,
    QueryProvenance,
    RefreshStats,
    RequestFailure,
    ScrapeRequest,
    SourceDocument,
    SourceName,
    Subject,
)
from crawler.refresh import refresh_documents
from crawler.runner import CollectionOptions, run_requests
from crawler.sources.base import BaseScraper
from crawler.sources.openalex import OpenAccessCopy
from crawler.store import (
    RunInfo,
    StoreError,
    StoreReport,
    harvested_windows,
    last_successful_runs,
    prepare_store,
    pubmed_to_refresh,
    resume_date,
    save_refreshed,
    save_result,
    stored_topics,
    videos_to_refresh,
)

pytestmark = pytest.mark.postgres

INIT_DIR = Path(__file__).resolve().parents[2] / "db" / "init"
RETRIEVED = datetime(2026, 11, 1, 12, 0, tzinfo=UTC)
# Expiry is compared with the database clock, so tests use dates far from today.
LONG_AGO = datetime(2000, 1, 1, tzinfo=UTC)
FAR_AHEAD = datetime(2999, 1, 1, tzinfo=UTC)
# The index table convention of Documentation/design/storage.md.
INDEX_TABLE = """
CREATE TABLE keyword_index (
    document_id text PRIMARY KEY REFERENCES documents (id) ON DELETE CASCADE,
    version text,
    document_changed_at timestamptz NOT NULL
)
"""


async def execute(url: str, sql: str) -> None:
    connection = await asyncpg.connect(url)
    try:
        await connection.execute(sql)
    finally:
        await connection.close()


async def fetch(url: str, sql: str, *args: object) -> list[dict[str, Any]]:
    connection = await asyncpg.connect(url)
    try:
        await connection.set_type_codec(
            "jsonb", encoder=json.dumps, decoder=json.loads, schema="pg_catalog"
        )
        return [dict(row) for row in await connection.fetch(sql, *args)]
    finally:
        await connection.close()


def query(url: str, sql: str, *args: object) -> list[dict[str, Any]]:
    return asyncio.run(fetch(url, sql, *args))


def with_search_path(url: str, schema: str) -> str:
    """asyncpg passes unknown URL parameters on to the server as settings."""
    return f"{url}{'&' if '?' in url else '?'}search_path={schema}"


def apply_schema(url: str) -> None:
    for path in sorted(INIT_DIR.glob("*.sql")):
        asyncio.run(execute(url, path.read_text(encoding="utf-8")))


@pytest.fixture(scope="session")
def database() -> str:
    url = os.environ.get("TEST_DATABASE_URL", "").strip()
    if not url:
        if os.environ.get("CI"):
            pytest.fail("TEST_DATABASE_URL must be set on CI")
        pytest.skip("TEST_DATABASE_URL is not set")
    # Once, outside the test schemas: dropping a test schema would drop the extension with it.
    asyncio.run(execute(url, "CREATE EXTENSION IF NOT EXISTS vector"))
    return url


@contextmanager
def fresh_schema(database: str) -> Iterator[str]:
    """A URL whose search path is a fresh schema with `db/init/` applied; dropped at the end."""
    schema = f"test_{uuid4().hex[:12]}"
    asyncio.run(execute(database, f"CREATE SCHEMA {schema}"))
    try:
        scoped = with_search_path(database, schema)
        apply_schema(scoped)
        yield scoped
    finally:
        asyncio.run(execute(database, f"DROP SCHEMA {schema} CASCADE"))


@pytest.fixture
def url(database: str) -> Iterator[str]:
    with fresh_schema(database) as scoped:
        yield scoped


def paper(native_id: str, **fields: Any) -> SourceDocument:
    values: dict[str, Any] = {
        "id": f"pubmed:{native_id}",
        "source": SourceName.PUBMED,
        "content_type": "journal_article",
        "source_id": native_id,
        "title": f"Paper {native_id}",
        "url": f"https://pubmed.ncbi.nlm.nih.gov/{native_id}/",
        "published_at": "2026-09",
        "retrieved_at": RETRIEVED,
    }
    return SourceDocument.model_validate(values | fields)


def video(native_id: str, expires_at: datetime, channel_id: str = "UCone") -> SourceDocument:
    return paper(
        native_id,
        id=f"youtube:{native_id}",
        source=SourceName.YOUTUBE,
        content_type="video",
        url=f"https://www.youtube.com/watch?v={native_id}",
        channel_id=channel_id,
        refresh_after=expires_at,
    )


def save(
    url: str,
    *documents: SourceDocument,
    citations: dict[str, list[str]] | None = None,
    failures: list[RequestFailure] | None = None,
    refreshed: Sequence[SourceDocument] = (),
    expire: bool = True,
) -> StoreReport:
    result = CollectionResult(
        documents=list(documents),
        citations=citations or {},
        failures=failures or [],
        stats=CollectionStats(documents=len(documents)),
    )
    run = RunInfo(
        source=SourceName.PUBMED,
        topics=["prostate_cancer"],
        arguments=["pubmed", "--topic", "prostate_cancer", "--store"],
        started_at=RETRIEVED,
        finished_at=RETRIEVED + timedelta(minutes=5),
    )
    return asyncio.run(save_result(url, result, run, refreshed=refreshed, expire=expire))


def set_timestamps(url: str, document_id: str, moment: datetime) -> None:
    query(
        url,
        "UPDATE documents SET created_at = $2, changed_at = $2 WHERE id = $1",
        document_id,
        moment,
    )


def test_the_schema_files_apply_twice(url: str) -> None:
    apply_schema(url)

    tables = query(url, "SELECT to_regclass('documents') AS d, to_regclass('crawl_runs') AS r")
    assert tables == [{"d": "documents", "r": "crawl_runs"}]


def test_prepare_needs_the_schema(database: str) -> None:
    empty = with_search_path(database, f"missing_{uuid4().hex[:12]}")

    with pytest.raises(StoreError, match="no documents or crawl_runs table; apply db/init/"):
        asyncio.run(prepare_store(empty, SourceName.PUBMED, load_ids=False))


def test_prepare_returns_the_stored_ids_of_one_source_when_asked(url: str) -> None:
    save(url, paper("1"), paper("2"), video("v1", FAR_AHEAD))

    assert asyncio.run(prepare_store(url, SourceName.PUBMED, load_ids=True)) == {
        "pubmed:1",
        "pubmed:2",
    }
    assert asyncio.run(prepare_store(url, SourceName.PUBMED, load_ids=False)) == frozenset()


@pytest.mark.usefixtures("database")
def test_a_refused_connection_is_a_store_error_without_the_password() -> None:
    with pytest.raises(StoreError, match="cannot connect to the database") as error:
        asyncio.run(
            prepare_store(
                "postgresql://amos:topsecret@127.0.0.1:1/db", SourceName.PUBMED, load_ids=False
            )
        )

    assert "topsecret" not in str(error.value)


def test_save_inserts_the_documents_and_logs_the_run(url: str) -> None:
    failure = RequestFailure(
        kind="lookup",
        source=SourceName.PUBMED,
        detail="1 ID(s): 9",
        depth=1,
        error="HTTPError: HTTP Error 400",
        retries=0,
        retryable=False,
    )
    undated = paper("2", published_at=None)

    report = save(url, paper("1"), undated, failures=[failure])

    assert report.model_dump(exclude={"run_id"}) == {
        "inserted": 2,
        "changed": 0,
        "unchanged": 0,
        "cited": 0,
        "expired": 0,
    }
    rows = query(
        url,
        "SELECT id, native_id, published_at::text, published_precision, found_by"
        " FROM documents ORDER BY id",
    )
    assert rows == [
        {
            "id": "pubmed:1",
            "native_id": "1",
            "published_at": "2026-09-01",
            "published_precision": "month",
            "found_by": [],
        },
        {
            "id": "pubmed:2",
            "native_id": "2",
            "published_at": None,
            "published_precision": None,
            "found_by": [],
        },
    ]
    [run] = query(url, "SELECT * FROM crawl_runs")
    assert run["id"] == report.run_id
    assert run["source"] == "pubmed"
    assert run["topics"] == ["prostate_cancer"]
    assert run["arguments"] == ["pubmed", "--topic", "prostate_cancer", "--store"]
    assert run["started_at"] == RETRIEVED
    assert run["finished_at"] == RETRIEVED + timedelta(minutes=5)
    assert run["ok"] is False
    assert run["stats"]["documents"] == 2
    assert run["failures"] == [failure.model_dump(mode="json")]
    assert run["run_error"] is None
    assert (run["inserted"], run["changed"], run["unchanged"], run["cited"], run["expired"]) == (
        2,
        0,
        0,
        0,
        0,
    )


def test_saving_again_refreshes_retrieved_at_but_keeps_changed_at(url: str) -> None:
    save(url, paper("1"))
    set_timestamps(url, "pubmed:1", LONG_AGO)

    report = save(url, paper("1", retrieved_at=RETRIEVED + timedelta(days=1)))

    assert (report.inserted, report.changed, report.unchanged) == (0, 0, 1)
    [row] = query(url, "SELECT retrieved_at, created_at, changed_at FROM documents")
    assert row == {
        "retrieved_at": RETRIEVED + timedelta(days=1),
        "created_at": LONG_AGO,
        "changed_at": LONG_AGO,
    }


def test_content_changes_move_changed_at(url: str) -> None:
    save(url, paper("1"))
    set_timestamps(url, "pubmed:1", LONG_AGO)

    report = save(url, paper("1", title="Corrected title"))

    assert (report.inserted, report.changed, report.unchanged) == (0, 1, 0)
    [row] = query(url, "SELECT title, created_at, changed_at FROM documents")
    assert row["title"] == "Corrected title"
    assert row["created_at"] == LONG_AGO
    assert row["changed_at"] > LONG_AGO


def test_found_by_keeps_its_order_and_gains_only_new_entries(url: str) -> None:
    seed = QueryProvenance(topic="prostate_cancer", query="psa")
    save(url, paper("1", found_by=[seed]))

    save(url, paper("1", found_by=[CitationProvenance(cited_by="pubmed:9"), seed]))

    [row] = query(url, "SELECT found_by FROM documents")
    assert row["found_by"] == [
        {"topic": "prostate_cancer", "query": "psa"},
        {"cited_by": "pubmed:9"},
    ]


def test_citations_of_stored_documents_are_added_once(url: str) -> None:
    save(url, paper("1"))
    set_timestamps(url, "pubmed:1", LONG_AGO)
    citations = {"pubmed:1": ["pubmed:5"], "pubmed:404": ["pubmed:5"]}

    first = save(url, paper("5"), citations=citations)
    again = save(url, paper("5"), citations=citations)

    assert (first.cited, again.cited) == (1, 0)
    [row] = query(url, "SELECT found_by, changed_at FROM documents WHERE id = 'pubmed:1'")
    assert row == {"found_by": [{"cited_by": "pubmed:5"}], "changed_at": LONG_AGO}


def test_expired_documents_and_their_index_rows_are_deleted(url: str) -> None:
    asyncio.run(execute(url, INDEX_TABLE))
    save(url, video("old", FAR_AHEAD), video("kept", FAR_AHEAD))
    query(
        url,
        "INSERT INTO keyword_index (document_id, document_changed_at)"
        " SELECT id, changed_at FROM documents",
    )
    query(url, "UPDATE documents SET expires_at = $1 WHERE id = 'youtube:old'", LONG_AGO)

    report = save(url, video("kept", FAR_AHEAD))

    assert report.expired == 1
    assert query(url, "SELECT id FROM documents") == [{"id": "youtube:kept"}]
    assert query(url, "SELECT document_id FROM keyword_index") == [{"document_id": "youtube:kept"}]


def test_videos_to_refresh_are_those_of_the_channels_that_expire_soon(url: str) -> None:
    soon = datetime.now(UTC) + timedelta(days=1)
    save(
        url,
        video("soon", soon),
        video("expired", FAR_AHEAD),
        video("later", FAR_AHEAD),
        video("other_channel", soon, channel_id="UCtwo"),
    )
    query(url, "UPDATE documents SET expires_at = $1 WHERE id = 'youtube:expired'", LONG_AGO)

    assert asyncio.run(videos_to_refresh(url, ["UCone"])) == ["expired", "soon"]


def test_refreshed_videos_are_kept_while_the_other_expired_ones_are_deleted(url: str) -> None:
    save(url, video("refreshed", FAR_AHEAD), video("gone", FAR_AHEAD))
    query(url, "UPDATE documents SET expires_at = $1", LONG_AGO)

    report = save(url, refreshed=[video("refreshed", FAR_AHEAD)])

    assert (report.unchanged, report.expired) == (1, 1)
    assert query(url, "SELECT id, expires_at FROM documents") == [
        {"id": "youtube:refreshed", "expires_at": FAR_AHEAD}
    ]


def test_a_save_without_expiry_leaves_expired_videos_to_the_topic_that_fetches_them_again(
    url: str,
) -> None:
    save(url, video("of_a_later_topic", FAR_AHEAD))
    query(url, "UPDATE documents SET expires_at = $1", LONG_AGO)

    report = save(url, paper("1"), expire=False)

    assert report.expired == 0
    assert asyncio.run(videos_to_refresh(url, ["UCone"])) == ["of_a_later_topic"]


def test_a_failed_save_stores_nothing(url: str) -> None:
    mismatched = paper("2", id="pubmed:3")

    with pytest.raises(StoreError, match="cannot write to the database"):
        save(url, paper("1"), mismatched)

    assert query(url, "SELECT count(*) AS n FROM documents") == [{"n": 0}]
    assert query(url, "SELECT count(*) AS n FROM crawl_runs") == [{"n": 0}]


def log_run(
    url: str,
    topics: list[str],
    started_at: datetime,
    *,
    ok: bool = True,
    source: SourceName = SourceName.PUBMED,
    max_results_reached: int = 0,
    arguments: list[str] | None = None,
) -> None:
    failure = RequestFailure(
        kind="search",
        source=source,
        detail="q",
        depth=0,
        error="HTTPError: HTTP Error 500",
        retries=3,
        retryable=True,
    )
    result = CollectionResult(
        documents=[],
        failures=[] if ok else [failure],
        stats=CollectionStats(max_results_reached=max_results_reached),
    )
    run = RunInfo(
        source=source,
        topics=topics,
        arguments=arguments or [source.value, "--store"],
        started_at=started_at,
        finished_at=started_at + timedelta(minutes=5),
    )
    asyncio.run(save_result(url, result, run))


def test_last_successful_runs_are_per_topic_and_source(url: str) -> None:
    log_run(url, ["a", "b"], RETRIEVED)
    log_run(url, ["a"], RETRIEVED + timedelta(days=1))
    log_run(url, ["b"], RETRIEVED + timedelta(days=2), ok=False)
    log_run(url, ["b"], RETRIEVED + timedelta(days=3), source=SourceName.ARXIV)
    log_run(url, ["c"], RETRIEVED)

    last = asyncio.run(last_successful_runs(url, SourceName.PUBMED, ["a", "b", "d"]))

    assert last == {"a": RETRIEVED + timedelta(days=1), "b": RETRIEVED}


def test_a_run_that_reached_max_results_moves_the_start_date(url: str) -> None:
    log_run(url, ["a"], RETRIEVED)
    log_run(url, ["a"], RETRIEVED + timedelta(days=1), max_results_reached=1)

    last = asyncio.run(last_successful_runs(url, SourceName.PUBMED, ["a"]))

    assert last == {"a": RETRIEVED + timedelta(days=1)}
    assert resume_date(last, ["a"]) == date(2026, 10, 31)


def log_harvest(
    url: str,
    topics: list[str],
    start: date,
    until: date | None,
    *,
    ok: bool = True,
    source: SourceName = SourceName.ARXIV,
) -> None:
    failure = RequestFailure(
        kind="harvest",
        source=source,
        detail="window",
        depth=0,
        error="HTTPError: HTTP Error 500",
        retries=3,
        retryable=True,
    )
    result = CollectionResult(
        documents=[],
        failures=[] if ok else [failure],
        stats=CollectionStats(harvest=HarvestStats(start=start, until=until)),
    )
    run = RunInfo(
        source=source,
        topics=topics,
        arguments=["arxiv-harvest", "--all-topics", "--since", "auto", "--store"],
        started_at=RETRIEVED,
        finished_at=RETRIEVED + timedelta(minutes=5),
    )
    asyncio.run(save_result(url, result, run))


def test_harvested_windows_are_the_complete_windows_of_successful_arxiv_harvests(
    url: str,
) -> None:
    october = (date(2026, 10, 1), date(2026, 10, 31))
    log_harvest(url, ["a", "b"], *october)
    log_harvest(url, ["a"], date(2026, 11, 1), date(2026, 11, 20))
    log_harvest(url, ["a"], date(2026, 11, 1), None)  # not complete
    log_harvest(url, ["b"], date(2026, 11, 1), date(2026, 11, 20), ok=False)
    log_harvest(url, ["b"], date(2026, 11, 1), date(2026, 11, 20), source=SourceName.PUBMED)
    log_run(url, ["c"], RETRIEVED, source=SourceName.ARXIV)  # a search, no harvest

    windows = asyncio.run(harvested_windows(url, ["a", "b", "c"]))

    assert {topic: sorted(found) for topic, found in windows.items()} == {
        "a": [october, (date(2026, 11, 1), date(2026, 11, 20))],
        "b": [october],
    }


def test_runs_of_other_commands_store_no_harvest_counters(url: str) -> None:
    log_run(url, ["a"], RETRIEVED)

    [run] = query(url, "SELECT stats FROM crawl_runs")
    assert "harvest" not in run["stats"]
    assert "refresh" not in run["stats"]
    assert run["stats"]["documents"] == 0


PDF = FullTextLocator(kind="pdf", url="https://example.org/1.pdf", media_type="application/pdf")
JATS = FullTextLocator(kind="jats", url="https://pmc-oa-opendata.s3.amazonaws.com/PMC5.1/x.xml")
MESH = Subject(scheme="mesh", id="D011471", label="Prostatic Neoplasms", major=True)


def pubmed_record(native_id: str, status: str, entered: str, **fields: Any) -> SourceDocument:
    extra = {"status": status, "entrez_date": entered, **fields.pop("extra", {})}
    return paper(native_id, extra=extra, **fields)


def test_pubmed_to_refresh_selects_records_that_may_have_gained_mesh_or_a_pmc_text(
    url: str,
) -> None:
    def indexed(native_id: str, **fields: Any) -> SourceDocument:
        """Indexed for MEDLINE and with a PMCID."""
        return pubmed_record(
            native_id,
            "MEDLINE",
            fields.pop("entered", "2026-06-01"),
            subjects=[MESH],
            external_ids={"pmcid": f"PMC{native_id}"},
            **fields,
        )

    def released(native_id: str, release: str, **fields: Any) -> SourceDocument:
        extra = {"pmc_release_date": release, **fields.pop("extra", {})}
        return indexed(native_id, extra=extra, **fields)

    save(
        url,
        pubmed_record(
            "1",
            "Publisher",
            "2026-11-20",
            full_text=[PDF],
            licence="CC-BY",
            external_ids={"openalex": "W1"},
        ),
        pubmed_record("2", "In-Process", "2026-05-29"),  # entered more than 183 days ago
        indexed("3", entered="2026-11-20", full_text=[JATS]),
        pubmed_record("4", "PubMed-not-MEDLINE", "2026-11-20"),  # no PMCID yet
        # Released by PMC in the last 30 days, before or after the last fetch.
        released("5", "2026-11-20", extra={"is_manuscript": False, "copyright": "©"}),
        released("8", "2026-11-10", retrieved_at=datetime(2026, 11, 20, tzinfo=UTC)),
        released("6", "2026-10-20"),  # released too long ago: not open access
        released("7", "2026-12-15"),  # not released yet
        released("9", "2026-11-20", full_text=[JATS]),  # PMC link already there
        pubmed_record("10", "In-Data-Review", "2026-06-01"),
        indexed("11", entered="2026-11-20"),  # a PMCID, never in the bucket: PMC is not asked
        pubmed_record("12", "", "2026-11-20", content_type="book"),  # books get no PMCID
        paper(
            "2611.00001",
            id="arxiv:2611.00001",
            source=SourceName.ARXIV,
            content_type="preprint",
            url="https://arxiv.org/abs/2611.00001",
            extra={"status": "Publisher", "entrez_date": "2026-11-20"},
        ),
    )
    today = date(2026, 11, 29)

    candidates = asyncio.run(pubmed_to_refresh(url, today, limit=100))

    assert [candidate.native_id for candidate in candidates] == ["1", "10", "4", "5", "8"]
    first, _, fourth, fifth, eighth = candidates
    assert eighth.pmc_released
    assert (first.not_indexed, first.without_pmcid, first.pmc_released) == (True, True, False)
    assert (first.has_mesh, first.has_pmc) == (False, False)
    assert (first.full_text, first.licence) == ([PDF], "CC-BY")
    assert (first.external_ids, first.pmc_extra) == ({"openalex": "W1"}, {})
    assert (fourth.not_indexed, fourth.without_pmcid) == (False, True)
    assert (fifth.not_indexed, fifth.without_pmcid, fifth.pmc_released) == (False, False, True)
    assert (fifth.has_mesh, fifth.has_pmc) == (True, False)
    assert (fifth.external_ids, fifth.pmc_extra) == ({"pmcid": "PMC5"}, {"is_manuscript": False})
    # Part by part, by `id`.
    first_part = asyncio.run(pubmed_to_refresh(url, today, limit=2))
    assert [candidate.native_id for candidate in first_part] == ["1", "10"]
    rest = asyncio.run(pubmed_to_refresh(url, today, after="pubmed:10", limit=2))
    assert [candidate.native_id for candidate in rest] == ["4", "5"]


def test_save_refreshed_writes_only_changed_records_and_keeps_their_provenance(
    url: str,
) -> None:
    found_by = [
        QueryProvenance(topic="prostate_cancer", query="prostate cancer"),
        CitationProvenance(cited_by="pubmed:9"),
    ]
    save(
        url,
        pubmed_record("1", "Publisher", "2026-11-20", found_by=found_by),
        pubmed_record("2", "Publisher", "2026-11-20"),
    )
    before = datetime(2026, 11, 2, tzinfo=UTC)
    for document_id in ("pubmed:1", "pubmed:2"):
        set_timestamps(url, document_id, before)
    later = datetime(2026, 11, 29, 12, 0, tzinfo=UTC)
    result = CollectionResult(
        documents=[
            pubmed_record("1", "MEDLINE", "2026-11-20", subjects=[MESH], retrieved_at=later),
            pubmed_record("2", "Publisher", "2026-11-20", retrieved_at=later),
            pubmed_record("3", "MEDLINE", "2026-11-20", retrieved_at=later),  # deleted meanwhile
        ],
        stats=CollectionStats(documents=3, refresh=RefreshStats(records=3, mesh_added=1)),
    )
    run = RunInfo(
        source=SourceName.PUBMED,
        topics=[],
        arguments=["pubmed-refresh", "--store"],
        started_at=later,
        finished_at=later + timedelta(minutes=5),
    )

    report = asyncio.run(save_refreshed(url, result, run))

    assert (report.inserted, report.changed, report.unchanged) == (0, 1, 2)
    rows = {
        row["id"]: row
        for row in query(
            url, "SELECT id, subjects, found_by, retrieved_at, changed_at, extra FROM documents"
        )
    }
    assert set(rows) == {"pubmed:1", "pubmed:2"}
    changed, unchanged = rows["pubmed:1"], rows["pubmed:2"]
    assert changed["extra"]["status"] == "MEDLINE"
    assert changed["subjects"][0]["id"] == "D011471"
    assert changed["found_by"] == [entry.model_dump(exclude_none=True) for entry in found_by]
    assert changed["retrieved_at"] == later
    assert changed["changed_at"] > before
    assert (unchanged["retrieved_at"], unchanged["changed_at"]) == (RETRIEVED, before)
    [logged] = query(
        url,
        "SELECT topics, inserted, changed, unchanged, stats FROM crawl_runs WHERE id = $1",
        report.run_id,
    )
    assert (logged["topics"], logged["inserted"], logged["changed"], logged["unchanged"]) == (
        [],
        0,
        1,
        2,
    )
    assert logged["stats"]["refresh"]["mesh_added"] == 1


def test_stored_topics_are_those_of_successful_runs_with_the_same_arguments(url: str) -> None:
    command = ["pubmed", "--all-topics", "--store", "--resume"]
    log_run(url, ["a"], RETRIEVED, arguments=command)
    log_run(url, ["b"], RETRIEVED, arguments=command, ok=False)
    log_run(url, ["c"], RETRIEVED, arguments=[*command, "--max-depth", "0"])
    log_run(url, ["d"], RETRIEVED, arguments=command, source=SourceName.ARXIV)

    assert asyncio.run(stored_topics(url, SourceName.PUBMED, command)) == {"a"}


def test_a_stopped_run_is_logged_as_interrupted(url: str) -> None:
    result = CollectionResult(
        documents=[paper("1")],
        stats=CollectionStats(documents=1, unprocessed_requests=3),
        interrupted=True,
    )
    run = RunInfo(
        source=SourceName.PUBMED,
        topics=["a"],
        arguments=["pubmed", "--topic", "a", "--store"],
        started_at=RETRIEVED,
        finished_at=RETRIEVED,
    )

    asyncio.run(save_result(url, result, run))

    assert query(url, "SELECT ok, run_error FROM crawl_runs") == [
        {"ok": False, "run_error": "interrupted"}
    ]
    assert query(url, "SELECT id FROM documents") == [{"id": "pubmed:1"}]


class TopicSource(BaseScraper):
    """Three topics with one search each; paper 2 is a result of two of them."""

    source = SourceName.PUBMED
    SEARCHES = {"alpha": ["1", "2"], "beta": ["3", "2"], "gamma": ["4"]}
    # 11 matches no topic and the source does not know 14.
    TITLES = {
        "1": "Alpha one",
        "2": "Alpha and beta",
        "3": "Beta three",
        "4": "Gamma four",
        "10": "An alpha study",
        "11": "Unrelated",
        "12": "Gamma findings",
        "13": "A beta trial",
    }

    def __init__(self) -> None:
        self.lookups: list[list[str]] = []

    def scrape(self, request: ScrapeRequest) -> list[SourceDocument]:
        if request.is_lookup:
            self.lookups.append(list(request.ids))
        native_ids = request.ids if request.is_lookup else self.SEARCHES[request.query or ""]
        return [paper(i, title=self.TITLES[i]) for i in native_ids if i in self.TITLES]


class TopicLinks(LinkExtractor):
    """10 and 11 are cited from two topics; 12 from alpha, though it is about gamma."""

    source = SourceName.PUBMED
    REFERENCES = {"1": ["10", "11", "12"], "2": ["10"], "3": ["10", "11", "13"], "4": ["12", "14"]}

    def cited_ids(self, native_ids: Sequence[str]) -> dict[str, list[str]]:
        return {native_id: self.REFERENCES.get(native_id, []) for native_id in native_ids}


class Killed(BaseException):
    """Ends the crawler where it stands, as `kill -9` or a crash does."""


class TopicCrawl:
    """`crawler pubmed --topic alpha --topic beta --topic gamma --store --resume` on the fakes."""

    def __init__(self, directory: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.argv = ["pubmed"]
        for topic in ("alpha", "beta", "gamma"):
            path = directory / f"{topic}.yaml"
            text = f"id: {topic}\nlabel: {topic}\nterms: [{topic}]\nqueries: [{topic}]\n"
            path.write_text(text, encoding="utf-8")
            self.argv += ["--topic", str(path)]
        self.argv += ["--store", "--resume"]
        self.monkeypatch = monkeypatch
        self.source = TopicSource()
        self.crawled: list[str] = []

    def start(self, url: str, *, kill: str | None = None) -> int:
        """Run the command against `url`; `kill`: die once this topic is crawled, unstored."""

        async def crawl(
            seeds: Iterable[ScrapeRequest], *, options: CollectionOptions, **_factories: object
        ) -> CollectionResult:
            seeds = list(seeds)
            self.crawled.append(seeds[0].topics[0])
            result = await run_requests(
                seeds,
                options=options,
                source_factory=lambda _source: self.source,
                link_extractor_factory=lambda _source: TopicLinks(),
            )
            if seeds[0].topics == [kill]:
                raise Killed
            return result

        self.crawled.clear()
        self.source.lookups.clear()
        self.monkeypatch.setattr(cli, "database_url", lambda: url)
        self.monkeypatch.setattr(cli, "run_requests", crawl)
        return cli.main(self.argv)


def stored(url: str) -> dict[str, set[str]]:
    """The stored documents with the ways they were found, whatever their order."""
    rows = query(url, "SELECT id, found_by FROM documents")
    return {
        row["id"]: {json.dumps(entry, sort_keys=True) for entry in row["found_by"]} for row in rows
    }


def test_a_crawl_killed_in_its_second_topic_continues_and_ends_like_one_that_ran_through(
    url: str, database: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    crawl = TopicCrawl(tmp_path, monkeypatch)

    # First start: killed after the second topic was crawled, before it is stored.
    with pytest.raises(Killed):
        crawl.start(url, kill="beta")

    assert crawl.crawled == ["alpha", "beta"]
    assert query(url, "SELECT topics, ok FROM crawl_runs") == [{"topics": ["alpha"], "ok": True}]
    # 12 is cited by an alpha paper but has no alpha term: each topic keeps what is its own.
    assert set(stored(url)) == {"pubmed:1", "pubmed:2", "pubmed:10"}

    # Second start of the same command: the first topic is skipped, the rest is crawled.
    assert crawl.start(url) == 0

    assert crawl.crawled == ["beta", "gamma"]
    # 10 is stored and not fetched again; 12 is fetched for gamma, which keeps it.
    assert crawl.source.lookups == [["11", "13"], ["12", "14"]]
    runs = query(url, "SELECT topics, ok, arguments FROM crawl_runs ORDER BY id")
    assert [(run["topics"], run["ok"]) for run in runs] == [
        (["alpha"], True),
        (["beta"], True),
        (["gamma"], True),
    ]
    assert all(run["arguments"] == crawl.argv for run in runs)
    assert set(stored(url)) == {
        f"pubmed:{native_id}" for native_id in ("1", "2", "3", "4", "10", "12", "13")
    }

    # The same documents, found the same ways, as the command stores without the kill.
    with fresh_schema(database) as other:
        assert crawl.start(other) == 0
        assert crawl.crawled == ["alpha", "beta", "gamma"]
        assert stored(other) == stored(url)

    # Third start: nothing is left.
    assert crawl.start(url) == 0
    assert crawl.crawled == []


def test_duplicates_by_doi_and_the_last_run_of_a_source(url: str) -> None:
    preprint = paper(
        "2601.00001",
        id="arxiv:2601.00001",
        source=SourceName.ARXIV,
        content_type="preprint",
        doi="10.1000/x",
    )
    save(url, paper("1", doi="10.1000/x"), paper("2", doi="10.1000/y"))
    last = save(url, preprint)

    assert query(url, DUPLICATES) == [{"doi": "10.1000/x", "ids": ["arxiv:2601.00001", "pubmed:1"]}]
    assert query(url, LAST_RUNS) == [
        {"source": "pubmed", "id": last.run_id, "finished_at": RETRIEVED + timedelta(minutes=5)}
    ]


# Queries from Documentation/design/storage.md; the matcher's reads are tested in matcher/db.
DUPLICATES = """
SELECT doi, array_agg(id ORDER BY id) AS ids
FROM documents
WHERE doi IS NOT NULL
GROUP BY doi
HAVING count(*) > 1
"""
LAST_RUNS = """
SELECT DISTINCT ON (source) source, id, finished_at
FROM crawl_runs
ORDER BY source, finished_at DESC, id DESC
"""


class RefreshCopies:
    def __init__(self, error: Exception | None = None) -> None:
        self.asked: list[list[str]] = []
        self.error = error

    def open_access(self, dois: Sequence[str]) -> dict[str, OpenAccessCopy]:
        self.asked.append(list(dois))
        if self.error:
            raise self.error
        return {
            doi: OpenAccessCopy(
                full_text=[
                    FullTextLocator(
                        kind="pdf",
                        url="https://example.org/paper.pdf",
                        media_type="application/pdf",
                    )
                ],
                licence="CC-BY",
                openalex_id="W1",
            )
            for doi in dois
        }


def test_refresh_backfills_stored_metadata_without_a_recrawl_and_is_idempotent(url: str) -> None:
    save(
        url,
        paper(
            "1",
            doi="10.1/one",
            language=None,
            title="Prostatakrebs: Nachsorge und Therapie nach der radikalen Prostatektomie",
            extra={"keep": "value"},
            found_by=[CitationProvenance(cited_by="pubmed:2")],
        ),
        paper("2"),
    )
    set_timestamps(url, "pubmed:1", LONG_AGO)
    before = query(url, "SELECT retrieved_at, found_by FROM documents WHERE id='pubmed:1'")[0]
    client = RefreshCopies()
    report = asyncio.run(refresh_documents(url, batch_size=1, open_access=client))  # type: ignore[arg-type]
    assert (report.scanned, report.changed, report.unchanged) == (2, 1, 1)
    row = query(
        url,
        "SELECT extra, language, full_text, external_ids, retrieved_at,found_by,changed_at"
        " FROM documents WHERE id='pubmed:1'",
    )[0]
    assert row["extra"] == {"keep": "value", "metadata_language": "de"}
    assert row["language"] is None and row["external_ids"]["openalex"] == "W1"
    assert row["full_text"][0]["url"] == "https://example.org/paper.pdf"
    assert row["retrieved_at"] == before["retrieved_at"] and row["found_by"] == before["found_by"]
    assert row["changed_at"] > LONG_AGO
    again = asyncio.run(refresh_documents(url, open_access=client))  # type: ignore[arg-type]
    assert (again.changed, again.unchanged) == (0, 2)
    assert client.asked == [["10.1/one"]]


def test_refresh_replaces_blocked_openalex_links_but_preserves_pmc(url: str) -> None:
    blocked = FullTextLocator(kind="pdf", url="https://www.sciencedirect.com/paper.pdf")
    pmc = FullTextLocator(kind="jats", url="https://pmc.example.org/paper.xml")
    save(
        url,
        paper("1", doi="10.1/one", full_text=[blocked], external_ids={"openalex": "W1"}),
        paper("2", doi="10.1/two", full_text=[pmc], licence="CC-BY-NC"),
    )
    client = RefreshCopies()
    asyncio.run(refresh_documents(url, open_access=client))  # type: ignore[arg-type]
    assert client.asked == [["10.1/one"]]
    rows = query(url, "SELECT full_text, licence FROM documents ORDER BY id")
    assert rows[0]["full_text"][0]["url"] == "https://example.org/paper.pdf"
    assert rows[1]["full_text"][0]["url"] == pmc.url and rows[1]["licence"] == "CC-BY-NC"


def test_refresh_limits_scope_and_still_marks_language_when_openalex_fails(url: str) -> None:
    save(
        url,
        paper(
            "1",
            doi="10.1/one",
            title="Prostatakrebs: Nachsorge und Therapie nach der radikalen Prostatektomie",
        ),
        video("v", FAR_AHEAD),
    )
    report = asyncio.run(
        refresh_documents(
            url,
            source=SourceName.PUBMED,
            limit=1,
            open_access=RefreshCopies(ValueError("bad response")),
        )
    )  # type: ignore[arg-type]
    assert (report.scanned, report.changed, report.lookup_failures) == (1, 1, 1)
    assert (
        query(url, "SELECT extra FROM documents WHERE id='pubmed:1'")[0]["extra"][
            "metadata_language"
        ]
        == "de"
    )
    assert query(url, "SELECT extra FROM documents WHERE id='youtube:v'")[0]["extra"] == {}


def test_refresh_does_not_overwrite_concurrent_content_changes(url: str) -> None:
    save(url, paper("1", doi="10.1/one"))

    class ConcurrentCopies(RefreshCopies):
        def open_access(self, dois: Sequence[str]) -> dict[str, OpenAccessCopy]:
            query(
                url,
                "UPDATE documents SET title='New metadata', extra='{\"keep\":true}',"
                " changed_at=now() WHERE id='pubmed:1'",
            )
            return super().open_access(dois)

    report = asyncio.run(refresh_documents(url, open_access=ConcurrentCopies()))  # type: ignore[arg-type]
    assert report.conflicts == 1 and report.changed == 0
    assert query(url, "SELECT title,extra FROM documents WHERE id='pubmed:1'") == [
        {"title": "New metadata", "extra": {"keep": True}}
    ]
