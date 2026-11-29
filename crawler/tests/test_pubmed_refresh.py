from email.message import Message
from typing import Any
from urllib.error import HTTPError
from urllib.request import Request

from crawler.models import (
    CollectionResult,
    CollectionStats,
    FullTextLocator,
    RefreshStats,
    SourceDocument,
    SourceName,
    Subject,
)
from crawler.pubmed_refresh import (
    NewPmcOnly,
    lookups,
    refresh_source,
    refreshed,
    with_stored_copies,
)
from crawler.sources.pubmed import PubMedScraper
from crawler.store import RefreshCandidate

BUCKET = "https://pmc-oa-opendata.s3.amazonaws.com"
JATS = FullTextLocator(kind="jats", url=f"{BUCKET}/PMC1.2/PMC1.2.xml", media_type="application/xml")
OLD_JATS = FullTextLocator(kind="jats", url=f"{BUCKET}/PMC1.1/PMC1.1.xml")
PDF = FullTextLocator(kind="pdf", url="https://example.org/1.pdf", media_type="application/pdf")
MESH = Subject(scheme="mesh", id="D011471", label="Prostatic Neoplasms", major=True)


def record(native_id: str, **fields: Any) -> SourceDocument:
    values: dict[str, Any] = {
        "id": f"pubmed:{native_id}",
        "source": SourceName.PUBMED,
        "content_type": "journal_article",
        "source_id": native_id,
        "title": "Prostate cancer",
        "url": f"https://pubmed.ncbi.nlm.nih.gov/{native_id}/",
    }
    return SourceDocument.model_validate(values | fields)


def stored(native_id: str, **fields: Any) -> RefreshCandidate:
    values: dict[str, Any] = {
        "native_id": native_id,
        "not_indexed": True,
        "without_pmcid": True,
        "pmc_released": False,
        "has_mesh": False,
        "has_pmc": False,
        "full_text": [],
        "licence": None,
        "external_ids": {},
        "pmc_extra": {},
    }
    return RefreshCandidate.model_validate(values | fields)


def with_pmc(native_id: str, **fields: Any) -> RefreshCandidate:
    """A stored record that PMC answered for: link, licence and PMC fields."""
    return stored(
        native_id,
        without_pmcid=False,
        has_pmc=True,
        full_text=[OLD_JATS, PDF],
        licence="CC-BY",
        external_ids={"pmcid": f"PMC{native_id}", "pmc_version": "1", "openalex": "W1"},
        pmc_extra={"is_manuscript": False},
        **fields,
    )


def test_the_records_are_fetched_in_batches_of_200() -> None:
    requests = lookups([stored(str(number)) for number in range(1, 402)])

    assert [len(request.ids) for request in requests] == [200, 200, 1]
    assert {request.source for request in requests} == {SourceName.PUBMED}
    assert requests[0].ids[:2] == ["1", "2"]
    assert requests[2].ids == ["401"]


def test_a_new_pmc_link_comes_before_the_stored_openalex_copy() -> None:
    document = record("1", full_text=[JATS], licence="CC-BY-NC", external_ids={"pmcid": "PMC1"})

    kept = with_stored_copies(
        document,
        stored("1", full_text=[PDF], licence="CC-BY", external_ids={"openalex": "W1"}),
    )

    assert kept.full_text == [JATS, PDF]
    assert kept.licence == "CC-BY-NC"
    assert kept.external_ids == {"pmcid": "PMC1", "openalex": "W1"}


def test_without_a_pmc_link_the_stored_openalex_copy_and_its_licence_stay() -> None:
    kept = with_stored_copies(
        record("1"),
        stored("1", full_text=[PDF], licence="CC-BY", external_ids={"openalex": "W1"}),
    )

    assert (kept.full_text, kept.licence, kept.external_ids) == ([PDF], "CC-BY", {"openalex": "W1"})


def test_a_record_pmc_was_not_asked_for_keeps_what_pmc_answered_before() -> None:
    kept = with_stored_copies(record("1", external_ids={"pmcid": "PMC1"}), with_pmc("1"))

    assert kept.full_text == [OLD_JATS, PDF]
    assert kept.licence == "CC-BY"
    assert kept.external_ids == {"pmcid": "PMC1", "pmc_version": "1", "openalex": "W1"}
    assert kept.extra == {"is_manuscript": False}


def test_after_a_pmc_release_pmcs_answer_counts() -> None:
    previous = stored(
        "1",
        without_pmcid=False,
        pmc_released=True,
        full_text=[PDF],
        licence="CC-BY",
        external_ids={"pmcid": "PMC1", "openalex": "W1"},
    )

    released = with_stored_copies(
        record("1", full_text=[JATS], licence="CC-BY-NC", external_ids={"pmcid": "PMC1"}),
        previous,
    )
    assert (released.full_text, released.licence) == ([JATS, PDF], "CC-BY-NC")
    # Not in the bucket yet: the OpenAlex copy and its licence stay.
    waiting = with_stored_copies(record("1", external_ids={"pmcid": "PMC1"}), previous)
    assert (waiting.full_text, waiting.licence) == ([PDF], "CC-BY")


def test_pmc_is_asked_only_for_pmcids_new_to_a_record_or_released_since_its_fetch() -> None:
    asked: list[str] = []

    def fetch(request: Request, _timeout: float) -> bytes:
        asked.append(request.full_url)
        raise HTTPError(request.full_url, 404, "Not Found", Message(), None)

    pmc = NewPmcOnly(frozenset({"PMC1"}), fetch=fetch, sleep=lambda _seconds: None)

    known = record("1", external_ids={"pmcid": "PMC1"})
    assert pmc.enrich(known) is known
    assert asked == []
    pmc.enrich(record("2", external_ids={"pmcid": "PMC2"}))
    assert len(asked) == 1
    assert "prefix=PMC2." in asked[0]


def test_the_scraper_asks_pmc_for_new_pmcids_only_and_never_openalex() -> None:
    create = refresh_source([with_pmc("1"), with_pmc("2", pmc_released=True), stored("3")])

    scraper = create(SourceName.PUBMED)

    assert isinstance(scraper, PubMedScraper)
    assert isinstance(scraper._pmc, NewPmcOnly)
    assert scraper._pmc._known == {"PMC1"}
    assert scraper._open_access is None


def test_the_result_counts_what_the_records_gained() -> None:
    candidates = [
        stored("1"),
        stored("2", not_indexed=False, without_pmcid=False, pmc_released=True, has_mesh=True),
        stored("3"),
        stored("4"),
    ]
    result = CollectionResult(
        documents=[
            record("1", subjects=[MESH]),
            record("2", subjects=[MESH], full_text=[JATS]),
            record("3", subjects=[Subject(scheme="keyword", label="biopsy")]),
        ],
        stats=CollectionStats(documents=3, lookups_missing=1),
    )

    stats = refreshed(result, candidates).stats

    assert stats.refresh == RefreshStats(
        records=4, not_indexed=3, without_pmcid=3, pmc_released=1, mesh_added=1, pmc_added=1
    )
    assert (stats.documents, stats.lookups_missing) == (3, 1)
