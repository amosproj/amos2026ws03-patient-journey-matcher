"""The encoder worker (scripts/semantic.py) without PyTorch: which requests it takes, what
reaches the model, that its pins are the matcher's, and how it starts and stops the programs."""

import contextlib
import importlib.util
import json
import math
import re
import signal
import socket
import sys
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def worker(monkeypatch):
    spec = importlib.util.spec_from_file_location(
        "semantic_worker_test", ROOT / "scripts/semantic.py"
    )
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, module)
    spec.loader.exec_module(module)
    return module


def body(worker, model="qwen", mode="document", texts=("a text",)):
    """What the matcher sends: `configuration` of encoder.ts with the mode and the texts."""
    pinned = worker.MODELS[model]
    return {
        "model": model,
        "repository": pinned["repository"],
        "revision": pinned["revision"],
        "pooling": pinned["pooling"],
        "template": 1,
        "maxTokens": 512,
        "dimensions": pinned["dimensions"],
        "attention": "sdpa",
        "instruction": worker.INSTRUCTION,
        "mode": mode,
        "texts": list(texts),
    }


@pytest.mark.parametrize(
    ("model", "mode", "instructed"),
    [("qwen", "document", False), ("qwen", "query", True), ("bge", "query", False)],
)
def test_only_a_qwen_query_gets_the_instruction(worker, monkeypatch, model, mode, instructed):
    seen = []
    monkeypatch.setattr(worker, "embed", lambda name, texts: seen.append((name, texts)) or [[1.0]])
    answer = worker.encode(body(worker, model, mode, ["Keine Metastasen"]))
    prefix = f"Instruct: {worker.INSTRUCTION}\nQuery: " if instructed else ""
    assert seen == [(model, [prefix + "Keine Metastasen"])]
    assert answer == {"vectors": [[1.0]]}


def test_document_token_coverage_uses_the_same_limit_and_utf16_offsets(worker, monkeypatch):
    class Tokenizer:
        is_fast = True

        def __call__(self, value, **options):
            assert value == "🧪 alpha trailing text"
            assert options == {
                "truncation": True,
                "max_length": 512,
                "return_offsets_mapping": True,
            }
            return {"offset_mapping": [(0, 0), (0, 1), (2, 7), (0, 0)]}

    monkeypatch.setattr(worker, "load", lambda name: (Tokenizer(), None))
    monkeypatch.setattr(worker, "embed", lambda *_: pytest.fail("coverage ran the encoder"))
    request = body(worker, texts=["🧪 alpha trailing text"])
    assert worker.encode({**request, "offsets": True}) == {"visibleEnd": 8}
    with pytest.raises(ValueError, match="one document"):
        worker.encode({**request, "offsets": True, "mode": "query"})


@pytest.mark.parametrize(
    "changes",
    [
        {"revision": "0000"},
        {"repository": "BAAI/bge-m3"},
        {"pooling": "cls"},
        {"dimensions": 768},
        {"maxTokens": 8192},
        {"mode": "passage"},
        {"model": "other"},
        {"texts": []},
        {"texts": ["a"] * 17},
        {"texts": ["a" * 500_001]},
        {"texts": "a text"},
    ],
)
def test_a_request_with_other_settings_or_too_much_text_is_refused(worker, monkeypatch, changes):
    monkeypatch.setattr(worker, "embed", lambda name, texts: pytest.fail("reached the model"))
    with pytest.raises((ValueError, KeyError)):  # both answered with HTTP 400
        worker.encode({**body(worker), **changes})


class Rows(list):
    """Rows of a tensor, with what `embed` does to the output of the tokenizer and the model."""

    device = None

    def sum(self, dim):
        return Rows(sum(row) for row in self)

    def __sub__(self, number):
        return Rows(value - number for value in self)

    def __getitem__(self, key):
        rows, columns = key
        picked = self if isinstance(rows, slice) else [list.__getitem__(self, row) for row in rows]
        columns = [columns] * len(picked) if isinstance(columns, int) else columns
        return Rows(row[column] for row, column in zip(picked, columns, strict=True))

    def tolist(self):
        return list(self)


def test_the_vector_is_of_the_last_token_for_qwen_and_of_the_first_for_bge(worker, monkeypatch):
    # Two texts in one pass: three tokens, and two tokens with one position of padding.
    states = Rows([[[1.0, 0.0], [0.0, 2.0], [3.0, 0.0]], [[4.0, 0.0], [0.0, 5.0], [9.0, 9.0]]])
    tokenized = []

    class Tokens(dict):
        def to(self, device):
            tokenized.append(device)
            return self

    def tokenizer(texts, **options):
        tokenized.append((texts, options))
        return Tokens(attention_mask=Rows([[1, 1, 1], [1, 1, 0]]))

    def model(**tokens):
        return SimpleNamespace(last_hidden_state=states)

    torch = SimpleNamespace(
        inference_mode=contextlib.nullcontext,
        arange=lambda count, device: range(count),
        nn=SimpleNamespace(functional=SimpleNamespace(normalize=lambda vectors, dim: vectors)),
    )
    monkeypatch.setitem(sys.modules, "torch", torch)
    monkeypatch.setattr(worker, "load", lambda name: (tokenizer, model))
    monkeypatch.setattr(worker, "DEVICE", "cuda")
    assert worker.embed("qwen", ["a b c", "d e"]) == [[3.0, 0.0], [0.0, 5.0]]
    assert worker.embed("bge", ["a b c", "d e"]) == [[1.0, 0.0], [4.0, 0.0]]
    options = {"truncation": True, "max_length": 512, "padding": True, "return_tensors": "pt"}
    assert tokenized[:2] == [(["a b c", "d e"], options), "cuda"]
    # A processor gets one text per pass.
    del tokenized[:]
    monkeypatch.setattr(worker, "DEVICE", "cpu")
    worker.embed("bge", ["a b c", "d e"])
    assert [texts for texts, _ in tokenized[::2]] == [["a b c"], ["d e"]]


def test_a_rerank_score_is_p_yes_at_the_last_real_token_of_each_prompt(worker, monkeypatch):
    # two prompts in one pass: the shorter one is padded
    class Tokenizer:
        padding_side = None  # set by load()

        def __call__(self, text, add_special_tokens):
            return {"input_ids": text.split()}

        def decode(self, ids):
            return " ".join(ids)

        def convert_tokens_to_ids(self, token):
            return token

        def pad(self, batch, padding, pad_to_multiple_of, return_tensors):
            width = max(map(len, batch["input_ids"]))
            rows = [
                ["<pad>"] * (width - len(row)) + row
                if self.padding_side == "left"
                else row + ["<pad>"] * (width - len(row))
                for row in batch["input_ids"]
            ]
            return SimpleNamespace(to=lambda device: {"input_ids": rows})

    class Last(list):
        """The logits at the last position of each row, by token."""

        def __getitem__(self, key):
            assert key[:2] == (slice(None), -1)
            return SimpleNamespace(float=lambda: Rows([row[t] for t in key[2]] for row in self))

    def model(input_ids, logits_to_keep):
        assert logits_to_keep == 1
        # yes logit = "fits" count; a padding token answers yes
        return SimpleNamespace(
            logits=Last(
                {"no": 0.0, "yes": 9.0 if row[-1] == "<pad>" else float(row.count("fits"))}
                for row in input_ids
            )
        )

    def softmax(rows, dim):
        return Rows([math.exp(x) / sum(map(math.exp, row)) for x in row] for row in rows)

    transformers = SimpleNamespace(
        AutoModel=None,
        AutoTokenizer=SimpleNamespace(from_pretrained=lambda folder: Tokenizer()),
        AutoModelForCausalLM=SimpleNamespace(from_pretrained=lambda folder, **options: model),
    )
    torch = SimpleNamespace(bfloat16=None, inference_mode=contextlib.nullcontext, softmax=softmax)
    hub = SimpleNamespace(snapshot_download=lambda *args, **options: "a folder")
    monkeypatch.setitem(sys.modules, "transformers", transformers)
    monkeypatch.setitem(sys.modules, "torch", torch)
    monkeypatch.setitem(sys.modules, "huggingface_hub", hub)
    monkeypatch.setattr(worker, "place", lambda model: model)
    monkeypatch.setattr(worker, "DEVICE", "cuda")
    steps = []
    scores = worker.scores("qwen-4b", "a journey", ["it fits", "it fits and it fits"], steps.append)
    assert scores == pytest.approx([1 / (1 + math.exp(-1)), 1 / (1 + math.exp(-2))])
    assert steps == [0, 2]  # loaded, then one pass
    # without cuda one document at a time, each a step
    del steps[:]
    monkeypatch.setattr(worker, "DEVICE", "cpu")
    assert worker.scores("qwen-4b", "a journey", ["it fits", "it fits and it fits"], steps.append)
    assert steps == [0, 1, 2]


def fake_torch(cuda=False, mps=False, emptied=None):
    """PyTorch with an NVIDIA GPU, the GPU of a Mac, both or neither."""
    return SimpleNamespace(
        cuda=SimpleNamespace(is_available=lambda: cuda, get_device_name=lambda index: "A GPU"),
        backends=SimpleNamespace(mps=SimpleNamespace(is_available=lambda: mps)),
        mps=SimpleNamespace(empty_cache=lambda: emptied.append(True)),
    )


@pytest.mark.parametrize(
    ("requested", "cuda", "mps", "device"),
    [
        ("auto", True, True, "cuda"),
        ("auto", False, True, "mps"),
        ("auto", False, False, "cpu"),
        ("cpu", True, True, "cpu"),
        ("mps", False, False, "mps"),
    ],
)
def test_the_gpu_is_taken_unless_a_device_is_named(
    worker, monkeypatch, requested, cuda, mps, device
):
    monkeypatch.setitem(sys.modules, "torch", fake_torch(cuda, mps))
    worker.choose_device(requested)
    health = worker.worker_configuration()
    assert (health["device"], health["gpu"]) == (device, "A GPU" if device == "cuda" else None)


def test_a_gpu_that_cannot_take_a_model_gives_way_to_the_processor(worker, monkeypatch):
    class Model:
        def to(self, device):
            if device == "cuda":
                raise RuntimeError("CUDA out of memory")
            self.device = device
            return self

        def eval(self):
            return self

    monkeypatch.setitem(sys.modules, "torch", fake_torch(cuda=True))
    worker.choose_device("auto")
    worker.LOADED["qwen"] = "a model on the GPU"
    assert worker.place(Model()).device == "cpu"
    assert worker.LOADED == {}  # the models leave the GPU together
    assert worker.worker_configuration()["device"] == "cpu"
    # A device that was named is not replaced.
    worker.choose_device("cuda")
    with pytest.raises(RuntimeError, match="out of memory"):
        worker.place(Model())


def test_the_gpu_of_a_mac_gives_way_too_and_its_memory_is_given_back(worker, monkeypatch):
    class Model:
        def to(self, device):
            if device == "mps":
                raise RuntimeError("MPS backend out of memory")
            self.device = device
            return self

        def eval(self):
            return self

    emptied = []
    monkeypatch.setitem(sys.modules, "torch", fake_torch(mps=True, emptied=emptied))
    worker.choose_device("auto")
    assert worker.DEVICE == "mps"
    assert worker.place(Model()).device == "cpu"
    assert emptied == [True]
    # a model dropped for the next one leaves the cache of the GPU too
    worker.free("mps")
    worker.free("cpu")
    assert emptied == [True, True]


def rerank_body(worker, documents):
    """What the matcher sends to /rerank: reranker.ts with the journey and the documents."""
    pinned = worker.RERANKERS["qwen-4b"]
    return {
        "model": "qwen-4b",
        "repository": pinned["repository"],
        "revision": pinned["revision"],
        "maxTokens": 512,
        "instruction": worker.INSTRUCTION,
        "query": "a journey",
        "documents": list(documents),
    }


@pytest.mark.parametrize(
    "changes",
    [
        {"revision": "0000"},
        {"repository": "Qwen/Qwen3-Reranker-0.6B"},
        {"maxTokens": 8192},
        {"instruction": "another task"},
        {"model": "other"},
        {"model": "qwen"},  # an encoder
        {"query": "  "},
        {"query": 5},
        {"query": "a" * 500_001},
        {"documents": []},
        {"documents": ["a"] * 51},
        {"documents": ["a" * 500_001]},
        {"documents": "a text"},
        {"documents": [1]},
    ],
)
def test_a_rerank_request_with_other_settings_or_too_much_text_is_refused(
    worker, monkeypatch, changes
):
    monkeypatch.setattr(worker, "scores", lambda *arguments: pytest.fail("reached the model"))
    with pytest.raises((ValueError, KeyError)):  # both answered with HTTP 400
        worker.rerank({**rerank_body(worker, ["one"]), **changes})


def test_the_worker_tells_where_the_reranker_stops_reading_when_asked(worker, monkeypatch):
    class Tokenizer:
        """One token per word, with its place in the text."""

        def __call__(self, text, add_special_tokens, return_offsets_mapping):
            return {"offset_mapping": [word.span() for word in re.finditer(r"\S+", text)]}

    monkeypatch.setattr(worker, "load", lambda name: (Tokenizer(), None))
    monkeypatch.setattr(worker, "scores", lambda name, query, documents, step: [0.5])
    body = rerank_body(worker, ["one"])
    assert worker.rerank(body) == {"scores": [0.5]}
    assert worker.rerank({**body, "offsets": True}) == {"scores": [0.5], "queryEnd": 9}
    # the end of the last token it reads; JavaScript counts the pill as two characters
    monkeypatch.setattr(worker, "MAX_TOKENS", 3)
    assert worker.query_end("qwen-4b", "a \U0001f48a pill and more") == 9
    assert worker.query_end("qwen-4b", "a pill") == 6


def test_health_tells_what_the_reranker_does_while_it_works(worker, monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(worker.time, "monotonic", lambda: clock[0])
    seen = []

    def scores(name, query, documents, step):
        seen.append(worker.worker_configuration()["work"])  # loading
        clock[0] += 20
        worker.LOADED[name] = "the reranker"
        step(0)
        for done in range(1, len(documents) + 1):
            clock[0] += 5
            step(done)
            clock[0] += 1
            seen.append(worker.worker_configuration()["work"])
        return [0.5] * len(documents)

    monkeypatch.setattr(worker, "scores", scores)
    before = worker.worker_configuration()
    assert (before["work"], before["requests"], before["loaded"]) == (None, 0, [])
    assert worker.rerank(rerank_body(worker, ["one", "two"])) == {"scores": [0.5, 0.5]}
    work = {"task": "rerank", "model": "qwen-4b", "number": 1, "total": 2}
    assert seen == [
        {**work, "loading": True, "done": 0, "seconds": 0.0},
        {**work, "loading": False, "done": 1, "seconds": 26.0},
        {**work, "loading": False, "done": 2, "seconds": 32.0},
    ]
    after = worker.worker_configuration()
    assert (after["work"], after["requests"], after["loaded"]) == (None, 1, ["qwen-4b"])


def test_the_reranker_stops_between_documents_when_its_client_is_gone(worker, monkeypatch):
    scored = []

    def scores(name, query, documents, step):
        step(0)
        for done in range(1, len(documents) + 1):
            scored.append(done)
            step(done)
        return [0.5] * len(documents)

    monkeypatch.setattr(worker, "scores", scores)
    with pytest.raises(worker.ClientGone):
        worker.rerank(rerank_body(worker, ["one", "two", "three"]), lambda: len(scored) == 2)
    assert scored == [1, 2]
    assert not worker.LOCK.locked()
    assert worker.worker_configuration()["work"] is None
    # one that gave up while it waited for another request does not start
    with pytest.raises(worker.ClientGone):
        worker.rerank(rerank_body(worker, ["one"]), lambda: True)
    assert scored == [1, 2]
    # nothing is sent to a client that is gone
    monkeypatch.setattr(worker, "hung_up", lambda connection: True)
    data = json.dumps(rerank_body(worker, ["one"])).encode()
    answered = []
    handler = SimpleNamespace(
        path="/rerank",
        connection=None,
        headers={"Content-Length": str(len(data))},
        rfile=BytesIO(data),
        send_error=lambda *answer: answered.append(answer),
        send_response=answered.append,
    )
    worker.Handler.do_POST(handler)
    assert answered == []


def test_a_closed_connection_is_told_apart_from_a_waiting_client(worker):
    client, server = socket.socketpair()
    with client, server:
        assert worker.hung_up(server) is False  # waits for its answer
        client.close()
        assert worker.hung_up(server) is True
    assert worker.hung_up(server) is True  # closed here too


def test_the_8_bit_reranker_runs_on_llama_cpp_with_the_prompt_of_bf16(worker, monkeypatch):
    class Tokenizer:
        def __call__(self, text, add_special_tokens):
            return {"input_ids": text.split()}

        def decode(self, ids):
            return " ".join(ids)

        def convert_tokens_to_ids(self, token):
            return token

    class Llama:
        """llama.cpp: the last token of the prompt answers yes as often as the prompt says fits."""

        def __init__(self, **options):
            self.options, self.n_tokens, self.evaluated, self.prompt = options, 0, [], []
            llamas.append(self)

        def tokenize(self, text, add_bos):
            return [text.decode()]

        def eval(self, tokens):
            self.evaluated.append(list(tokens))
            self.prompt = self.prompt[: self.n_tokens] + list(tokens)

    llamas, downloads = [], []
    hub = SimpleNamespace(
        hf_hub_download=lambda *args, **options: downloads.append((args, options)) or "q8.gguf",
        snapshot_download=lambda *args, **options: downloads.append((args, options)) or "folder",
    )
    llama_cpp = SimpleNamespace(
        Llama=Llama,
        llama_supports_gpu_offload=lambda: True,
        llama_get_logits_ith=lambda ctx, index: {
            "no": 0.0,
            "yes": float(llamas[-1].prompt.count("fits")),
        },
    )
    monkeypatch.setattr(Llama, "ctx", None, raising=False)
    monkeypatch.setitem(sys.modules, "huggingface_hub", hub)
    monkeypatch.setitem(sys.modules, "llama_cpp", llama_cpp)
    transformers = SimpleNamespace(
        AutoModel=None,
        AutoModelForCausalLM=None,
        AutoTokenizer=SimpleNamespace(from_pretrained=lambda folder: Tokenizer()),
    )
    monkeypatch.setitem(sys.modules, "transformers", transformers)
    # of PyTorch only what frees memory on mps: no tensors on this path
    monkeypatch.setitem(sys.modules, "torch", fake_torch(emptied=[]))
    monkeypatch.setattr(worker, "DEVICE", "mps")
    steps = []
    scores = worker.scores(
        "qwen-4b-q8", "a journey", ["it fits", "it fits and it fits"], steps.append
    )
    assert scores == pytest.approx([1 / (1 + math.exp(-1)), 1 / (1 + math.exp(-2))])
    assert steps == [0, 1, 2]
    # the pinned file, and only the tokenizer of the bf16 repository
    q8, bf16 = worker.RERANKERS["qwen-4b-q8"], worker.RERANKERS["qwen-4b"]
    assert downloads == [
        (
            (bf16["repository"],),
            {
                "revision": bf16["revision"],
                "allow_patterns": worker.TOKENIZER_FILES,
                "local_files_only": True,
            },
        ),
        (
            (q8["repository"], q8["file"]),
            {"revision": q8["revision"], "local_files_only": True},
        ),
    ]
    (llama,) = llamas
    assert llama.options["n_gpu_layers"] == -1  # Metal on a Mac
    # the second prompt is read from where it leaves the first, which llama.cpp kept
    first, second = llama.evaluated
    assert first[0] == worker.RERANK_PREFIX.split()[0]
    assert second[0] == "and" and len(second) < len(first)
    # the processor, when it is named
    worker.LOADED.clear()
    monkeypatch.setattr(worker, "DEVICE", "cpu")
    worker.load("qwen-4b-q8")
    assert llamas[-1].options["n_gpu_layers"] == 0


def test_the_models_and_settings_are_those_of_the_matcher(worker):
    matcher = (ROOT / "matcher/algorithms/ai-summary/src/encoder.ts").read_text(encoding="utf-8")
    assert "../models.json" in matcher  # the catalog the worker reads
    assert f'"{worker.INSTRUCTION}"' in matcher
    assert f"maxTokens: {worker.MAX_TOKENS}," in matcher
    for name, model in worker.MODELS.items():
        assert re.fullmatch(r"[a-z][a-z0-9_]*", name), "the name is part of the index table's"
        assert len(model["revision"]) == 40, f"{name} is not pinned to a commit"
        assert model["pooling"] in ("last-token", "cls")
    assert set(worker.CATALOG["default"]) <= set(worker.MODELS)
    reranker = (ROOT / "matcher/algorithms/ai-summary/src/reranker.ts").read_text(encoding="utf-8")
    assert "../models.json" in reranker and f"maxTokens: {worker.MAX_TOKENS}," in reranker
    for name, model in worker.RERANKERS.items():
        assert len(model["revision"]) == 40, f"{name} is not pinned to a commit"
    contract = (ROOT / "matcher/mcp-server/src/contract.ts").read_text(encoding="utf-8")
    assert f"limit: z.number().int().min(1).max({worker.MAX_DOCUMENTS})." in contract


def test_health_reports_the_loaded_summary_model(worker, monkeypatch):
    monkeypatch.delitem(sys.modules, "summarize", raising=False)
    monkeypatch.delitem(sys.modules, "torch", raising=False)
    assert worker.worker_configuration()["summary"] is None
    model = SimpleNamespace(
        MODEL="gemma-4-E2B-it-qat-q4_0",
        DEVICE="cpu",
        REPOSITORY="pinned-model",
        REVISION="revision",
        LOADED=None,
    )
    monkeypatch.setitem(sys.modules, "summarize", model)
    assert worker.worker_configuration()["summary"]["loaded"] is False
    model.LOADED = (object(), object())
    assert worker.worker_configuration()["summary"] == {
        "model": "gemma-4-E2B-it-qat-q4_0",
        "device": "cpu",
        "repository": "pinned-model",
        "revision": "revision",
        "loaded": True,
    }


def test_summary_endpoint_dispatches_to_gemma_without_changing_the_encoder(worker, monkeypatch):
    seen = []
    generator = SimpleNamespace(
        DEVICE=None,
        summarize=lambda body: seen.append(body) or {"summary": "Generated abstract."},
    )
    monkeypatch.setitem(sys.modules, "summarize", generator)
    data = json.dumps({"text": "Source paper", "source": "full_text"}).encode()
    statuses, headers = [], {}
    handler = SimpleNamespace(
        path="/summarize",
        headers={"Content-Length": str(len(data))},
        rfile=BytesIO(data),
        wfile=BytesIO(),
        send_response=statuses.append,
        send_header=headers.__setitem__,
        end_headers=lambda: None,
    )
    worker.Handler.do_POST(handler)
    assert statuses == [200]
    assert headers["Content-Type"] == "application/json"
    assert json.loads(handler.wfile.getvalue()) == {"summary": "Generated abstract."}
    assert seen == [{"text": "Source paper", "source": "full_text"}]
    assert generator.DEVICE is None


@pytest.mark.parametrize(
    ("path", "flag"), [("/summarize", "--summaries"), ("/encode", "--download")]
)
def test_a_model_that_is_not_downloaded_is_no_invalid_request(worker, monkeypatch, path, flag):
    class NotInTheCache(FileNotFoundError, ValueError):
        """Like huggingface-hub's LocalEntryNotFoundError."""

    assert failed_request(worker, monkeypatch, path, NotInTheCache) == [
        (503, f"Model not downloaded: run scripts/semantic.py with {flag}")
    ]


def test_an_answer_the_model_got_wrong_is_told_apart_from_a_model_that_cannot_run(
    worker, monkeypatch
):
    class NoSummary(RuntimeError):
        """Like the one of scripts/summarize.py."""

    failure = failed_request(worker, monkeypatch, "/summarize", NoSummary, NoSummary)
    assert failure == [(503, "The model wrote no valid summary")]
    # Any other error can hold the text of the request: its message stays here.
    ((code, message),) = failed_request(
        worker, monkeypatch, "/summarize", RuntimeError("PRIVATE_MARKER"), NoSummary
    )
    assert code == 503 and "PRIVATE_MARKER" not in message


def failed_request(worker, monkeypatch, path, error, no_summary=()):
    """What the worker answers when the model behind `path` raises `error`."""

    def fail(body):
        raise error

    generator = SimpleNamespace(summarize=fail, NoSummary=no_summary)
    monkeypatch.setitem(sys.modules, "summarize", generator)
    monkeypatch.setattr(worker, "encode", fail)
    errors = []
    handler = SimpleNamespace(
        path=path,
        headers={"Content-Length": "2"},
        rfile=BytesIO(b"{}"),
        send_error=lambda *answer: errors.append(answer),
    )
    worker.Handler.do_POST(handler)
    return errors


@pytest.fixture
def programs(worker, monkeypatch):
    """Runs `run_application` without starting or stopping anything: the programs it starts are
    recorded, and so are the process groups it stops and the signals it handles."""
    record = SimpleNamespace(started=[], stopped=[], signals={})

    class Program:
        def __init__(self, arguments, **options):
            self.arguments, self.environment = arguments, options["env"]
            self.pid = len(record.started) + 1
            self.running = True
            record.started.append(self)

        def poll(self):
            return None if self.running else 0

        def wait(self, timeout=None):
            if self.arguments[0] == "node" and record.interrupt and self.running:
                raise KeyboardInterrupt  # what the signal handler raises while the job runs
            self.running = False
            return 0

    def stop_group(pid, sent):
        record.stopped.append(pid)
        record.started[pid - 1].running = False

    record.interrupt = False
    # First the two calls that would reach real processes.
    monkeypatch.setattr(worker.os, "killpg", stop_group)
    monkeypatch.setattr(worker.signal, "signal", record.signals.__setitem__)
    monkeypatch.setattr(worker.subprocess, "Popen", Program)
    monkeypatch.setattr(worker, "health", lambda port: worker.worker_configuration())
    monkeypatch.setenv("DATABASE_URL", "postgresql://user@127.0.0.1/database")
    # Of the developer.
    for setting in ("SEMANTIC_MODEL", "SEMANTIC_MODELS", "SEMANTIC_URL", "SUMMARY_PROVIDER"):
        monkeypatch.delenv(setting, raising=False)
    return record


def test_a_new_model_is_an_entry_of_the_catalog(worker, monkeypatch):
    seen = []
    monkeypatch.setattr(worker, "embed", lambda name, texts: seen.append((name, texts)) or [[1.0]])
    monkeypatch.setitem(
        worker.MODELS,
        "other",
        {
            "repository": "an/encoder",
            "revision": "0" * 40,
            "pooling": "cls",
            "dimensions": 768,
            "query": "query: {text}",
        },
    )
    assert worker.encode(body(worker, "other", "query", ["a {brace}"])) == {"vectors": [[1.0]]}
    assert worker.encode(body(worker, "other", "document", ["a text"])) == {"vectors": [[1.0]]}
    assert seen == [("other", ["query: a {brace}"]), ("other", ["a text"])]
    assert worker.worker_configuration()["models"]["other"] == ["an/encoder", "0" * 40]


def test_a_command_starts_an_encoder_of_its_own_next_to_a_running_one(
    worker, programs, monkeypatch
):
    with socket.socket() as running:  # the encoder of another command, on the configured port
        running.bind(("127.0.0.1", 0))
        taken = running.getsockname()[1]
        monkeypatch.setenv("SEMANTIC_URL", f"http://127.0.0.1:{taken}")
        assert worker.run_application("index", 8765) == 0
    encoder, indexer = programs.started
    assert encoder.arguments[:5] == ["uv", "run", "--locked", "scripts/semantic.py", "--prepare"]
    # The encoder chooses its device; the health of the test names none, and it counts as ready.
    assert encoder.arguments[encoder.arguments.index("--device") + 1] == "auto"
    port = int(encoder.arguments[encoder.arguments.index("--port") + 1])
    assert port != taken
    assert indexer.arguments == ["node", "src/main.ts", "ai_summary"]
    assert indexer.environment["SEMANTIC_URL"] == f"http://127.0.0.1:{port}"
    assert indexer.environment["SEMANTIC_MODELS"] == "qwen,bge"
    assert programs.stopped == [encoder.pid]  # the job had ended, its encoder ends with it


def test_a_signal_or_a_closed_terminal_stops_what_the_command_started(worker, programs):
    programs.interrupt = True
    with pytest.raises(KeyboardInterrupt):
        worker.run_application("index", 8765)
    assert sorted(programs.stopped) == [1, 2]
    assert set(programs.signals) == {signal.SIGTERM, signal.SIGHUP}
    for handler in programs.signals.values():
        with pytest.raises(KeyboardInterrupt):
            handler(signal.SIGHUP, None)


@pytest.mark.parametrize("command", ["start", "debug"])
def test_a_command_ends_when_its_encoder_ends(worker, programs, monkeypatch, command):
    def encoder_ends(seconds):  # crashed or killed while the command waits
        programs.started[0].running = False

    monkeypatch.setattr(worker.time, "sleep", encoder_ends)
    with pytest.raises(RuntimeError, match="encoder ended"):
        worker.run_application(command, 8765)
    others = [program.pid for program in programs.started[1:]]
    assert sorted(programs.stopped) == others  # the MCP server, and the debug UI


@pytest.mark.parametrize(
    ("command", "provider", "loaded"),
    [
        ("start", None, True),
        ("debug", "local", True),
        ("index", None, False),  # the index needs only the encoders
        ("start", "gemini", False),  # the Gemini API writes the summaries
        ("start", "none", False),
        ("debug", "none", False),  # no summaries, no summary model in memory
    ],
)
def test_gemma_is_loaded_only_where_it_writes_the_summaries(
    worker, programs, monkeypatch, command, provider, loaded
):
    if provider:
        monkeypatch.setenv("SUMMARY_PROVIDER", provider)
    # The command waits for its programs: let the first one end.
    monkeypatch.setattr(
        worker.time, "sleep", lambda seconds: setattr(programs.started[1], "running", False)
    )
    assert worker.run_application(command, 8765) == 0
    assert ("--summaries" in programs.started[0].arguments) is loaded


def test_windows_gets_a_reason_and_nothing_starts(worker, programs, monkeypatch):
    monkeypatch.delattr(worker.os, "killpg")  # Windows has no process groups
    with pytest.raises(RuntimeError, match="Linux, macOS or WSL"):
        worker.run_application("index", 8765)
    assert programs.started == []
