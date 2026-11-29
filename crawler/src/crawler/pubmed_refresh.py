"""`pubmed-refresh`: fetch stored PubMed records again for what arrives after they were stored.

MEDLINE adds MeSH terms weeks after a record enters PubMed, PubMed links many articles to PMC
only later, and PMC releases some full texts only after an embargo; the nightly crawl fetches a
record once, close to its entry (Documentation/design/sources.md#notes-per-source).
"""

from collections.abc import Callable, Sequence
from typing import Any

from crawler.models import (
    CollectionResult,
    RefreshStats,
    ScrapeRequest,
    SourceDocument,
    SourceName,
)
from crawler.sources.base import BaseScraper
from crawler.sources.pmc import EXTRA_KEYS as PMC_EXTRA_KEYS
from crawler.sources.pmc import LOCATOR_KIND as PMC_LOCATOR_KIND
from crawler.sources.pmc import PmcClient
from crawler.sources.pubmed import EFETCH_BATCH_SIZE, PubMedScraper
from crawler.store import RefreshCandidate

PART_SIZE = 10_000
"""Records per part. Each part is fetched, printed and stored on its own, so a run holds no more
than this in memory and a stopped run loses one part at most."""
PMC_IDS = ("pmc_version", "nihms")
"""The external IDs that PMC adds."""


class NewPmcOnly(PmcClient):
    """PMC for the PMCIDs that are new to a record or that PMC released lately. For the others
    PMC would answer as before, so the record keeps what it has (`with_stored_copies`)."""

    def __init__(self, known: frozenset[str], **options: Any) -> None:
        super().__init__(**options)
        self._known = known

    def enrich(self, document: SourceDocument) -> SourceDocument:
        if document.external_ids.get("pmcid") in self._known:
            return document
        return super().enrich(document)


def lookups(candidates: Sequence[RefreshCandidate]) -> list[ScrapeRequest]:
    """The records as PubMed lookups, one efetch batch each."""
    ids = [candidate.native_id for candidate in candidates]
    return [
        ScrapeRequest(source=SourceName.PUBMED, ids=ids[offset : offset + EFETCH_BATCH_SIZE])
        for offset in range(0, len(ids), EFETCH_BATCH_SIZE)
    ]


def refresh_source(candidates: Sequence[RefreshCandidate]) -> Callable[[SourceName], BaseScraper]:
    """What gives the run its scraper: PubMed, PMC for new PMCIDs only, and no OpenAlex, whose
    links stay as stored and which `crawler refresh` asks for new ones."""
    known = frozenset(
        pmcid for candidate in candidates if (pmcid := _known_pmcid(candidate)) is not None
    )

    def create(_source: SourceName) -> BaseScraper:
        return PubMedScraper.from_env(pmc=NewPmcOnly(known), open_access=False)

    return create


def with_stored_copies(document: SourceDocument, stored: RefreshCandidate) -> SourceDocument:
    """The record as fetched again, with what it keeps of the stored one.

    Where PMC was not asked (`NewPmcOnly`), the stored PMC link, licence and PMC fields stay.
    Otherwise PMC's answer replaces them. Either way an OpenAlex PDF stays after the PMC link as a
    fallback, with its licence and OpenAlex ID if the record brings none.
    """
    pmcid = document.external_ids.get("pmcid")
    pmc_kept = pmcid is not None and pmcid == _known_pmcid(stored)
    urls = {locator.url for locator in document.full_text}
    kept = [
        locator
        for locator in stored.full_text
        if (pmc_kept or locator.kind != PMC_LOCATOR_KIND) and locator.url not in urls
    ]
    external_ids = dict(document.external_ids)
    extra = dict(document.extra)
    if pmc_kept:
        for key in PMC_IDS:
            if key in stored.external_ids:
                external_ids.setdefault(key, stored.external_ids[key])
        for key in PMC_EXTRA_KEYS:
            if key in stored.pmc_extra:
                extra.setdefault(key, stored.pmc_extra[key])
    if "openalex" in stored.external_ids:
        external_ids.setdefault("openalex", stored.external_ids["openalex"])
    return document.model_copy(
        update={
            "full_text": [*document.full_text, *kept],
            "licence": document.licence or (stored.licence if kept or pmc_kept else None),
            "external_ids": external_ids,
            "extra": extra,
        }
    )


def refreshed(result: CollectionResult, candidates: Sequence[RefreshCandidate]) -> CollectionResult:
    """The result with what the records keep of the stored ones, and in `stats.refresh` what they
    gained."""
    stored = {candidate.native_id: candidate for candidate in candidates}
    documents = [
        with_stored_copies(document, stored[document.source_id])
        if document.source_id in stored
        else document
        for document in result.documents
    ]
    before = [(stored.get(document.source_id), document) for document in documents]
    stats = RefreshStats(
        records=len(candidates),
        not_indexed=sum(candidate.not_indexed for candidate in candidates),
        without_pmcid=sum(candidate.without_pmcid for candidate in candidates),
        pmc_released=sum(candidate.pmc_released for candidate in candidates),
        mesh_added=sum(
            1
            for candidate, document in before
            if candidate and not candidate.has_mesh and _has_mesh(document)
        ),
        pmc_added=sum(
            1
            for candidate, document in before
            if candidate and not candidate.has_pmc and _has_pmc(document)
        ),
    )
    return result.model_copy(
        update={
            "documents": documents,
            "stats": result.stats.model_copy(update={"refresh": stats}),
        }
    )


def _known_pmcid(candidate: RefreshCandidate) -> str | None:
    """The stored PMCID if PMC would answer for it as before, as it did not release it lately."""
    return None if candidate.pmc_released else candidate.external_ids.get("pmcid")


def _has_mesh(document: SourceDocument) -> bool:
    return any(subject.scheme == "mesh" for subject in document.subjects)


def _has_pmc(document: SourceDocument) -> bool:
    return any(locator.kind == PMC_LOCATOR_KIND for locator in document.full_text)
