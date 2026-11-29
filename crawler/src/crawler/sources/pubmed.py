import logging
import os
import re
import time
import xml.etree.ElementTree as ET
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.error import HTTPError

from Bio import Entrez
from pydantic import JsonValue

from crawler.models import (
    Author,
    ScrapeRequest,
    SourceDocument,
    SourceName,
    Subject,
    source_document_id,
)
from crawler.sources.base import BaseScraper
from crawler.sources.fields import bare_orcid, language_tag, normalize_doi
from crawler.sources.openalex import OpenAlexClient
from crawler.sources.pmc import PmcClient

logger = logging.getLogger(__name__)

EFETCH_BATCH_SIZE = 200
"""IDs per efetch call; NCBI asks for batches and Biopython switches to POST for long lists."""
MAX_SEARCH_RESULTS = 9_999
"""PubMed returns at most this many IDs per search."""
NCBI_REQUESTS_PER_SECOND = "NCBI_REQUESTS_PER_SECOND"
"""Env var for the NCBI request rate; our key allows 5 requests/s, shared by every user of it."""
RATE_WITH_KEY = 5.0
RATE_WITHOUT_KEY = 3.0
NOT_INDEXED = ("Publisher", "In-Process", "In-Data-Review")
"""`MedlineCitation/@Status` of the records that MEDLINE has not indexed yet, so without MeSH
terms; `PubMed-not-MEDLINE` records never get any."""
REFRESH_WINDOW = timedelta(days=183)
"""`pubmed-refresh` fetches a record again that MEDLINE has not indexed or that has no PMCID while
it entered PubMed no longer ago than this. 85 % of the records stored 2 to 6 months after their
entry had MeSH terms (VM, 29.11.2026); PubMed's share of articles with a PMC full text grows for
about as long."""
RELEASE_WINDOW = timedelta(days=30)
"""`pubmed-refresh` fetches a record with a PMCID but no PMC link again for this long after its PMC
release date: the PMC bucket may get the article some days later."""

_PMID = re.compile(r"[1-9][0-9]{0,9}")
# Biopython keeps the formatting tags and MathML of mixed-content elements (title, abstract,
# keywords, affiliations) as raw tags, but leaves the text unescaped (`p<0.05`). So only
# these tags are removed, never everything between `<` and `>`.
_MARKUP_TAG = re.compile(
    r'</?(?:b|i|u|sup|sub|DispFormula|semantics|m[a-z]+)(?:\s+[\w:-]+="[^"]*")*\s*/?>'
)
_MATH_ANNOTATION = re.compile(r"<annotation(?:-xml)?\b.*?</annotation(?:-xml)?>", re.DOTALL)
_MONTHS = {
    name: number
    for number, name in enumerate(
        ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1
    )
}


class NcbiUnavailable(OSError):
    """NCBI could not answer a request right now; as an `OSError`, the runner tries it again.

    On the VM, 5 to 7 of 3,644 search requests failed each night, never the same ones
    (18.11.2026): with an error element in the answer (`Search Backend failed: …`, a
    `RuntimeError` in Biopython) or with HTTP 400. Both pass.
    """


@contextmanager
def ncbi_request() -> Iterator[None]:
    """Around an E-utilities call and the reading of its answer: see `NcbiUnavailable`."""
    try:
        yield
    except RuntimeError as error:
        raise NcbiUnavailable(str(error)) from error
    except HTTPError as error:
        if error.code != 400:
            raise
        raise NcbiUnavailable(str(error)) from error


def is_pmid(value: str) -> bool:
    return _PMID.fullmatch(value) is not None


def inline_text(value: object) -> str:
    """Plain text of a mixed-content element: `<sup>177</sup>Lu` → `177Lu`; `p<0.05` stays."""
    text = _MARKUP_TAG.sub("", _MATH_ANNOTATION.sub("", str(value or "")))
    return " ".join(text.split())


def ncbi_credentials_from_env() -> tuple[str | None, str | None]:
    email = os.getenv("NCBI_ENTREZ_EMAIL") or ""
    return email.strip() or None, os.getenv("NCBI_API_KEY") or None


def ncbi_requests_per_second(api_key: str | None, value: str | None) -> float:
    """The configured rate, else the limit of our key (5/s) or the keyless limit (3/s)."""
    default = RATE_WITH_KEY if api_key else RATE_WITHOUT_KEY
    if not value or not value.strip():
        return default
    try:
        rate = float(value)
    except ValueError:
        rate = 0.0
    if not rate > 0 or rate == float("inf"):
        logger.warning(
            "Ignoring %s=%r, using %g requests/s", NCBI_REQUESTS_PER_SECOND, value, default
        )
        return default
    return rate


class NcbiThrottle:
    """Keeps at least `1 / rate` seconds between NCBI requests.

    Biopython waits only 0.1 s between requests once a key is set (10/s), above the 5/s of
    our key. The scraper and the link extractor share one throttle, like Biopython's state.
    """

    def __init__(
        self,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._clock = clock
        self._sleep = sleep
        self._previous: float | None = None

    def wait(self, requests_per_second: float) -> None:
        now = self._clock()
        if self._previous is not None:
            remaining = self._previous + 1 / requests_per_second - now
            if remaining > 0:
                self._sleep(remaining)
                now += remaining
        self._previous = now


NCBI_THROTTLE = NcbiThrottle()


def configure_entrez(entrez: Any, email: str | None, api_key: str | None) -> None:
    """Set the NCBI identification, which Biopython keeps in module-global state.

    The scraper and the link extractor share that state, so both call this before each
    request. `max_tries=1` leaves retries to Crawlee.
    """
    entrez.email = email
    entrez.tool = "patient-journey-matcher"
    entrez.api_key = api_key or None
    entrez.max_tries = 1


def _attributes(value: Any) -> Mapping[str, Any]:
    attributes = getattr(value, "attributes", None)
    return attributes if isinstance(attributes, Mapping) else {}


def _major(value: Any) -> bool | None:
    flag = _attributes(value).get("MajorTopicYN")
    return None if flag is None else flag == "Y"


class PubMedScraper(BaseScraper):
    """PubMed discovery and XML metadata parsing; PMC adds licence and full text, OpenAlex
    open-access copies of the papers PMC does not hold."""

    source = SourceName.PUBMED

    def __init__(
        self,
        email: str | None = None,
        api_key: str | None = None,
        *,
        entrez: Any = Entrez,
        pmc: PmcClient | None = None,
        open_access: OpenAlexClient | None = None,
        requests_per_second: float | None = None,
        throttle: NcbiThrottle | None = None,
    ) -> None:
        self._email = email.strip() if email else None
        self._api_key = api_key or None
        self._entrez = entrez
        self._rate = requests_per_second or ncbi_requests_per_second(self._api_key, None)
        self._throttle = throttle or NCBI_THROTTLE
        self._pmc = pmc
        self._open_access = open_access

    @classmethod
    def from_env(cls, *, pmc: PmcClient | None = None, open_access: bool = True) -> "PubMedScraper":
        """`open_access=False`: without OpenAlex, which `crawler refresh` can ask later."""
        email, api_key = ncbi_credentials_from_env()
        return cls(
            email=email,
            api_key=api_key,
            pmc=pmc or PmcClient(),
            open_access=OpenAlexClient.from_env() if open_access else None,
            requests_per_second=ncbi_requests_per_second(
                api_key, os.getenv(NCBI_REQUESTS_PER_SECOND)
            ),
        )

    def scrape(self, request: ScrapeRequest) -> list[SourceDocument]:
        if request.source is not self.source:
            raise ValueError("PubMed scraper received a request for another source")
        configure_entrez(self._entrez, self._email, self._api_key)
        identifiers = request.ids if request.is_lookup else self._search(request)
        documents = self._fetch(identifiers)
        if self._pmc is not None:
            documents = [self._enrich(self._pmc, document) for document in documents]
        if self._open_access is not None:
            documents = self._add_open_access(self._open_access, documents)
        return documents

    @staticmethod
    def _add_open_access(
        open_access: OpenAlexClient, documents: list[SourceDocument]
    ) -> list[SourceDocument]:
        """Open-access copies for the records with a DOI but no full text from PMC.

        Unlike PMC errors, OpenAlex errors only log: a daily budget that ran out must not stop
        the crawl, and the next run of a search asks again.
        """
        dois = [d.doi for d in documents if d.doi and not d.full_text]
        if not dois:
            return documents
        try:
            copies = open_access.open_access(dois)
        except (OSError, ValueError) as error:  # HTTP and network errors, broken JSON
            logger.warning("OpenAlex lookup failed for %d record(s): %s", len(dois), error)
            return documents
        enriched: list[SourceDocument] = []
        for document in documents:
            copy = copies.get(document.doi or "") if not document.full_text else None
            if copy is None:
                enriched.append(document)
                continue
            external_ids = dict(document.external_ids)
            if copy.openalex_id:
                external_ids["openalex"] = copy.openalex_id
            enriched.append(
                document.model_copy(
                    update={
                        "full_text": copy.full_text,
                        "licence": document.licence or copy.licence,
                        "external_ids": external_ids,
                    }
                )
            )
        return enriched

    @staticmethod
    def _enrich(pmc: PmcClient, document: SourceDocument) -> SourceDocument:
        """Network errors fail the request, so Crawlee retries it: a record that only looks
        as if PMC did not have it would lose its licence and full text for good. A broken
        PMC answer for one record leaves just that record without them."""
        try:
            return pmc.enrich(document)
        except (ET.ParseError, ValueError) as error:
            logger.warning("PMC lookup failed for %s: %s", document.id, error)
            return document

    def _search(self, request: ScrapeRequest) -> list[str]:
        if not request.query:
            raise ValueError("PubMed search requires a query")
        search_arguments: dict[str, Any] = {
            "db": "pubmed",
            "retmax": min(request.max_results, MAX_SEARCH_RESULTS),
            "retmode": "xml",
            "term": request.query,
        }
        if request.since:
            # Entry date: when the record reached PubMed, so late-indexed papers are not
            # missed. Without `sort`, PubMed lists the newest entries first, so a capped
            # search keeps them too; a publication date sort would put them last.
            search_arguments.update(
                mindate=request.since.strftime("%Y/%m/%d"),
                maxdate="3000/12/31",
                datetype="edat",
            )
        else:
            search_arguments["sort"] = "relevance"

        self._throttle.wait(self._rate)
        with ncbi_request():
            search_handle = self._entrez.esearch(**search_arguments)
            try:
                return [str(value) for value in self._entrez.read(search_handle)["IdList"]]
            finally:
                search_handle.close()

    def _fetch(self, identifiers: Sequence[str]) -> list[SourceDocument]:
        """Articles and books (Biopython lists them apart), in the order of the IDs."""
        documents: list[SourceDocument] = []
        for offset in range(0, len(identifiers), EFETCH_BATCH_SIZE):
            batch = identifiers[offset : offset + EFETCH_BATCH_SIZE]
            self._throttle.wait(self._rate)
            with ncbi_request():
                fetch_handle = self._entrez.efetch(db="pubmed", id=",".join(batch), retmode="xml")
                try:
                    response = self._entrez.read(fetch_handle)
                finally:
                    fetch_handle.close()
            parsed = [
                *(self.parse_article(article) for article in response.get("PubmedArticle", [])),
                *(self.parse_book(book) for book in response.get("PubmedBookArticle", [])),
            ]
            position = {pmid: index for index, pmid in enumerate(batch)}
            parsed.sort(key=lambda document: position.get(document.source_id, len(batch)))
            documents.extend(parsed)
        return documents

    @classmethod
    def parse_article(cls, article_record: Mapping[str, Any]) -> SourceDocument:
        citation = article_record["MedlineCitation"]
        article = citation["Article"]
        pubmed_data = article_record.get("PubmedData", {})
        source_id = str(citation["PMID"])
        article_ids = cls._article_ids(pubmed_data)
        languages = article.get("Language", [])
        return SourceDocument(
            id=source_document_id(cls.source, source_id),
            source=cls.source,
            content_type="journal_article",
            source_id=source_id,
            version=_attributes(citation["PMID"]).get("Version"),
            title=inline_text(article.get("ArticleTitle")).removesuffix("."),
            url=f"https://pubmed.ncbi.nlm.nih.gov/{source_id}/",
            authors=cls._authors(article),
            abstract=cls._abstract(article) or None,
            language=language_tag(languages[0]) if languages else None,
            published_at=cls._publication_date(article),
            source_updated_at=cls._date_time(citation.get("DateRevised")),
            doi=normalize_doi(article_ids.get("doi")),
            journal=str(article.get("Journal", {}).get("Title", "")).strip() or None,
            publication_types=[
                str(value).strip()
                for value in article.get("PublicationTypeList", [])
                if str(value).strip()
            ],
            subjects=cls._subjects(citation),
            external_ids={
                name: article_ids[key]
                for key, name in (("pmc", "pmcid"), ("mid", "nihms"))
                if key in article_ids
            },
            extra=cls._extra(citation, article, pubmed_data),
        )

    @classmethod
    def parse_book(cls, book_record: Mapping[str, Any]) -> SourceDocument:
        """A book or book chapter of NCBI Bookshelf, e.g. StatPearls or the PDQ summaries."""
        document = book_record["BookDocument"]
        book = document.get("Book", {})
        book_data = book_record.get("PubmedBookData", {})
        source_id = str(document["PMID"])
        article_ids = {**cls._article_ids(book_data), **cls._article_ids(document)}
        languages = document.get("Language", [])
        book_title = inline_text(book.get("BookTitle"))
        title = inline_text(document.get("ArticleTitle")) or book_title
        return SourceDocument(
            id=source_document_id(cls.source, source_id),
            source=cls.source,
            content_type="book",
            source_id=source_id,
            version=_attributes(document["PMID"]).get("Version"),
            title=title.removesuffix("."),
            url=f"https://pubmed.ncbi.nlm.nih.gov/{source_id}/",
            authors=cls._book_authors(document, book),
            abstract=cls._abstract(document) or None,
            language=language_tag(languages[0]) if languages else None,
            # The chapter's own date, which PubMed cites; the book's date is when it started.
            published_at=cls._date_string(document.get("ContributionDate") or book.get("PubDate")),
            source_updated_at=cls._date_time(
                document.get("DateRevised") or document.get("ContributionDate")
            ),
            doi=normalize_doi(article_ids.get("doi")),
            journal=book_title or None,
            publication_types=[
                str(value).strip()
                for value in document.get("PublicationType", [])
                if str(value).strip()
            ],
            subjects=cls._subjects(document),
            external_ids={"bookshelf_id": article_ids["bookaccession"]}
            if "bookaccession" in article_ids
            else {},
            extra=cls._extra(document, document, book_data),
        )

    @classmethod
    def _book_authors(cls, document: Mapping[str, Any], book: Mapping[str, Any]) -> list[Author]:
        """The chapter's authors, else the book's; editors are not authors."""
        for container in (document, book):
            authors = [
                author
                for author_list in container.get("AuthorList", [])
                if _attributes(author_list).get("Type", "authors") == "authors"
                for author in author_list
            ]
            if authors:
                return cls._authors({"AuthorList": authors})
        return []

    @staticmethod
    def _article_ids(pubmed_data: Mapping[str, Any]) -> dict[str, str]:
        """`ArticleIdList` by `IdType`, e.g. doi, pmc, mid."""
        ids: dict[str, str] = {}
        for value in pubmed_data.get("ArticleIdList", []):
            id_type = _attributes(value).get("IdType")
            text = str(value).strip()
            if id_type and text and id_type not in ids:
                ids[str(id_type)] = text
        return ids

    @staticmethod
    def _abstract(article: Mapping[str, Any]) -> str:
        sections = article.get("Abstract", {}).get("AbstractText", [])
        rendered: list[str] = []
        for section in sections:
            text = inline_text(section)
            if not text:
                continue
            label = str(_attributes(section).get("Label", "")).strip()
            rendered.append(f"{label}: {text}" if label else text)
        return "\n".join(rendered)

    @staticmethod
    def _authors(article: Mapping[str, Any]) -> list[Author]:
        authors: list[Author] = []
        for author in article.get("AuthorList", []):
            name = inline_text(author.get("CollectiveName"))
            if not name:
                given = str(author.get("ForeName") or author.get("Initials") or "").strip()
                family = str(author.get("LastName", "")).strip()
                name = " ".join(part for part in (given, family) if part)
            if not name:
                continue
            orcid = next(
                (
                    bare_orcid(value)
                    for value in author.get("Identifier", [])
                    if _attributes(value).get("Source") == "ORCID"
                ),
                None,
            )
            affiliations = author.get("AffiliationInfo", [])
            affiliation = inline_text(affiliations[0].get("Affiliation")) if affiliations else ""
            authors.append(Author(name=name, orcid=orcid, affiliation=affiliation or None))
        return authors

    @staticmethod
    def _subjects(citation: Mapping[str, Any]) -> list[Subject]:
        subjects: list[Subject] = []
        for heading in citation.get("MeshHeadingList", []):
            descriptor = heading.get("DescriptorName")
            label = str(descriptor or "").strip()
            if not label:
                continue
            descriptor_id = _attributes(descriptor).get("UI")
            qualifiers = list(heading.get("QualifierName", []))
            # A heading is a major topic if the descriptor or one of its qualifiers is.
            flags = [_major(descriptor), *(_major(qualifier) for qualifier in qualifiers)]
            known = [flag for flag in flags if flag is not None]
            major = any(known) if known else None
            subjects.append(Subject(scheme="mesh", id=descriptor_id, label=label, major=major))
            for qualifier in qualifiers:
                qualifier_id = _attributes(qualifier).get("UI")
                subjects.append(
                    Subject(
                        scheme="mesh",
                        id=f"{descriptor_id}{qualifier_id}"
                        if descriptor_id and qualifier_id
                        else None,
                        label=f"{label}/{str(qualifier).strip()}",
                        major=_major(qualifier),
                    )
                )
        for chemical in citation.get("ChemicalList", []):
            substance = chemical.get("NameOfSubstance")
            if str(substance or "").strip():
                subjects.append(
                    Subject(
                        scheme="mesh",
                        id=_attributes(substance).get("UI"),
                        label=str(substance).strip(),
                    )
                )
        for keyword_list in citation.get("KeywordList", []):
            for keyword in keyword_list:
                label = inline_text(keyword)
                if label:
                    subjects.append(Subject(scheme="keyword", label=label, major=_major(keyword)))
        unique: dict[tuple[str, str | None, str], Subject] = {}
        for subject in subjects:
            unique.setdefault((subject.scheme, subject.id, subject.label), subject)
        return list(unique.values())

    @classmethod
    def _extra(
        cls, citation: Any, article: Mapping[str, Any], pubmed_data: Mapping[str, Any]
    ) -> dict[str, JsonValue]:
        extra: dict[str, JsonValue] = {}
        status = _attributes(citation).get("Status")
        if status:
            extra["status"] = str(status)
        for history_date in pubmed_data.get("History", []):
            status_name = _attributes(history_date).get("PubStatus")
            if status_name in {"entrez", "pmc-release"}:
                parsed = cls._date_time(history_date)
                if parsed:
                    key = "entrez_date" if status_name == "entrez" else "pmc_release_date"
                    extra[key] = parsed.date().isoformat()
        copyright_notice = str(article.get("Abstract", {}).get("CopyrightInformation", "")).strip()
        if copyright_notice:
            extra["copyright"] = copyright_notice
        return extra

    @staticmethod
    def _date_time(parts: Any) -> datetime | None:
        if not isinstance(parts, Mapping):
            return None
        try:
            return datetime(
                int(parts["Year"]), int(parts.get("Month", 1)), int(parts.get("Day", 1)), tzinfo=UTC
            )
        except (KeyError, TypeError, ValueError):
            return None

    @classmethod
    def _publication_date(cls, article: Mapping[str, Any]) -> str | None:
        article_dates = article.get("ArticleDate", [])
        if article_dates:
            return cls._date_string(article_dates[0])
        return cls._date_string(article.get("Journal", {}).get("JournalIssue", {}).get("PubDate"))

    @staticmethod
    def _date_string(date_parts: Mapping[str, Any] | None) -> str | None:
        """`{Year, Month, Day}` or `{MedlineDate}` → `2026-10-31`, `2026-10` or `2026`."""
        if not date_parts:
            return None
        year = str(date_parts.get("Year", "")).strip()
        month = str(date_parts.get("Month", "")).strip()
        day = str(date_parts.get("Day", "")).strip()
        if not year:
            medline_date = str(date_parts.get("MedlineDate", ""))
            match = re.search(r"\b(19|20)\d{2}\b", medline_date)
            return match.group(0) if match else None

        numeric_month = PubMedScraper._month_number(month)
        if numeric_month and day.isdigit():
            return f"{year}-{numeric_month:02d}-{int(day):02d}"
        if numeric_month:
            return f"{year}-{numeric_month:02d}"
        return year

    @staticmethod
    def _month_number(value: str) -> int | None:
        if value.isdigit() and 1 <= int(value) <= 12:
            return int(value)
        return _MONTHS.get(value[:3].lower())
