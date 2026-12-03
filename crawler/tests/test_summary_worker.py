"""Gemma request validation and full-text coverage without loading model weights."""

import importlib.util
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
CATALOG = json.loads((ROOT / "matcher/algorithms/ai-summary/models.json").read_text())["summaries"]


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
        "file": worker.FILE,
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
        {"file": "other.gguf"},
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
    # One byte per token makes it clear that the ending is also read.
    model = SimpleNamespace(
        tokenize=lambda text, **_: list(text), detokenize=lambda tokens: bytes(tokens)
    )
    monkeypatch.setattr(worker, "load", lambda: model)
    monkeypatch.setattr(worker, "CHUNK_TOKENS", 10)
    seen = []

    def generate(text, source, deadline=None, request=worker.REQUEST):
        seen.append((text, source, request))
        return "X" if source == "document excerpt" else "Combined summary"

    monkeypatch.setattr(worker, "generate_one", generate)
    assert worker.generate("0123456789abcdefghijENDING", "full text") == "Combined summary"
    assert [text for text, *_ in seen[:3]] == ["0123456789", "abcdefghij", "ENDING"]
    # The summaries of the chunks are merged, not summarized like one more source.
    merged = ("X\n\nX\n\nX", "summaries of consecutive document excerpts", worker.MERGE)
    assert seen[-1] == merged
    # A text that fits is read as it is.
    del seen[:]
    assert worker.generate("Short.", "abstract") == "Combined summary"
    assert seen == [("Short.", "abstract", worker.REQUEST)]


def test_model_catalog_is_shared_with_the_client(worker):
    assert CATALOG["default"] == "gemma-4-E2B-it-qat-q4_0"
    assert CATALOG["models"][worker.MODEL] == {
        "repository": worker.REPOSITORY,
        "revision": worker.REVISION,
        "file": worker.FILE,
    }
    client = (ROOT / "matcher/algorithms/ai-summary/src/abstract.ts").read_text()
    assert "../models.json" in client
    assert f"template: {worker.TEMPLATE}" in client


def test_the_pinned_file_is_loaded_on_the_chosen_device(worker, monkeypatch):
    seen = {}

    def download(repository, file, **options):
        seen["file"] = (repository, file, options)
        return "/cache/model.gguf"

    def model(**options):
        seen["model"] = options
        return "the model"

    monkeypatch.setitem(sys.modules, "huggingface_hub", SimpleNamespace(hf_hub_download=download))
    monkeypatch.setitem(
        sys.modules,
        "llama_cpp",
        SimpleNamespace(Llama=model, llama_supports_gpu_offload=lambda: False),
    )
    assert worker.load() == "the model"
    assert seen["file"] == (
        worker.REPOSITORY,
        worker.FILE,
        {"revision": worker.REVISION, "local_files_only": True},
    )
    assert seen["model"] == {
        "model_path": "/cache/model.gguf",
        "n_ctx": worker.CONTEXT_TOKENS,
        "n_gpu_layers": 0,
        "flash_attn": False,
        "verbose": False,
    }
    assert worker.DEVICE == "cpu"  # no GPU for llama.cpp: the processor, and /health says so
    assert worker.CONTEXT_TOKENS > worker.CHUNK_TOKENS + worker.MAX_NEW_TOKENS
    # Asked for a GPU, bindings without one say so instead of running on the processor.
    monkeypatch.setattr(worker, "LOADED", None)
    monkeypatch.setattr(worker, "DEVICE", "gpu")
    with pytest.raises(RuntimeError, match="built for a GPU"):
        worker.load()


@pytest.mark.parametrize(
    ("setting", "full", "layers", "device"),
    [
        ("auto", False, [-1], "gpu"),
        ("auto", True, [-1, 0], "cpu"),  # the GPU cannot take the model: the processor does
        ("cpu", False, [0], "cpu"),
        ("gpu", True, [-1], None),  # a GPU that was asked for is not replaced
    ],
)
def test_a_gpu_is_used_unless_the_processor_is_named(
    worker, monkeypatch, setting, full, layers, device
):
    tried = []

    def model(**options):
        tried.append(options["n_gpu_layers"])
        assert options["flash_attn"] is (options["n_gpu_layers"] == -1)
        if full and options["n_gpu_layers"]:
            raise ValueError("Failed to load model from file")
        return "the model"

    monkeypatch.setitem(
        sys.modules, "huggingface_hub", SimpleNamespace(hf_hub_download=lambda *_, **__: "/m.gguf")
    )
    monkeypatch.setitem(
        sys.modules,
        "llama_cpp",
        SimpleNamespace(Llama=model, llama_supports_gpu_offload=lambda: True),
    )
    monkeypatch.setattr(worker, "DEVICE", setting)
    if device is None:
        with pytest.raises(ValueError, match="Failed to load"):
            worker.load()
    else:
        assert worker.load() == "the model"
        assert device == worker.DEVICE
    assert tried == layers


def pieces(*texts):
    """What llama.cpp streams: the role, the text in pieces, then the end."""
    deltas = [{"role": "assistant"}, *({"content": text} for text in texts), {}]
    return [{"choices": [{"delta": delta}]} for delta in deltas]


def test_generation_keeps_instructions_and_source_in_separate_turns(worker, monkeypatch):
    seen = {}

    def chat(**options):
        seen.update(options)
        return iter(pieces(" Generated", " abstract. "))

    monkeypatch.setattr(worker, "load", lambda: SimpleNamespace(create_chat_completion=chat))
    assert worker.generate_one("Source facts.", "full text") == "Generated abstract."
    system, user = seen["messages"]
    assert system == {"role": "system", "content": worker.SYSTEM}
    assert user["role"] == "user"
    assert user["content"].startswith("SOURCE (full text)\nSource facts.")
    assert user["content"].endswith("Output only the abstract.")
    assert seen["max_tokens"] == worker.MAX_NEW_TOKENS
    assert seen["temperature"] == 0.0  # no sampling: the same source gives the same abstract


def test_the_deadline_ends_an_abstract_that_is_being_written(worker, monkeypatch):
    # The time before the model starts, after its first piece of text and after its second.
    clock = iter([0, 0, 1000])
    monkeypatch.setattr(worker, "time", SimpleNamespace(monotonic=lambda: next(clock)))
    model = SimpleNamespace(create_chat_completion=lambda **_: iter(pieces("Half", " an abstract")))
    monkeypatch.setattr(worker, "load", lambda: model)
    with pytest.raises(TimeoutError):
        worker.generate_one("Source facts.", "abstract", deadline=10)


@pytest.mark.parametrize("words", [0, 251])
def test_an_empty_or_overlong_answer_is_no_abstract(worker, monkeypatch, words):
    model = SimpleNamespace(create_chat_completion=lambda **_: iter(pieces("word " * words)))
    monkeypatch.setattr(worker, "load", lambda: model)
    with pytest.raises(worker.NoSummary, match="Invalid generated summary"):
        worker.generate_one("Source facts.", "abstract")


def test_an_expired_queued_request_never_reaches_the_model(worker, monkeypatch):
    monkeypatch.setattr(worker, "generate", lambda *_: pytest.fail("reached the model"))
    with pytest.raises(TimeoutError):
        worker.summarize(body(worker, expires_at=0))


def load_with(monkeypatch, **settings):
    for name, value in settings.items():
        monkeypatch.setenv(name, value)
    spec = importlib.util.spec_from_file_location(
        "summary_selection_test", ROOT / "scripts/summarize.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("model", list(CATALOG["models"]))
def test_every_model_of_the_catalog_is_pinned_to_one_file(monkeypatch, model):
    module = load_with(monkeypatch, SUMMARY_MODEL=model)
    assert model == module.MODEL
    assert len(module.REVISION) == 40
    assert module.FILE.endswith(".gguf")


@pytest.mark.parametrize(
    "settings", [{"SUMMARY_MODEL": "unknown-model"}, {"SUMMARY_DEVICE": "cuda"}]
)
def test_unknown_settings_are_rejected_before_loading_weights(monkeypatch, settings):
    with pytest.raises(ValueError, match=next(iter(settings))):
        load_with(monkeypatch, **settings)
