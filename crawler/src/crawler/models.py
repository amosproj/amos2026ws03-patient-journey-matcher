from datetime import UTC, date, datetime
from enum import StrEnum
from typing import Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    ValidationError,
    field_validator,
    model_validator,
)

from crawler.queries import query_words, raw_query_error

MAX_RESULTS = 10_000
"""Upper bound of `max_results`, the results of one seed request."""
PublishedPrecision = Literal["day", "month", "year"]
RequestKind = Literal["search", "channel", "lookup", "references", "harvest"]
ContentType = Literal[
    "journal_article",
    "preprint",
    "conference_paper",
    "poster",
    "presentation",
    "report",
    "book",
    "video",
    "podcast_episode",
]


class SourceName(StrEnum):
    PUBMED = "pubmed"
    ARXIV = "arxiv"
    YOUTUBE = "youtube"
    ZENODO = "zenodo"
    PODCAST = "podcast"


class Author(BaseModel):
    name: str
    orcid: str | None = None
    affiliation: str | None = None


class Subject(BaseModel):
    """A subject heading or keyword, e.g. MeSH `{scheme: mesh, id: D011471, major: true}`."""

    scheme: str
    label: str
    id: str | None = None
    major: bool | None = None


class FullTextLocator(BaseModel):
    """Where the indexer can fetch the full text; locators are listed in fetch order."""

    kind: str
    url: str
    media_type: str | None = None
    size: int | None = None
    checksum: str | None = None
    language: str | None = None


class PodcastFeed(BaseModel):
    """One hand-curated podcast feed; `key` is part of every episode ID, so never reuse it."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    key: str = Field(pattern=r"^[a-z0-9]+(_[a-z0-9]+)*$")
    name: str = Field(min_length=1)
    url: str = Field(pattern=r"^https?://")
    publisher: str = Field(min_length=1)
    audience: Literal["clinicians", "patients"]
    language: str | None = None
    trusted_because: str | None = None


class QueryProvenance(BaseModel):
    """The record was returned by a seed search or channel listing, or an arXiv harvest found
    this term of the topic in its title or abstract."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    topic: str | None = None
    query: str


class CitationProvenance(BaseModel):
    """The record was cited by another record collected in the same run."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    cited_by: str


FoundBy = QueryProvenance | CitationProvenance


class ScrapeRequest(BaseModel):
    """One unit of source work: a search, a channel or feed listing, or a lookup by IDs."""

    source: SourceName
    query: str | None = None
    channel: str | None = None
    feed: PodcastFeed | None = None
    ids: list[str] = Field(default_factory=list)
    topics: list[str] = Field(default_factory=list)
    max_results: int = Field(default=10, ge=1, le=MAX_RESULTS)
    since: date | None = None
    query_mode: str = Field(default="and", pattern="^(and|or|raw)$")

    @field_validator("query", "channel")
    @classmethod
    def strip_whitespace(cls, value: str | None) -> str | None:
        """A query or channel of whitespace only counts as missing."""
        if value is None:
            return None
        return value.strip() or None

    @model_validator(mode="after")
    def validate_source_input(self) -> "ScrapeRequest":
        if self.source is SourceName.YOUTUBE:
            if not self.channel:
                raise ValueError("channel is required for YouTube")
            if self.query or self.ids or self.feed:
                raise ValueError("YouTube requests take a channel only")
            return self
        if self.source is SourceName.PODCAST:
            if not self.feed:
                raise ValueError("feed is required for podcasts")
            if self.query or self.ids or self.channel:
                raise ValueError("podcast requests take a feed only")
            return self
        if self.channel:
            raise ValueError("channel is only valid for YouTube")
        if self.feed:
            raise ValueError("feed is only valid for podcasts")
        if self.source is SourceName.ZENODO and self.ids:
            raise ValueError("Zenodo requests take a query only")
        if not self.query and not self.ids:
            raise ValueError("query or ids is required for PubMed, arXiv and Zenodo")
        if self.query and self.ids:
            raise ValueError("a request takes either a query or ids, not both")
        if self.query and self.query_mode == "raw":
            problem = raw_query_error(self.query)
            if problem:
                raise ValueError(f"broken raw query: {problem}")
        elif self.query and not query_words(self.query):
            raise ValueError("query has no words to search for")
        return self

    @property
    def is_lookup(self) -> bool:
        return bool(self.ids)

    @property
    def seed_label(self) -> str:
        """The query, channel or feed key this request was seeded with."""
        return self.query or self.channel or (self.feed.key if self.feed else "")


class SourceDocument(BaseModel):
    """Metadata shared with the matcher through the future documents table."""

    id: str
    source: SourceName
    content_type: ContentType
    source_id: str
    version: str | None = None
    title: str
    url: str
    authors: list[Author] = Field(default_factory=list)
    abstract: str | None = None
    description: str | None = None
    language: str | None = None
    """BCP 47 tag, e.g. `en` or `en-GB`."""
    published_at: str | None = None
    published_on: date | None = None
    published_precision: PublishedPrecision | None = None
    source_updated_at: datetime | None = None
    doi: str | None = None
    journal: str | None = None
    """Journal, show or other venue."""
    publication_types: list[str] = Field(default_factory=list)
    subjects: list[Subject] = Field(default_factory=list)
    channel_id: str | None = None
    duration_seconds: int | None = None
    licence: str | None = None
    """SPDX ID (`CC-BY-4.0`), PMC's CC code without version (`CC-BY-NC`) or own code
    (`arxiv-nonexclusive-1.0`, `pmc-tdm`, `youtube-standard`, `all-rights-reserved`);
    empty means unknown."""
    full_text: list[FullTextLocator] = Field(default_factory=list)
    external_ids: dict[str, str] = Field(default_factory=dict)
    extra: dict[str, JsonValue] = Field(default_factory=dict)
    found_by: list[FoundBy] = Field(default_factory=list)
    retrieved_at: datetime = Field(default_factory=lambda: datetime.now(UTC))
    refresh_after: datetime | None = None

    @model_validator(mode="after")
    def normalize_publication_date(self) -> "SourceDocument":
        if self.published_at is None:
            self.published_on = None
            self.published_precision = None
            return self

        self.published_on, self.published_precision = self._parse_publication_date(
            self.published_at
        )
        return self

    @staticmethod
    def _parse_publication_date(value: str) -> tuple[date, PublishedPrecision]:
        try:
            if len(value) == 4:
                return date.fromisoformat(f"{value}-01-01"), "year"
            if len(value) == 7:
                return date.fromisoformat(f"{value}-01"), "month"
            if len(value) == 10:
                return date.fromisoformat(value), "day"
            return datetime.fromisoformat(value.replace("Z", "+00:00")).date(), "day"
        except ValueError as error:
            raise ValueError(
                "published_at must be ISO 8601 year, month, date, or datetime"
            ) from error


class RequestFailure(BaseModel):
    """A queued request that failed permanently or ran out of retries."""

    kind: RequestKind
    source: SourceName
    detail: str
    depth: int
    error: str
    retries: int
    retryable: bool


class HarvestStats(BaseModel):
    """What one window of an arXiv harvest read from the OAI-PMH feed."""

    start: date
    """The first datestamp (day of the last change) of the window."""
    until: date | None = None
    """The last day the window read completely; None if it did not get through. From these days
    `--since auto` works out what is left to read (`store.harvest_ranges`)."""
    records: int = 0
    deleted: int = 0
    matched: int = 0
    """Records with a term of a topic in their title or abstract."""
    requests: int = 0
    """Requests of the feed and the lookups, without retries: what `--max-requests` counts."""


class RefreshStats(BaseModel):
    """What one part of a `pubmed-refresh` run fetched again and what the records gained."""

    records: int = 0
    """Stored records that may have gained MeSH terms or a PMC full text."""
    not_indexed: int = 0
    """Of them, those that MEDLINE had not indexed yet, so without MeSH terms."""
    without_pmcid: int = 0
    pmc_released: int = 0
    """Of them, those with a PMCID but no PMC link that PMC released lately."""
    mesh_added: int = 0
    pmc_added: int = 0


class CollectionStats(BaseModel):
    """Counters for one collection run."""

    seed_requests: int = 0
    finished_requests: int = 0
    failed_requests: int = 0
    unprocessed_requests: int = 0
    documents: int = 0
    references_found: int = 0
    lookups_queued: int = 0
    lookups_missing: int = 0
    skipped_duplicate: int = 0
    skipped_known: int = 0
    skipped_invalid: int = 0
    skipped_rarely_cited: int = 0
    """References to papers that fewer collected papers cite than `min_citations` asks for."""
    skipped_off_topic: int = 0
    max_results_reached: int = 0
    """Seed requests with `since` that returned `max_results` documents. Sources list the newest
    first then, so older documents of the period may be missing."""
    harvest: HarvestStats | None = None
    """Only in the runs of an arXiv harvest, one per window."""
    refresh: RefreshStats | None = None
    """Only in the runs of `pubmed-refresh`."""


class CollectionResult(BaseModel):
    """Documents of one run plus everything that went wrong on the way."""

    documents: list[SourceDocument]
    failures: list[RequestFailure] = Field(default_factory=list)
    stats: CollectionStats = Field(default_factory=CollectionStats)
    citations: dict[str, list[str]] = Field(default_factory=dict)
    """Cited document ID to citing document IDs, for collected and already known documents."""
    max_results_reached: list[str] = Field(default_factory=list)
    """Query, channel or feed key of each seed request counted in `stats.max_results_reached`."""
    run_error: str | None = None
    interrupted: bool = False
    """The run was stopped (Ctrl+C) while requests were left in the queue."""

    @property
    def ok(self) -> bool:
        """Every queued request finished: none failed, none was left over (`max_requests`, or
        the run was stopped)."""
        return not self.failures and self.run_error is None and not self.stats.unprocessed_requests


def validation_message(error: ValidationError) -> str:
    """Pydantic's messages without the input dump and the documentation links."""
    messages = []
    for item in error.errors():
        message = str(item["msg"]).removeprefix("Value error, ")
        location = ".".join(str(part) for part in item["loc"])
        messages.append(f"{location}: {message}" if location else message)
    return "; ".join(messages)


def source_document_id(source: SourceName, source_id: str) -> str:
    """Return the stable cross-run identifier retained from the legacy base scraper."""
    return f"{source.value}:{source_id}"
