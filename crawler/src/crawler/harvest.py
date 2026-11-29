"""Harvest arXiv's OAI-PMH feed and keep the papers of the topics (#88).

The search API returns a few results per query and refuses many requests with HTTP 429 when
arXiv is busy. OAI-PMH, arXiv's preferred way to copy its metadata and keep it up to date, lists
every record added or changed since a day, about 1,300 per request with the licence. A harvest
reads that list month by month and keeps the records whose title or abstract has a term of a
topic. Their metadata comes from the search API by ID, 100 per request, so a harvested document
is the same as a searched one.
"""

import logging
import re
import time
import xml.etree.ElementTree as ET
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from functools import partial
from http.client import HTTPException
from urllib.error import HTTPError as UrlHttpError

from arxiv import HTTPError as ArxivHttpError

from crawler.frontier import normalize_text
from crawler.language import with_metadata_language
from crawler.models import (
    CollectionResult,
    CollectionStats,
    HarvestStats,
    QueryProvenance,
    RequestFailure,
    RequestKind,
    ScrapeRequest,
    SourceDocument,
    SourceName,
)
from crawler.runner import describe_error, is_retryable_error, summarize_ids
from crawler.seeds import Topic
from crawler.sources.arxiv import (
    LOOKUP_BATCH_SIZE,
    RATE_LIMIT_PAUSE_SECONDS,
    ArxivScraper,
    arxiv_licence,
)

__all__ = [
    "FIRST_DATESTAMP",
    "Harvester",
    "OaiError",
    "Page",
    "Record",
    "TopicMatcher",
    "UnexpectedAnswer",
    "months",
    "parse_page",
]

logger = logging.getLogger(__name__)

FIRST_DATESTAMP = date(2005, 9, 16)
"""`earliestDatestamp` of arXiv's OAI-PMH interface: a harvest from here reads every record."""
METADATA_PREFIX = "arXivRaw"
"""Of arXiv's formats the most compact for papers with thousands of authors; it has the licence."""
MAX_ATTEMPTS = 4
"""Tries of one request before the window fails."""
RETRY_BASE_DELAY = 30.0
"""The wait before the first retry after a network or server error; it doubles each time."""
MAX_RETRY_AFTER = 600.0
"""The longest `Retry-After` that is waited for; OAI-PMH sends it with HTTP 503 when busy."""
BAD_TOKEN_RESTARTS = 2
"""How often a window starts again when arXiv no longer accepts its resumption token. Tokens
expire at midnight UTC, so a window read across it needs one restart."""
MISSING_TOLERATED = 2
"""Papers of the feed that the search API may still leave out of a window after it was asked
again, plus one in 200 of the window's papers; such papers are withdrawn or not in the API yet.
More look like a glitch of the API, so the window fails and is read again."""

CLINICAL_WORDS = frozenset((
    "patient", "patients", "clinical", "clinically", "clinician", "clinicians", "clinic",
    "clinics", "disease", "diseases", "disorder", "disorders", "diagnosis", "diagnoses",
    "diagnostic", "diagnosed", "treatment", "treatments", "treated", "therapy", "therapies",
    "therapeutic", "medical", "medicine", "hospital", "hospitals", "hospitalization",
    "hospitalized", "symptom", "symptoms", "symptomatic", "cohort", "cohorts", "infection",
    "infections", "infected", "mortality", "morbidity", "prognosis", "prognostic",
    "epidemiology", "epidemiological", "virus", "viral",
    "pathology", "pathological", "tumor", "tumors", "tumour", "tumours", "cancer", "cancers",
    "surgery", "surgical", "physician", "physicians", "psychiatric", "psychiatry", "mental",
    "neurological", "icu", "vaccine", "vaccines", "vaccination", "healthcare", "health",
    "prevention", "preventive", "prophylaxis", "biomarker", "biomarkers", "drug", "drugs",
    "medication", "medications", "mri",
))  # fmt: skip
"""A term of one word, or one only in the abstract, counts only next to one of these words.
Words that technical papers use otherwise are left out: transmission and trial (of a signal),
incidence (of light), intervention (in causal inference), pandemic (mentioned in passing)."""

_OAI = "{http://www.openarchives.org/OAI/2.0/}"
_RAW = "{http://arxiv.org/OAI/arXivRaw/}"
_FORBIDDEN_CHARACTERS = re.compile(rb"[\x00-\x08\x0b\x0c\x0e-\x1f]")
_CHARACTER_REFERENCE = re.compile(rb"&#(?:x0*([0-9a-fA-F]{1,2})|0*([0-9]{1,2}));")


@dataclass(frozen=True)
class Record:
    """What a harvest needs of one record of the feed."""

    arxiv_id: str
    title: str
    abstract: str
    licence: str


@dataclass(frozen=True)
class Page:
    """One answer of `ListRecords`."""

    records: list[Record]
    deleted: int
    token: str | None
    """The resumption token for the next page; None on the last page."""
    responded: date
    """The day of the answer in UTC: records of this day may still come."""


class OaiError(Exception):
    """An OAI-PMH error answer other than an empty list, e.g. `badResumptionToken`."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"OAI-PMH error {code}: {message}")
        self.code = code


class UnexpectedAnswer(Exception):
    """An answer that is no list of records, such as a maintenance page; a retry may get one."""


def parse_page(body: bytes) -> Page:
    """A `ListRecords` answer in the `arXivRaw` format; `noRecordsMatch` is an empty page."""
    root = _xml(body)
    if root.tag != f"{_OAI}OAI-PMH":
        raise UnexpectedAnswer(f"not an OAI-PMH answer but <{root.tag}>")
    responded = _day(root.findtext(f"{_OAI}responseDate"))
    error = root.find(f"{_OAI}error")
    if error is not None:
        code = error.get("code", "")
        if code == "noRecordsMatch":
            return Page(records=[], deleted=0, token=None, responded=responded)
        raise OaiError(code, " ".join((error.text or "").split()))
    listing = root.find(f"{_OAI}ListRecords")
    if listing is None:
        raise UnexpectedAnswer("an OAI-PMH answer without ListRecords")
    records: list[Record] = []
    deleted = 0
    for record in listing.iter(f"{_OAI}record"):
        header = record.find(f"{_OAI}header")
        if header is not None and header.get("status") == "deleted":
            deleted += 1
            continue
        raw = record.find(f"{_OAI}metadata/{_RAW}arXivRaw")
        arxiv_id = (raw.findtext(f"{_RAW}id") or "").strip() if raw is not None else ""
        if raw is None or not arxiv_id:
            continue
        licence = (raw.findtext(f"{_RAW}license") or "").strip()
        records.append(
            Record(
                arxiv_id=arxiv_id,
                title=" ".join((raw.findtext(f"{_RAW}title") or "").split()),
                abstract=(raw.findtext(f"{_RAW}abstract") or "").strip(),
                licence=arxiv_licence(licence or None),
            )
        )
    token = (listing.findtext(f"{_OAI}resumptionToken") or "").strip()
    return Page(records=records, deleted=deleted, token=token or None, responded=responded)


def _xml(body: bytes) -> ET.Element:
    """The parsed answer. A character that XML does not allow, such as a form feed in an
    abstract, would break the whole page every time, so such characters are dropped first."""
    try:
        return ET.fromstring(body)
    except ET.ParseError:
        cleaned = _CHARACTER_REFERENCE.sub(_allowed_reference, _FORBIDDEN_CHARACTERS.sub(b"", body))
        if cleaned == body:
            raise
        return ET.fromstring(cleaned)


def _allowed_reference(match: re.Match[bytes]) -> bytes:
    """A character reference such as `&#x0C;` if XML allows its character, else nothing."""
    hexadecimal, decimal = match.groups()
    code = int(hexadecimal, 16) if hexadecimal else int(decimal)
    return match.group(0) if code >= 32 or code in {9, 10, 13} else b""


def _day(response_date: str | None) -> date:
    """The UTC day of an OAI-PMH `responseDate`, such as `2026-11-28T20:53:53Z`."""
    try:
        moment = datetime.fromisoformat((response_date or "").strip().replace("Z", "+00:00"))
    except ValueError:
        return datetime.now(UTC).date()
    return (moment if moment.tzinfo else moment.replace(tzinfo=UTC)).astimezone(UTC).date()


def months(start: date, today: date, end: date | None = None) -> list[tuple[date, date | None]]:
    """The windows of a harvest from `start` to `end`: the rest of the first month and each month
    after it. Without `end` the windows go up to the current month, which stays open because
    records of today may still come."""
    if end is not None and end < start:
        return []
    windows: list[tuple[date, date | None]] = []
    first = start
    last_month = (end or today).replace(day=1)
    while first < last_month:
        next_month = (first.replace(day=1) + timedelta(days=32)).replace(day=1)
        windows.append((first, next_month - timedelta(days=1)))
        first = next_month
    windows.append((first, end))
    return windows


def _is_abbreviation(term: str) -> bool:
    """`HIV`, `T2DM` or `NSCLC`: at most six capitals and digits."""
    compact = term.replace("-", "")
    return (
        len(compact) <= 6
        and compact.isalnum()
        and compact == compact.upper()
        and any(character.isalpha() for character in compact)
    )


@dataclass(frozen=True)
class _Term:
    topic: str
    text: str
    """As written in the topic file."""
    normalized: str
    order: int
    one_word: bool
    capitals: re.Pattern[str] | None
    """For an abbreviation: the term in capitals, as a whole word with an optional plural `s`."""


class TopicMatcher:
    """Finds the topics of a paper by their terms and harvest terms in its title or abstract; a
    topic's terms come first, so a paper that names the disease is found by its name.

    Like the topic filter of cited papers it ignores case and punctuation, needs whole words and
    accepts a plural `s` or `es` on the last word. A harvest reads all of arXiv, though, where
    many single words mean something else and many papers name a disease in passing, so the
    matcher is stricter:

    - A term of one word counts only if the text also has a clinical word such as `patients` or
      `diagnosis`: `depression` in a paper on black holes does not count.
    - A term only in the abstract, not in the title, needs a clinical word too: a paper on
      remote teaching "during the COVID-19 pandemic" does not count.
    - An abbreviation counts only in capitals: `NASH`, not the `Nash` of game theory.
    """

    def __init__(self, topics: Sequence[Topic]) -> None:
        self._by_first_word: dict[str, list[_Term]] = {}
        order = 0
        for topic in topics:
            for text in [*topic.terms, *topic.harvest_terms]:
                normalized = normalize_text(text)
                if not normalized:
                    continue
                words = normalized.split()
                written = text.strip()
                capitals = (
                    re.compile(rf"(?<![A-Za-z0-9]){re.escape(written)}s?(?![A-Za-z0-9])")
                    if _is_abbreviation(written)
                    else None
                )
                term = _Term(topic.id, text, normalized, order, len(words) == 1, capitals)
                order += 1
                keys = [words[0], f"{words[0]}s", f"{words[0]}es"] if len(words) == 1 else words[:1]
                for key in keys:
                    self._by_first_word.setdefault(key, []).append(term)

    def match(self, title: str, abstract: str) -> dict[str, str]:
        """The topics whose terms the paper has, each with its first term that matched."""
        text = f"{title} {abstract}"
        normalized = normalize_text(text)
        words = set(normalized.split())
        candidates = [
            term
            for word in words & self._by_first_word.keys()
            for term in self._by_first_word[word]
        ]
        if not candidates:
            return {}
        padded = f" {normalized} "
        in_title = f" {normalize_text(title)} "
        clinical = not words.isdisjoint(CLINICAL_WORDS)
        found: dict[str, _Term] = {}
        for term in candidates:
            forms = (f" {term.normalized} ", f" {term.normalized}s ", f" {term.normalized}es ")
            if not any(form in padded for form in forms):
                continue
            if not clinical and (term.one_word or not any(form in in_title for form in forms)):
                continue
            if term.capitals is not None and not term.capitals.search(text):
                continue
            known = found.get(term.topic)
            if known is None or term.order < known.order:
                found[term.topic] = term
        return {
            term.topic: term.text for term in sorted(found.values(), key=lambda term: term.order)
        }


class _Failed(Exception):
    """A request that failed for good, with the number of retries it had."""

    def __init__(self, error: Exception, retries: int) -> None:
        super().__init__(str(error))
        self.error = error
        self.retries = retries


@dataclass
class _Window:
    """The state of one window while it is read."""

    start: date
    until: date | None
    budget: int | None
    harvest: HarvestStats = field(init=False)
    stats: CollectionStats = field(default_factory=lambda: CollectionStats(seed_requests=1))
    matched: dict[str, tuple[dict[str, str], str]] = field(default_factory=dict)
    """arXiv ID to the topics with their matching term, and the licence."""
    documents: list[SourceDocument] = field(default_factory=list)
    failures: list[RequestFailure] = field(default_factory=list)
    requests: int = 0
    """Requests taken from the budget; retries are not counted."""
    stopped: bool = False
    """The `--max-requests` budget ran out."""
    interrupted: bool = False
    run_error: str | None = None
    """Set when arXiv is busy or out of reach: then the window, and the harvest, stop."""

    def __post_init__(self) -> None:
        self.harvest = HarvestStats(start=self.start)

    @property
    def label(self) -> str:
        return f"{self.start.isoformat()} to {self.until.isoformat() if self.until else 'today'}"

    def take_request(self) -> bool:
        """Count a request against the budget; False when none is left or arXiv is away."""
        if self.run_error is not None:
            return False
        if self.budget is not None:
            if self.budget <= 0:
                self.stopped = True
                return False
            self.budget -= 1
        self.requests += 1
        return True

    def fail(self, kind: RequestKind, detail: str, failed: _Failed) -> None:
        error = describe_error(failed.error)
        self.failures.append(
            RequestFailure(
                kind=kind,
                source=SourceName.ARXIV,
                detail=detail,
                depth=0,
                error=error,
                retries=failed.retries,
                retryable=_retryable(failed.error),
            )
        )
        if self.run_error is None and _unavailable(failed.error):
            self.run_error = f"arXiv is busy or out of reach: {error}"

    def result(self) -> CollectionResult:
        self.harvest.matched = len(self.matched)
        self.harvest.requests = self.requests
        stats = self.stats.model_copy(
            update={
                "documents": len(self.documents),
                "failed_requests": len(self.failures),
                "lookups_queued": len(self.matched),
                "unprocessed_requests": int(self.stopped or self.interrupted),
                "harvest": self.harvest,
            }
        )
        return CollectionResult(
            documents=self.documents,
            failures=self.failures,
            stats=stats,
            run_error=self.run_error,
            interrupted=self.interrupted,
        )


def _retryable(error: Exception) -> bool:
    """Network failures, timeouts, HTTP 429 and 5xx, answers cut off mid-XML and answers that
    are no list of records."""
    return is_retryable_error(error) or isinstance(error, ET.ParseError | UnexpectedAnswer)


def _unavailable(error: Exception) -> bool:
    """arXiv refused the request because it is busy (HTTP 429 or 503), or could not be reached.
    A harvest that went on would only wait for arXiv window after window."""
    status = _status(error)
    if status is not None:
        return status in {429, 503}
    return isinstance(error, OSError | HTTPException)


def _status(error: Exception) -> int | None:
    if isinstance(error, UrlHttpError):
        return error.code
    if isinstance(error, ArxivHttpError):
        return int(error.status)
    return None


class Harvester:
    """Reads windows of arXiv's OAI-PMH feed and turns the papers of the topics into documents.

    One scraper makes all requests, so the feed and the lookups share arXiv's three seconds.
    arXiv answers a URL it has seen before from its cache, for days and an empty page too, so a
    request that must be answered fresh never repeats an earlier URL.
    """

    def __init__(
        self,
        topics: Sequence[Topic],
        *,
        scraper: ArxivScraper | None = None,
        sleep: Callable[[float], None] = time.sleep,
        today: Callable[[], date] = lambda: datetime.now(UTC).date(),
    ) -> None:
        self._matcher = TopicMatcher(topics)
        self._scraper = scraper or ArxivScraper(licences=False)
        self._sleep = sleep
        self._today = today

    def window(
        self, start: date, until: date | None, *, budget: int | None = None
    ) -> CollectionResult:
        """Read the records changed from `start` to `until` (None: up to now), then look up the
        papers of the topics among them: one run of `--store`.

        A request that keeps failing fails the window, and `--since auto` reads it again. If the
        feed failed, its papers are not looked up: the next read of the window finds them. If
        arXiv is busy or out of reach, the result has a `run_error`. Ctrl+C stops at once; the
        result holds what the window has and is marked interrupted.
        """
        window = _Window(start, until, budget)
        try:
            self._read_feed(window)
            if window.harvest.until is not None:
                self._look_up(window)
        except KeyboardInterrupt:
            window.interrupted = True
        return window.result()

    def _read_feed(self, window: _Window) -> None:
        today = self._today()
        first: dict[str, str] = {
            "verb": "ListRecords",
            "metadataPrefix": METADATA_PREFIX,
            "from": window.start.isoformat(),
            # Today for the open window too: with a URL of its own each day, the answer is fresh.
            "until": (window.until or today).isoformat(),
        }
        parameters = first
        restarts = 0
        while window.take_request():
            try:
                page = self._call(partial(self._page, parameters), f"harvest arxiv {window.label}")
            except _Failed as failed:
                if (
                    isinstance(failed.error, OaiError)
                    and failed.error.code == "badResumptionToken"
                    and restarts < BAD_TOKEN_RESTARTS
                ):
                    restarts += 1
                    logger.warning(
                        "arXiv refused the resumption token: reading %s again", window.label
                    )
                    window.stats.finished_requests += 1
                    window.harvest = HarvestStats(start=window.start)
                    parameters = first
                    continue
                window.fail("harvest", window.label, failed)
                return
            window.stats.finished_requests += 1
            window.harvest.records += len(page.records) + page.deleted
            window.harvest.deleted += page.deleted
            for record in page.records:
                topics = self._matcher.match(record.title, record.abstract)
                if topics:
                    window.matched[record.arxiv_id] = (topics, record.licence)
            if page.token is None:
                # Records of today may still come, so the open window is complete up to yesterday.
                last_day = window.until or min(page.responded, today) - timedelta(days=1)
                window.harvest.until = last_day
                return
            parameters = {"verb": "ListRecords", "resumptionToken": page.token}

    def _page(self, parameters: dict[str, str]) -> Page:
        return parse_page(self._scraper.oai_request(parameters))

    def _look_up(self, window: _Window) -> None:
        """Look up the matched papers; those the search API leaves out are asked for again.

        The API answers an empty page with HTTP 200 now and then, and the same request again
        from its cache, so the second try asks in reverse order. A few papers still missing are
        accepted (`MISSING_TOLERATED`); more mean that the API failed, and the next run reads
        the window again.
        """
        missing = self._look_up_batches(window, list(window.matched))
        if missing and not window.stopped and window.run_error is None:
            missing = self._look_up_batches(window, missing[::-1])
        window.stats.lookups_missing += len(missing)
        if window.stopped or window.run_error is not None or not missing:
            return  # the window fails anyway, or nothing is missing
        detail = f"{len(missing)} of {len(window.matched)} papers: {summarize_ids(missing)}"
        tolerated = max(MISSING_TOLERATED, len(window.matched) // 200)
        # None returned at all is a glitch, however small the window: one ID asked again has
        # the same URL and gets the cached answer.
        if len(missing) <= tolerated and len(missing) < len(window.matched):
            logger.warning("arXiv's search API did not return %s", detail)
            return
        window.failures.append(
            RequestFailure(
                kind="lookup",
                source=SourceName.ARXIV,
                detail=detail,
                depth=0,
                error="arXiv's search API did not return papers that its feed lists",
                retries=1,
                retryable=True,
            )
        )

    def _look_up_batches(self, window: _Window, ids: list[str]) -> list[str]:
        """Look up the papers 100 at a time; returns those that arXiv did not return. The papers
        of a failed request are not missing: the request is in the failures."""
        missing: list[str] = []
        for offset in range(0, len(ids), LOOKUP_BATCH_SIZE):
            batch = ids[offset : offset + LOOKUP_BATCH_SIZE]
            if not window.take_request():
                break
            request = ScrapeRequest(source=SourceName.ARXIV, ids=batch)
            try:
                documents = self._call(
                    partial(self._scraper.scrape, request), f"lookup arxiv {summarize_ids(batch)}"
                )
            except _Failed as failed:
                window.fail("lookup", summarize_ids(batch), failed)
                continue
            window.stats.finished_requests += 1
            returned = {document.source_id for document in documents}
            for document in documents:
                entry = window.matched.get(document.source_id)
                if entry is None:
                    continue
                topics, licence = entry
                found_by = [
                    QueryProvenance(topic=topic, query=term) for topic, term in topics.items()
                ]
                window.documents.append(
                    with_metadata_language(
                        document.model_copy(update={"licence": licence, "found_by": found_by})
                    )
                )
            missing += [arxiv_id for arxiv_id in batch if arxiv_id not in returned]
        return missing

    def _call[T](self, call: Callable[[], T], what: str) -> T:
        """`call`, tried again after errors that a retry can fix; `_Failed` once it gives up."""
        for attempt in range(1, MAX_ATTEMPTS + 1):
            try:
                return call()
            except Exception as error:
                if attempt == MAX_ATTEMPTS or not _retryable(error):
                    raise _Failed(error, attempt - 1) from error
                delay = self._delay(error, attempt)
                logger.warning(
                    "retry %d of %d in %.0f s: %s: %s",
                    attempt,
                    MAX_ATTEMPTS - 1,
                    delay,
                    what,
                    describe_error(error),
                )
                self._sleep(delay)
        raise AssertionError("unreachable")

    def _delay(self, error: Exception, attempt: int) -> float:
        """`Retry-After` if the answer has one; after HTTP 429 or 503 without it the long pause
        that arXiv's rate limit needs; else exponential back-off."""
        status = _status(error)
        if isinstance(error, UrlHttpError) and status in {429, 503} and error.headers:
            retry_after = str(error.headers.get("Retry-After", "")).strip()
            if retry_after.isdigit():
                return min(float(retry_after), MAX_RETRY_AFTER)
        if status in {429, 503}:
            return RATE_LIMIT_PAUSE_SECONDS
        return RETRY_BASE_DELAY * 2.0 ** (attempt - 1)
