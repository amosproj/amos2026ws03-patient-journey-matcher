"""Gemma request validation and full-text coverage without loading model weights."""

import contextlib
import importlib.util
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def worker(monkeypatch):
    spec = importlib.util.spec_from_file_location(
        "summary_worker_test", ROOT / "scripts/summarize.py"
    )
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, module)
    spec.loader.exec_module(module)
    return module


def body(worker, **changes):
    return {
        "repository": worker.REPOSITORY,
        "revision": worker.REVISION,
        "template": worker.TEMPLATE,
        "model": worker.MODEL,
        "source": "full_text",
        "text": "Paper text.",
        **changes,
    }


@pytest.mark.parametrize("source", ["abstract", "full_text"])
def test_sends_the_source_to_gemma(worker, monkeypatch, source):
    seen = []
    monkeypatch.setattr(
        worker, "generate", lambda text, kind, *_: seen.append((text, kind)) or "Summary"
    )
    assert worker.summarize(body(worker, source=source)) == {"summary": "Summary"}
    assert seen == [("Paper text.", source.replace("_", " "))]


@pytest.mark.parametrize(
    "changes",
    [
        {"repository": "other/model"},
        {"revision": "main"},
        {"template": 999},
        {"model": "other"},
        {"source": "title"},
        {"text": "   "},
        {"text": None},
        {"text": "a" * 2_000_001},
    ],
)
def test_invalid_requests_never_reach_the_model(worker, monkeypatch, changes):
    monkeypatch.setattr(worker, "generate", lambda *_: pytest.fail("reached the model"))
    with pytest.raises(ValueError):
        worker.summarize(body(worker, **changes))


def test_long_full_text_is_summarized_in_full_then_combined(worker, monkeypatch):
    # One character per token makes it clear that the ending is also read.
    tokenizer = SimpleNamespace(
        encode=lambda text, **_: list(text), decode=lambda tokens: "".join(tokens)
    )
    monkeypatch.setattr(worker, "load", lambda: (tokenizer, None))
    monkeypatch.setattr(worker, "CHUNK_TOKENS", 10)
    seen = []

    def generate(text, source, deadline=None):
        seen.append((text, source))
        return "X" if source == "document excerpt" else "Combined summary"

    monkeypatch.setattr(worker, "generate_one", generate)
    assert worker.generate("0123456789abcdefghijENDING", "full text") == "Combined summary"
    assert [text for text, _ in seen[:3]] == ["0123456789", "abcdefghij", "ENDING"]
    assert seen[-1] == ("X\n\nX\n\nX", "summaries of consecutive document excerpts")


def test_model_catalog_is_shared_with_the_client(worker):
    catalog = json.loads((ROOT / "matcher/algorithms/ai-summary/models.json").read_text())
    assert catalog["default"] == "gemma-3-1b-it"
    assert catalog["models"][worker.MODEL] == {
        "repository": worker.REPOSITORY,
        "revision": worker.REVISION,
    }
    client = (ROOT / "matcher/algorithms/ai-summary/src/abstract.ts").read_text()
    assert "../models.json" in client
    assert f"template: {worker.TEMPLATE}" in client


def test_generation_uses_the_chat_template_and_decodes_only_new_tokens(worker, monkeypatch):
    seen = {}

    class Inputs(dict):
        def to(self, device):
            seen["device"] = device
            return self

    def chat(messages, **options):
        seen["messages"], seen["options"] = messages, options
        return Inputs(input_ids=SimpleNamespace(shape=[1, 3]))

    def decode(tokens, **options):
        assert tokens == [41, 42]  # the first three prompt tokens must not leak into the abstract
        assert options == {"skip_special_tokens": True}
        return " Generated abstract. "

    def generate(**options):
        assert options["max_new_tokens"] == worker.MAX_NEW_TOKENS
        assert options["do_sample"] is False
        return [[1, 2, 3, 41, 42]]

    tokenizer = SimpleNamespace(apply_chat_template=chat, decode=decode)
    monkeypatch.setattr(worker, "load", lambda: (tokenizer, SimpleNamespace(generate=generate)))
    monkeypatch.setitem(
        sys.modules, "torch", SimpleNamespace(inference_mode=contextlib.nullcontext)
    )
    assert worker.generate_one("Source facts.", "full text") == "Generated abstract."
    assert len(seen["messages"]) == 1
    assert seen["messages"][0]["role"] == "user"
    assert worker.SYSTEM in seen["messages"][0]["content"]
    assert "Source facts." in seen["messages"][0]["content"]
    assert seen["messages"][0]["content"].endswith("Output only the abstract.")


def test_an_expired_queued_request_never_reaches_the_model(worker, monkeypatch):
    monkeypatch.setattr(worker, "generate", lambda *_: pytest.fail("reached the model"))
    with pytest.raises(TimeoutError):
        worker.summarize(body(worker, expires_at=0))


@pytest.mark.parametrize(
    "model", ["gemma-3-1b-it", "gemma-3-4b-it", "gemma-3-12b-it", "gemma-3-27b-it"]
)
def test_model_selection_changes_only_configuration(monkeypatch, model):
    monkeypatch.setenv("SUMMARY_MODEL", model)
    spec = importlib.util.spec_from_file_location(
        "summary_selection_test", ROOT / "scripts/summarize.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert model == module.MODEL
    assert f"google/{model}" == module.REPOSITORY
    assert len(module.REVISION) == 40


def test_unknown_model_is_rejected_before_loading_weights(monkeypatch):
    monkeypatch.setenv("SUMMARY_MODEL", "unknown-model")
    spec = importlib.util.spec_from_file_location(
        "summary_selection_test", ROOT / "scripts/summarize.py"
    )
    with pytest.raises(ValueError, match="SUMMARY_MODEL"):
        spec.loader.exec_module(importlib.util.module_from_spec(spec))
