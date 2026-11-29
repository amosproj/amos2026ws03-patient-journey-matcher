from datetime import date
from email.message import Message
from typing import Any
from urllib.error import HTTPError

import arxiv
import pytest

from crawler.harvest import Harvester, OaiError, TopicMatcher, months, parse_page
from crawler.models import (
    QueryProvenance,
    ScrapeRequest,
    SourceDocument,
    SourceName,
    source_document_id,
)
from crawler.seeds import Topic
from crawler.sources.arxiv import DEFAULT_LICENCE

CC_BY = "http://creativecommons.org/licenses/by/4.0/"


def raw_record(arxiv_id: str, title: str, abstract: str = "", licence: str | None = CC_BY) -> str:
    """A record of a `ListRecords` answer in the `arXivRaw` format, as arXiv sends it."""
    licence_element = f"<license>{licence}</license>" if licence else ""
    return (
        f"<record><header><identifier>oai:arXiv.org:{arxiv_id}</identifier>"
        "<datestamp>2026-11-20</datestamp><setSpec>q-bio:q-bio:QM</setSpec></header>"
        f'<metadata><arXivRaw xmlns="http://arxiv.org/OAI/arXivRaw/"><id>{arxiv_id}</id>'
        '<submitter>Ada Lovelace</submitter><version version="v1">'
        "<date>Wed, 16 Apr 2025 19:01:19 GMT</date><size>12kb</size></version>"
        f"<title>{title}</title><authors>Ada Lovelace, Charles Babbage</authors>"
        f"<categories>q-bio.QM cs.LG</categories>{licence_element}"
        f"<abstract>{abstract}</abstract></arXivRaw></metadata></record>"
    )


def deleted_record(arxiv_id: str) -> str:
    return (
        f'<record><header status="deleted"><identifier>oai:arXiv.org:{arxiv_id}</identifier>'
        "<datestamp>2026-11-20</datestamp></header></record>"
    )


def list_records(
    *records: str, token: str | None = None, responded: str = "2026-11-28T20:53:53Z"
) -> bytes:
    token_element = (
        f"<resumptionToken expirationDate='2026-11-29T00:00:00Z'>{token}</resumptionToken>"
        if token
        else ""
    )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">'
        f"<responseDate>{responded}</responseDate>"
        '<request verb="ListRecords">https://oaipmh.arxiv.org/oai</request>'
        f"<ListRecords>{''.join(records)}{token_element}</ListRecords></OAI-PMH>"
    ).encode()


def oai_error(code: str) -> bytes:
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">'
        "<responseDate>2026-11-28T20:53:53Z</responseDate>"
        f"<error code='{code}'>The value of the argument is not valid.</error></OAI-PMH>"
    ).encode()


def http_error(code: int, retry_after: str | None = None) -> HTTPError:
    headers = Message()
    if retry_after is not None:
        headers["Retry-After"] = retry_after
    return HTTPError("https://oaipmh.arxiv.org/oai", code, "error", headers, None)


def topic(topic_id: str, *terms: str) -> Topic:
    return Topic(id=topic_id, label=topic_id, terms=list(terms), queries=[terms[0]])


BREAST = topic("breast_cancer", "breast cancer", "TNBC", "Breast Neoplasms")
LIVER = topic("fatty_liver_disease", "fatty liver disease", "NASH")
MOOD = topic("depression", "depression", "major depressive disorder")
INFECTION = topic("urinary_tract_infection", "urinary tract infection", "UTI")


def test_parse_page_reads_ids_titles_abstracts_and_licences() -> None:
    page = parse_page(
        list_records(
            raw_record("2611.00001", "Breast  cancer\n  screening", " An abstract. ", CC_BY),
            raw_record("hep-th/9901001", "Strings", "Old paper", licence=None),
            deleted_record("2611.00003"),
            token="verb%3DListRecords%26skip%3D1300",
        )
    )

    assert [(record.arxiv_id, record.title, record.abstract) for record in page.records] == [
        ("2611.00001", "Breast cancer screening", "An abstract."),
        ("hep-th/9901001", "Strings", "Old paper"),
    ]
    assert [record.licence for record in page.records] == ["CC-BY-4.0", DEFAULT_LICENCE]
    assert page.deleted == 1
    assert page.token == "verb%3DListRecords%26skip%3D1300"
    assert page.responded == date(2026, 11, 28)


def test_the_last_page_has_no_token() -> None:
    assert parse_page(list_records(raw_record("2611.00001", "A title"))).token is None


def test_no_records_match_is_an_empty_page() -> None:
    page = parse_page(oai_error("noRecordsMatch"))

    assert page.records == []
    assert page.token is None


def test_other_oai_errors_raise_with_their_code() -> None:
    with pytest.raises(OaiError) as error:
        parse_page(oai_error("badResumptionToken"))

    assert error.value.code == "badResumptionToken"


@pytest.mark.parametrize(
    ("start", "today", "windows"),
    [
        (
            date(2026, 9, 16),
            date(2026, 11, 28),
            [
                (date(2026, 9, 16), date(2026, 9, 30)),
                (date(2026, 10, 1), date(2026, 10, 31)),
                (date(2026, 11, 1), None),
            ],
        ),
        (date(2026, 11, 26), date(2026, 11, 28), [(date(2026, 11, 26), None)]),
        (
            date(2025, 12, 5),
            date(2026, 1, 3),
            [(date(2025, 12, 5), date(2025, 12, 31)), (date(2026, 1, 1), None)],
        ),
    ],
)
def test_months_read_the_rest_of_the_first_month_each_month_and_the_current_one_open(
    start: date, today: date, windows: list[tuple[date, date | None]]
) -> None:
    assert months(start, today) == windows


def test_months_up_to_an_end_are_all_closed() -> None:
    today = date(2026, 11, 28)

    assert months(date(2015, 2, 10), today, date(2015, 4, 5)) == [
        (date(2015, 2, 10), date(2015, 2, 28)),
        (date(2015, 3, 1), date(2015, 3, 31)),
        (date(2015, 4, 1), date(2015, 4, 5)),
    ]
    assert months(date(2015, 3, 1), today, date(2015, 3, 31)) == [
        (date(2015, 3, 1), date(2015, 3, 31))
    ]
    assert months(date(2015, 3, 2), today, date(2015, 3, 1)) == []


def test_terms_of_several_words_count_as_whole_words_with_a_plural() -> None:
    matcher = TopicMatcher([BREAST])

    assert matcher.match("Screening for breast cancers", "") == {"breast_cancer": "breast cancer"}
    assert matcher.match("Breast-cancer risk", "") == {"breast_cancer": "breast cancer"}
    assert matcher.match("Breastfeeding and cancer", "") == {}


def test_a_term_of_several_words_in_the_title_needs_no_clinical_word() -> None:
    rhythm = topic("atrial_fibrillation", "atrial fibrillation", "AF")

    assert TopicMatcher([rhythm]).match("Atrial fibrillation detection on smartwatches", "") == {
        "atrial_fibrillation": "atrial fibrillation"
    }


def test_a_term_only_in_the_abstract_needs_a_clinical_word() -> None:
    matcher = TopicMatcher([topic("covid_19", "COVID-19", "SARS-CoV-2")])

    assert matcher.match("Remote teaching", "Classes moved online in the COVID-19 pandemic.") == {}
    assert matcher.match("Chest CT", "We triage COVID-19 patients from CT scans.") == {
        "covid_19": "COVID-19"
    }
    assert matcher.match("COVID-19 and remote teaching", "Classes moved online.") == {
        "covid_19": "COVID-19"
    }


def test_a_term_of_one_word_counts_only_next_to_a_clinical_word() -> None:
    matcher = TopicMatcher([MOOD])

    assert matcher.match("Photon spheres and the depression of the light curve", "") == {}
    assert matcher.match("Depression", "Speech of patients is recorded.") == {
        "depression": "depression"
    }
    assert matcher.match("Major depressive disorder in speech", "") == {
        "depression": "major depressive disorder"
    }


def test_an_abbreviation_counts_only_in_capitals() -> None:
    matcher = TopicMatcher([LIVER, INFECTION])

    assert matcher.match("Nash equilibria of hospital markets", "") == {}
    assert matcher.match("NASH in a cohort", "") == {"fatty_liver_disease": "NASH"}
    assert matcher.match("Recurrent UTIs in a clinical study", "") == {
        "urinary_tract_infection": "UTI"
    }
    assert matcher.match("Look-up tables (LUTs) and UTI-like errors in clinical logs", "") == {
        "urinary_tract_infection": "UTI"
    }


def test_harvest_terms_find_papers_that_do_not_name_the_disease() -> None:
    breast = Topic(
        id="breast_cancer",
        label="Breast cancer",
        terms=["breast cancer"],
        harvest_terms=["mammography", "CBIS-DDSM"],
        queries=["breast cancer"],
    )
    matcher = TopicMatcher([breast])

    assert matcher.match("Mass detection in mammography", "Screening of patients.") == {
        "breast_cancer": "mammography"
    }
    assert matcher.match("A transformer evaluated on CBIS-DDSM", "") == {
        "breast_cancer": "CBIS-DDSM"
    }
    # The disease's own name comes first.
    assert matcher.match("Breast cancer screening with mammography", "") == {
        "breast_cancer": "breast cancer"
    }
    # Harvest terms follow the same rules: one word needs a clinical word.
    assert matcher.match("Mammography of rocks", "") == {}


def test_each_topic_gets_its_first_term_and_the_topics_keep_their_order() -> None:
    matcher = TopicMatcher([BREAST, LIVER])

    matches = matcher.match(
        "Fatty liver disease and Breast Neoplasms", "TNBC and breast cancer patients"
    )

    assert list(matches.items()) == [
        ("breast_cancer", "breast cancer"),
        ("fatty_liver_disease", "fatty liver disease"),
    ]


def arxiv_paper(arxiv_id: str, title: str = "Breast cancer screening") -> SourceDocument:
    return SourceDocument(
        id=source_document_id(SourceName.ARXIV, arxiv_id),
        source=SourceName.ARXIV,
        content_type="preprint",
        source_id=arxiv_id,
        version="2",
        title=title,
        url=f"https://arxiv.org/abs/{arxiv_id}",
        abstract="We screen patients for breast cancer with mammography.",
    )


class FakeArxiv:
    """Stands in for the scraper: queued OAI-PMH answers, lookups of the known papers.

    With `cache`, a request that was made before gets the earlier answer, as from arXiv's cache.
    """

    def __init__(
        self,
        answers: list[bytes | Exception],
        *,
        missing: frozenset[str] = frozenset(),
        lookup_errors: list[BaseException] | None = None,
        empty_lookups: int = 0,
        cache: bool = False,
    ) -> None:
        self.answers = answers
        self.missing = missing
        self.lookup_errors = lookup_errors or []
        self.empty_lookups = empty_lookups
        """How many lookups get an empty answer first, as the search API sends now and then."""
        self.cache = cache
        self.cached: dict[object, object] = {}
        self.requests: list[dict[str, str]] = []
        self.lookups: list[list[str]] = []

    def oai_request(self, parameters: dict[str, str]) -> bytes:
        self.requests.append(dict(parameters))
        key = tuple(sorted(parameters.items()))
        if self.cache and key in self.cached:
            return self.cached[key]  # type: ignore[return-value]
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        self.cached[key] = answer
        return answer

    def scrape(self, request: ScrapeRequest) -> list[SourceDocument]:
        self.lookups.append(list(request.ids))
        key = tuple(request.ids)
        if self.cache and key in self.cached:
            return self.cached[key]  # type: ignore[return-value]
        if self.lookup_errors:
            raise self.lookup_errors.pop(0)
        documents: list[SourceDocument] = []
        if self.empty_lookups:
            self.empty_lookups -= 1
        else:
            documents = [
                arxiv_paper(arxiv_id) for arxiv_id in request.ids if arxiv_id not in self.missing
            ]
        self.cached[key] = documents
        return documents


TODAY = date(2026, 11, 28)


def harvester(
    fake: FakeArxiv, sleeps: list[float], *topics: Topic, today: date = TODAY
) -> Harvester:
    return Harvester(
        list(topics) or [BREAST],
        scraper=fake,  # type: ignore[arg-type]
        sleep=sleeps.append,
        today=lambda: today,
    )


def test_a_window_reads_every_page_and_looks_up_the_papers_of_the_topics() -> None:
    fake = FakeArxiv(
        [
            list_records(
                raw_record("2611.00001", "Breast cancer screening", licence=CC_BY),
                raw_record("2611.00002", "Black hole shadows"),
                token="next-page",
            ),
            list_records(
                raw_record("2611.00003", "NASH and TNBC", "In a cohort.", licence=None),
                deleted_record("2611.00004"),
                responded="2026-11-28T00:31:00Z",
            ),
        ]
    )
    sleeps: list[float] = []

    result = harvester(fake, sleeps, BREAST, LIVER).window(date(2026, 11, 26), None)

    assert fake.requests == [
        {
            "verb": "ListRecords",
            "metadataPrefix": "arXivRaw",
            "from": "2026-11-26",
            "until": "2026-11-28",
        },
        {"verb": "ListRecords", "resumptionToken": "next-page"},
    ]
    assert fake.lookups == [["2611.00001", "2611.00003"]]
    assert result.ok
    assert sleeps == []
    by_id = {document.source_id: document for document in result.documents}
    assert by_id["2611.00001"].licence == "CC-BY-4.0"
    assert by_id["2611.00003"].licence == DEFAULT_LICENCE
    assert by_id["2611.00001"].found_by == [
        QueryProvenance(topic="breast_cancer", query="breast cancer")
    ]
    assert by_id["2611.00003"].found_by == [
        QueryProvenance(topic="breast_cancer", query="TNBC"),
        QueryProvenance(topic="fatty_liver_disease", query="NASH"),
    ]
    assert by_id["2611.00001"].extra["metadata_language"] == "en"
    harvest = result.stats.harvest
    assert harvest is not None
    assert (harvest.start, harvest.records, harvest.deleted, harvest.matched) == (
        date(2026, 11, 26),
        4,
        1,
        2,
    )
    # Records of the day of the answer may still come, so that day is not complete.
    assert harvest.until == date(2026, 11, 27)
    assert result.stats.finished_requests == harvest.requests == 3
    assert result.stats.documents == 2


def test_a_closed_window_is_complete_up_to_its_last_day() -> None:
    fake = FakeArxiv([oai_error("noRecordsMatch")])

    result = harvester(fake, []).window(date(2026, 10, 1), date(2026, 10, 31))

    assert fake.requests == [
        {
            "verb": "ListRecords",
            "metadataPrefix": "arXivRaw",
            "from": "2026-10-01",
            "until": "2026-10-31",
        }
    ]
    assert result.ok
    assert result.stats.harvest is not None
    assert result.stats.harvest.until == date(2026, 10, 31)
    assert fake.lookups == []


def test_papers_are_looked_up_100_at_a_time_and_missing_ones_are_asked_for_again() -> None:
    records = [raw_record(f"2611.{number:05d}", "Breast cancer") for number in range(150)]
    fake = FakeArxiv([list_records(*records)], missing=frozenset({"2611.00007", "2611.00120"}))

    result = harvester(fake, []).window(date(2026, 11, 1), None)

    assert [len(batch) for batch in fake.lookups] == [100, 50, 2]
    # In reverse order, so the second try is no request that arXiv answers from its cache.
    assert fake.lookups[2] == ["2611.00120", "2611.00007"]
    assert result.stats.lookups_queued == 150
    assert result.stats.lookups_missing == 2
    assert len(result.documents) == 148
    # Two papers that the search API does not have do not hold up the window.
    assert result.ok


def test_a_cached_empty_answer_does_not_come_back_on_the_second_try() -> None:
    records = [raw_record(f"2611.{number:05d}", "Breast cancer") for number in range(8)]
    fake = FakeArxiv([list_records(*records)], empty_lookups=1, cache=True)

    result = harvester(fake, []).window(date(2026, 11, 1), None)

    assert len(result.documents) == 8
    assert result.ok


def test_an_empty_answer_of_the_search_api_is_asked_for_again() -> None:
    records = [raw_record(f"2611.{number:05d}", "Breast cancer") for number in range(50)]
    fake = FakeArxiv([list_records(*records)], empty_lookups=1)

    result = harvester(fake, []).window(date(2026, 11, 1), None)

    assert [len(batch) for batch in fake.lookups] == [50, 50]
    assert len(result.documents) == 50
    assert result.stats.lookups_missing == 0
    assert result.ok


def test_papers_still_missing_after_the_second_try_fail_a_small_window_too() -> None:
    records = [raw_record(f"2611.{number:05d}", "Breast cancer") for number in range(8)]
    fake = FakeArxiv([list_records(*records)], empty_lookups=2)

    result = harvester(fake, []).window(date(2026, 11, 1), None)

    assert not result.ok
    assert result.run_error is None
    [failure] = result.failures
    assert failure.kind == "lookup"
    assert failure.detail.startswith("8 of 8 papers: 8 ID(s): 2611.00007, 2611.00006")
    assert failure.retryable


def test_a_window_whose_only_paper_stays_missing_fails() -> None:
    # One ID asked again has the same URL, so a cached empty answer comes back.
    fake = FakeArxiv(
        [list_records(raw_record("2611.00001", "Breast cancer"))], empty_lookups=1, cache=True
    )

    result = harvester(fake, []).window(date(2026, 11, 1), None)

    assert fake.lookups == [["2611.00001"], ["2611.00001"]]
    assert not result.ok
    [failure] = result.failures
    assert failure.detail.startswith("1 of 1 papers")


def test_the_open_window_names_today_so_each_day_gets_a_fresh_answer() -> None:
    fake = FakeArxiv(
        [
            list_records(
                raw_record("2611.00001", "Breast cancer"), responded="2026-11-28T04:00:00Z"
            ),
            list_records(
                raw_record("2611.00001", "Breast cancer"),
                raw_record("2611.00002", "Breast cancer"),
                responded="2026-11-29T04:00:00Z",
            ),
        ],
        cache=True,
    )

    first = harvester(fake, [], today=date(2026, 11, 28)).window(date(2026, 11, 26), None)
    second = harvester(fake, [], today=date(2026, 11, 29)).window(date(2026, 11, 26), None)

    assert [request["until"] for request in fake.requests] == ["2026-11-28", "2026-11-29"]
    assert [document.source_id for document in second.documents] == ["2611.00001", "2611.00002"]
    assert first.stats.harvest is not None and second.stats.harvest is not None
    assert (first.stats.harvest.until, second.stats.harvest.until) == (
        date(2026, 11, 27),
        date(2026, 11, 28),
    )


def test_busy_answers_wait_for_retry_after_and_rate_limits_pause_five_minutes() -> None:
    fake = FakeArxiv(
        [
            http_error(503, retry_after="20"),
            http_error(429),
            http_error(503),
            list_records(raw_record("2611.00001", "Breast cancer")),
        ]
    )
    sleeps: list[float] = []

    result = harvester(fake, sleeps).window(date(2026, 11, 1), None)

    assert sleeps == [20.0, 300.0, 300.0]
    assert result.ok


def test_a_window_whose_feed_keeps_failing_is_not_complete_and_looks_up_nothing() -> None:
    fake = FakeArxiv(
        [list_records(raw_record("2611.00001", "Breast cancer"), token="next")]
        + [http_error(500)] * 4
    )
    sleeps: list[float] = []

    result = harvester(fake, sleeps).window(date(2026, 11, 1), None)

    assert sleeps == [30.0, 60.0, 120.0]
    assert not result.ok
    [failure] = result.failures
    assert (failure.kind, failure.detail, failure.retries, failure.retryable) == (
        "harvest",
        "2026-11-01 to today",
        3,
        True,
    )
    assert result.stats.harvest is not None
    assert result.stats.harvest.until is None
    # The next read of the window finds its papers; until then nothing is looked up.
    assert fake.lookups == []
    # A server error is no sign of a busy arXiv: the harvest may go on with the next window.
    assert result.run_error is None


def test_a_busy_arxiv_aborts_the_window() -> None:
    fake = FakeArxiv([http_error(429)] * 4)
    sleeps: list[float] = []

    result = harvester(fake, sleeps).window(date(2026, 11, 1), None)

    assert sleeps == [300.0, 300.0, 300.0]
    assert result.run_error is not None
    assert result.run_error.startswith("arXiv is busy or out of reach: HTTPError: HTTP Error 429")


def test_lookups_stop_when_arxiv_stays_busy() -> None:
    records = [raw_record(f"2611.{number:05d}", "Breast cancer") for number in range(150)]
    busy = arxiv.HTTPError("https://export.arxiv.org/api/query", 0, 429)
    fake = FakeArxiv([list_records(*records)], lookup_errors=[busy] * 4)

    result = harvester(fake, []).window(date(2026, 11, 1), None)

    assert [len(batch) for batch in fake.lookups] == [100] * 4
    assert result.run_error is not None
    assert not result.ok


def test_an_answer_cut_off_mid_xml_is_tried_again() -> None:
    fake = FakeArxiv([b"<OAI-PMH><ListRecords>", list_records(raw_record("2611.1", "x"))])
    sleeps: list[float] = []

    result = harvester(fake, sleeps).window(date(2026, 11, 1), None)

    assert sleeps == [30.0]
    assert result.ok


def test_an_answer_that_is_no_list_of_records_is_tried_again() -> None:
    maintenance = (
        b'<html xmlns="http://www.w3.org/1999/xhtml"><body>Down for maintenance</body></html>'
    )
    without_list = (
        b'<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">'
        b"<responseDate>2026-11-28T20:53:53Z</responseDate></OAI-PMH>"
    )
    fake = FakeArxiv([maintenance, without_list, oai_error("noRecordsMatch")])
    sleeps: list[float] = []

    result = harvester(fake, sleeps).window(date(2026, 10, 1), date(2026, 10, 31))

    assert sleeps == [30.0, 60.0]
    assert result.ok


def test_characters_that_xml_forbids_are_dropped_instead_of_breaking_the_page() -> None:
    page = list_records(raw_record("2611.00001", "Breast cancer", "Form\x0cfeed &#x1F;and &#x41;"))

    [record] = parse_page(page).records

    assert record.abstract == "Formfeed and A"


def test_a_rejected_resumption_token_reads_the_window_again() -> None:
    first_page = list_records(raw_record("2611.00001", "Breast cancer"), token="expired")
    fake = FakeArxiv(
        [
            first_page,
            oai_error("badResumptionToken"),
            first_page,
            list_records(raw_record("2611.00002", "Breast cancer")),
        ]
    )

    result = harvester(fake, []).window(date(2026, 11, 1), None)

    assert result.ok
    assert fake.requests[2] == fake.requests[0]
    assert result.stats.harvest is not None
    assert result.stats.harvest.records == 2
    # The refused token counts as a request too: three pages, the refusal, one lookup.
    assert result.stats.harvest.requests == result.stats.finished_requests == 5
    assert fake.lookups == [["2611.00001", "2611.00002"]]


def test_a_failed_lookup_fails_the_window_but_keeps_the_other_papers() -> None:
    records = [raw_record(f"2611.{number:05d}", "Breast cancer") for number in range(101)]
    fake = FakeArxiv(
        [list_records(*records)],
        lookup_errors=[arxiv.HTTPError("https://export.arxiv.org/api/query", 0, 400)],
    )

    result = harvester(fake, []).window(date(2026, 11, 1), None)

    assert not result.ok
    [failure] = result.failures
    assert failure.kind == "lookup"
    assert failure.detail.startswith("100 ID(s): 2611.00000, 2611.00001, 2611.00002, ...")
    assert not failure.retryable
    assert [document.source_id for document in result.documents] == ["2611.00100"]


def test_arxiv_rate_limits_on_lookups_pause_five_minutes() -> None:
    fake = FakeArxiv(
        [list_records(raw_record("2611.00001", "Breast cancer"))],
        lookup_errors=[arxiv.HTTPError("https://export.arxiv.org/api/query", 0, 429)],
    )
    sleeps: list[float] = []

    result = harvester(fake, sleeps).window(date(2026, 11, 1), None)

    assert sleeps == [300.0]
    assert result.ok
    assert len(fake.lookups) == 2


def test_max_requests_stops_the_window_before_it_is_complete() -> None:
    fake = FakeArxiv(
        [list_records(raw_record("2611.00001", "Breast cancer"), token="next"), b"unused"]
    )

    result = harvester(fake, []).window(date(2026, 11, 1), None, budget=1)

    assert len(fake.requests) == 1
    assert fake.lookups == []
    assert not result.ok
    assert result.stats.unprocessed_requests == 1
    assert result.stats.harvest is not None
    assert result.stats.harvest.until is None


def test_ctrl_c_returns_what_the_window_has() -> None:
    records = [raw_record(f"2611.{number:05d}", "Breast cancer") for number in range(150)]
    fake = FakeArxiv([list_records(*records)])
    lookups = fake.scrape

    def interrupt_the_second_lookup(request: ScrapeRequest) -> Any:
        if fake.lookups:
            raise KeyboardInterrupt
        return lookups(request)

    fake.scrape = interrupt_the_second_lookup  # type: ignore[method-assign]

    result = harvester(fake, []).window(date(2026, 11, 1), None)

    assert result.interrupted
    assert not result.ok
    assert len(result.documents) == 100
