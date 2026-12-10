"""The classification job: options, request, threshold and the stored classes."""

import asyncio
from typing import Any

import pytest
import requests
from test_store_postgres import database, execute, fresh_schema, query

from crawler import classify
from crawler.classify import (
    NONE_CLASS,
    NONE_LABEL,
    TOPICS_HASH,
    ClassifyReport,
    class_labels,
    classify_documents,
    criteria,
    document_text,
    kept_classes,
    topics_hash,
)

__all__ = ["database"]  # the fixture


def test_every_topic_file_is_a_class_and_none_is_one_more() -> None:
    labels = class_labels()
    assert len(labels) == len(list(classify.TOPICS_DIR.glob("*.yaml"))) + 1
    assert labels[NONE_LABEL] == NONE_CLASS
    assert labels["Lung cancer"] == "lung_cancer"


def test_topic_list_matches_question() -> None:
    assert topics_hash(class_labels()) == TOPICS_HASH, (
        "topic files changed: bump QUESTION and update TOPICS_HASH in "
        "crawler/src/crawler/classify.py so older documents are classified again"
    )


def test_the_model_reads_names_and_a_hint_for_fields_and_none() -> None:
    texts = criteria(class_labels())
    assert texts["Lung cancer"] == ""
    assert texts["Cardiology in general"] == "no specific topic fits"
    assert "not about any disease" in texts[NONE_LABEL]


def test_document_text_has_title_source_types_and_a_capped_summary() -> None:
    row = {
        "title": "A trial",
        "source": "pubmed",
        "content_type": "journal_article",
        "publication_types": ["Randomized Controlled Trial"],
        "summary": "x" * 5000,
    }
    text = document_text(row)
    assert text.startswith("Title: A trial\nSource: pubmed, journal_article\n")
    assert "Publication types: Randomized Controlled Trial\n" in text
    assert text.endswith("x" * classify.SUMMARY_LIMIT)
    assert "Summary: (none)" in document_text(row | {"summary": None, "publication_types": []})


def test_keeps_classes_with_one_percent_of_the_first_at_most_eight() -> None:
    assert kept_classes({"a": 0.9, "b": 0.0095, "c": 0.0085}) == [("a", 0.9), ("b", 0.0095)]
    unsure = {f"class{i}": 0.1 for i in range(10)}
    assert len(kept_classes(unsure)) == classify.MAX_CLASSES


class Answer:
    def __init__(self, status: int, body: dict[str, Any] | None = None) -> None:
        self.status_code = status
        self.body = body or {}

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise requests.HTTPError(f"HTTP {self.status_code}")

    def json(self) -> dict[str, Any]:
        return self.body


def test_ask_retries_busy_answers_and_maps_labels_to_classes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent: list[dict[str, Any]] = []
    answers = [
        Answer(503),
        Answer(200, {"answers": {"topic": {"probabilities": {"Lung cancer": 0.7, "Other": 0.3}}}}),
    ]

    def post(url: str, json: dict[str, Any], **_: Any) -> Answer:
        sent.append(json)
        return answers.pop(0)

    monkeypatch.setattr(classify.requests, "post", post)
    monkeypatch.setattr(classify.time, "sleep", lambda _: None)
    labels = {"Lung cancer": "lung_cancer"}
    assert classify.ask("http://x", "kev-9b", None, "text", labels) == {"lung_cancer": 0.7}
    assert len(sent) == 2
    assert sent[0]["model"] == "kev-9b"
    assert sent[0]["questions"]["topic"]["criteria"] == {"Lung cancer": ""}


def test_ask_gives_up_after_the_retries(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(classify.requests, "post", lambda *_, **__: Answer(503))
    monkeypatch.setattr(classify.time, "sleep", lambda _: None)
    with pytest.raises(requests.HTTPError):
        classify.ask("http://x", "kev-9b", None, "text", {"Lung cancer": "lung_cancer"})


@pytest.mark.postgres
def test_classifies_each_document_once_per_classifier_and_replaces_older_classes(
    database: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def ask(url: str, model: str, key: str | None, text: str, labels: Any) -> dict[str, float]:
        if "Broken" in text:
            raise requests.ConnectionError("refused")
        return {"lung_cancer": 0.9, "copd": 0.05, "asthma": 0.001}

    monkeypatch.setattr(classify, "ask", ask)
    with fresh_schema(database) as url:
        rows = ", ".join(
            f"('pubmed:{n}', 'pubmed', '{n}', 'journal_article', '{title}', 'https://x', now())"
            for n, title in (("1", "Lung"), ("2", "Broken"), ("3", "Lung again"))
        )
        asyncio.run(
            execute(
                url,
                "INSERT INTO documents (id, source, native_id, content_type, title, canonical_url, "
                f"retrieved_at) VALUES {rows}; "
                "INSERT INTO document_classes (document_id, class, probability, classifier) "
                "VALUES ('pubmed:1', 'asthma', 0.8, 'old 1')",
            )
        )

        def run(**options: Any) -> ClassifyReport:
            return asyncio.run(
                classify_documents(url, url="http://x", model="kev-9b", key=None, **options)
            )

        first = run(limit=1)
        assert (first.classified, first.failed) == (1, 0)
        report = run()
        assert (report.classified, report.failed) == (1, 1)
        stored = query(
            url, "SELECT document_id, class, classifier FROM document_classes ORDER BY 1, 2"
        )
        assert [tuple(row.values()) for row in stored] == [
            ("pubmed:1", "copd", "kev-9b short-none-1"),
            ("pubmed:1", "lung_cancer", "kev-9b short-none-1"),
            ("pubmed:3", "copd", "kev-9b short-none-1"),
            ("pubmed:3", "lung_cancer", "kev-9b short-none-1"),
        ]
        # The failed document is tried again by the next run; the others are not.
        again = run()
        assert (again.classified, again.failed) == (0, 1)


@pytest.mark.postgres
def test_stops_when_every_document_of_a_batch_fails(
    database: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def ask(*_: Any) -> dict[str, float]:
        raise requests.ConnectionError("refused")

    monkeypatch.setattr(classify, "ask", ask)
    monkeypatch.setattr(classify, "BATCH_SIZE", 2)
    with fresh_schema(database) as url:
        rows = ", ".join(
            f"('pubmed:{n}', 'pubmed', '{n}', 'journal_article', 'Paper', 'https://x', now())"
            for n in range(5)
        )
        asyncio.run(
            execute(
                url,
                "INSERT INTO documents (id, source, native_id, content_type, title, canonical_url, "
                f"retrieved_at) VALUES {rows}",
            )
        )
        report = asyncio.run(classify_documents(url, url="http://x", model="kev-9b", key=None))
        assert (report.classified, report.failed) == (0, 2)


@pytest.mark.postgres
def test_skips_document_deleted_during_classification(
    database: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    with fresh_schema(database) as url:
        asyncio.run(
            execute(
                url,
                "INSERT INTO documents (id, source, native_id, content_type, title, canonical_url, "
                "retrieved_at) VALUES "
                "('pubmed:1', 'pubmed', '1', 'journal_article', 'Gone', 'https://x', now()), "
                "('pubmed:2', 'pubmed', '2', 'journal_article', 'Kept', 'https://x', now())",
            )
        )

        def ask(url_: str, model: str, key: str | None, text: str, labels: Any) -> dict[str, float]:
            if "Gone" in text:
                asyncio.run(execute(url, "DELETE FROM documents WHERE id = 'pubmed:1'"))
            return {"lung_cancer": 0.9}

        monkeypatch.setattr(classify, "ask", ask)
        report = asyncio.run(classify_documents(url, url="http://x", model="kev-9b", key=None))
        assert (report.classified, report.failed) == (1, 0)
        stored = query(url, "SELECT document_id, class FROM document_classes ORDER BY 1")
        assert [tuple(row.values()) for row in stored] == [("pubmed:2", "lung_cancer")]
