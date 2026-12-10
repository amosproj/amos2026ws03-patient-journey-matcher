"""Sort stored documents into the crawl topics with a decision model (#133).

`crawler classify` asks the model once for every document without classes from the current
classifier and stores the classes it keeps in `document_classes`. The model, the question and the
threshold come from research/document-classes.md. Nothing is dropped: a document about no disease
gets the class `none`.
"""

import asyncio
import hashlib
import json
import logging
import os
import sys
import time
from collections.abc import Mapping
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import asyncpg
import requests
from dotenv import load_dotenv
from pydantic import BaseModel

from crawler.runner import ENV_FILE
from crawler.seeds import TOPICS_DIR, load_topic
from crawler.sources.base import redact_secrets
from crawler.store import _connect

logger = logging.getLogger(__name__)

DEFAULT_URL = "http://127.0.0.1:8009/v1/systemone"
"""Kev's server on the GPU VM, which the matcher VM reaches through its tunnel."""
DEFAULT_MODEL = "kev-9b"
QUESTION = "short-none-1"
"""Names the question, the options and the threshold below. Change it when one of them or the
topic files change: the next run then classifies every document again."""
TOPICS_HASH = "d7b3c1944d73f198"
"""Hash of the class labels that QUESTION was built for; tests fail until both change."""
INSTRUCTIONS = (
    "Which disease topic is this document mainly about? Choose the most specific topic that fits. "
    "Use a topic ending in 'in general' only when no specific topic fits."
)
NONE_CLASS = "none"
NONE_LABEL = "No disease topic"
RATIO = 0.01
"""A class is kept if it has at least this share of the probability of the most likely class."""
MAX_CLASSES = 8
SUMMARY_LIMIT = 4000
BATCH_SIZE = 256
RETRIES = 6
RETRY_STATUS = {429, 500, 502, 503, 504}
TIMEOUT_SECONDS = 120

PENDING = """
    SELECT id, title, source, content_type, publication_types, summary
    FROM documents d
    WHERE d.id > $2 AND NOT EXISTS (
        SELECT 1 FROM document_classes c WHERE c.document_id = d.id AND c.classifier = $1
    )
    ORDER BY d.id
    LIMIT $3
"""


class ClassifyReport(BaseModel):
    classified: int = 0
    failed: int = 0
    seconds: float = 0.0


def class_labels() -> dict[str, str]:
    """Label -> class of every topic file, and the class for documents about no disease."""
    topics = [load_topic(path) for path in sorted(TOPICS_DIR.glob("*.yaml"))]
    return {topic.label: topic.id for topic in topics} | {NONE_LABEL: NONE_CLASS}


def topics_hash(labels: Mapping[str, str]) -> str:
    """Short hash of the class labels, compared against TOPICS_HASH in tests."""
    payload = json.dumps(sorted(labels.items()), ensure_ascii=True).encode()
    return hashlib.sha256(payload).hexdigest()[:16]


def criteria(labels: Mapping[str, str]) -> dict[str, str]:
    """The options as the model reads them: the names only, which halves the tokens."""
    texts = {}
    for label, class_id in labels.items():
        if class_id == NONE_CLASS:
            texts[label] = "the document is not about any disease or health condition"
        elif class_id.startswith("general_"):
            texts[label] = "no specific topic fits"
        else:
            texts[label] = ""
    return texts


def document_text(row: Mapping[str, Any]) -> str:
    summary = (row["summary"] or "").strip()[:SUMMARY_LIMIT] or "(none)"
    types = ", ".join(row["publication_types"] or []) or "(none)"
    return (
        f"Title: {row['title']}\nSource: {row['source']}, {row['content_type']}\n"
        f"Publication types: {types}\nSummary: {summary}"
    )


def kept_classes(probabilities: Mapping[str, float]) -> list[tuple[str, float]]:
    """The most likely classes, at most MAX_CLASSES, each with at least RATIO of the first.

    The threshold is relative, so a document the model is unsure about gets more classes.
    """
    ranked = sorted(probabilities.items(), key=lambda item: -item[1])[:MAX_CLASSES]
    return [(name, p) for name, p in ranked if p >= RATIO * ranked[0][1]]


def ask(
    url: str, model: str, key: str | None, text: str, labels: Mapping[str, str]
) -> dict[str, float]:
    """The probability of every class, from a server that answers like Jev (System One API)."""
    body: dict[str, Any] = {
        "model": model,
        "state": text,
        "questions": {
            "topic": {"type": "choice", "instructions": INSTRUCTIONS, "criteria": criteria(labels)}
        },
    }
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    for attempt in range(RETRIES):
        if attempt:
            time.sleep(2**attempt)
        try:
            response = requests.post(url, json=body, headers=headers, timeout=TIMEOUT_SECONDS)
        except requests.RequestException:
            if attempt == RETRIES - 1:
                raise
            continue
        if response.status_code not in RETRY_STATUS:
            break
    response.raise_for_status()
    answer = response.json()["answers"]["topic"]["probabilities"]
    return {labels[label]: float(p) for label, p in answer.items() if label in labels}


async def store_classes(
    connection: Any, document_id: str, classifier: str, classes: list[tuple[str, float]]
) -> None:
    """Replace the classes of a document, so that no row of an older classifier is left."""
    async with connection.transaction():
        await connection.execute("DELETE FROM document_classes WHERE document_id = $1", document_id)
        await connection.executemany(
            "INSERT INTO document_classes (document_id, class, probability, classifier) "
            "VALUES ($1, $2, $3, $4)",
            [(document_id, name, p, classifier) for name, p in classes],
        )


async def classify_documents(
    database_url: str,
    *,
    url: str,
    model: str,
    key: str | None,
    limit: int | None = None,
    concurrency: int = 16,
) -> ClassifyReport:
    """Classify the documents without classes from this classifier, in the order of their IDs.

    A document that fails stays unclassified for the next run. If every document of a batch fails,
    the model is not reachable, and the run stops.
    """
    labels = class_labels()
    classifier = f"{model} {QUESTION}"
    report = ClassifyReport()
    started = time.monotonic()

    def answer(row: Mapping[str, Any]) -> dict[str, float]:
        try:
            return ask(url, model, key, document_text(row), labels)
        except (requests.RequestException, KeyError, TypeError, ValueError) as error:
            logger.warning("%s: %s", row["id"], redact_secrets(str(error)))
            return {}

    after = ""
    loop = asyncio.get_running_loop()
    with ThreadPoolExecutor(concurrency) as pool:
        async with _connect(database_url) as connection:
            while limit is None or report.classified + report.failed < limit:
                size = BATCH_SIZE
                if limit is not None:
                    size = min(size, limit - report.classified - report.failed)
                rows = await connection.fetch(PENDING, classifier, after, size)
                if not rows:
                    break
                after = rows[-1]["id"]
                answers = await asyncio.gather(
                    *(loop.run_in_executor(pool, answer, row) for row in rows)
                )
                failed_before = report.failed
                for row, probabilities in zip(rows, answers, strict=True):
                    classes = kept_classes(probabilities) if probabilities else []
                    try:
                        if classes:
                            await store_classes(connection, row["id"], classifier, classes)
                            report.classified += 1
                            continue
                    except asyncpg.ForeignKeyViolationError:  # deleted while it was classified
                        continue
                    report.failed += 1
                seconds = time.monotonic() - started
                print(
                    f"classified {report.classified}, failed {report.failed}, "
                    f"{report.classified / seconds:.1f} per second",
                    file=sys.stderr,
                    flush=True,
                )
                if report.failed - failed_before == len(rows):
                    print(f"every document of a batch failed: is {url} up?", file=sys.stderr)
                    break
    report.seconds = time.monotonic() - started
    return report


def settings() -> tuple[str, str, str | None]:
    """CLASSIFIER_URL, CLASSIFIER_MODEL and CLASSIFIER_KEY from the environment or crawler/.env."""
    load_dotenv(ENV_FILE)
    return (
        os.environ.get("CLASSIFIER_URL") or DEFAULT_URL,
        os.environ.get("CLASSIFIER_MODEL") or DEFAULT_MODEL,
        os.environ.get("CLASSIFIER_KEY") or None,
    )
