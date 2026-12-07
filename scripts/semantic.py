# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "huggingface-hub==0.36.2",
#   "llama-cpp-python==0.3.38",
#   "torch==2.9.1",
#   "transformers==4.57.3",
# ]
#
# # The default build for Linux on x86-64 brings NVIDIA's libraries, which are not open source.
# # PyPI has llama.cpp's bindings only as source; their project's index has built ones.
# [tool.uv.sources]
# torch = [
#   { index = "pytorch-cpu", marker = "sys_platform == 'linux' and platform_machine == 'x86_64'" },
# ]
# llama-cpp-python = { index = "llama-cpp" }
#
# [[tool.uv.index]]
# name = "pytorch-cpu"
# url = "https://download.pytorch.org/whl/cpu"
# explicit = true
#
# [[tool.uv.index]]
# name = "llama-cpp"
# url = "https://abetlen.github.io/llama-cpp-python/whl/cpu"
# explicit = true
# ///
"""Local worker for embeddings, reranking and summaries: uv run scripts/semantic.py [--download].

Only the pinned models of the catalog are accepted. Request texts are kept in memory.
"""

import argparse
import contextlib
import gc
import json
import math
import os
import select
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

CATALOGS = json.loads(
    (Path(__file__).resolve().parents[1] / "matcher/algorithms/ai-summary/models.json").read_text()
)
CATALOG = CATALOGS["encoders"]
MODELS = CATALOG["models"]
"""The encoders, shared with the matcher: a new one is an entry there."""
RERANKERS = CATALOGS["rerankers"]["models"]
"""The rerankers, shared with the matcher like the encoders."""
# What a model needs of its repository: the configuration, the weights and the tokenizer.
FILES = [
    "config.json",
    "model.safetensors",
    "model-*.safetensors",
    "model.safetensors.index.json",
    "pytorch_model.bin",
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "vocab.json",
    "merges.txt",
    "sentencepiece.bpe.model",
]
TOKENIZER_FILES = [
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "vocab.json",
    "merges.txt",
]
"""What a GGUF reranker needs of the repository of its tokenizer."""
MAX_TOKENS = 512
INSTRUCTION = (
    "Given a patient's current medical situation and history, "
    "retrieve resources relevant to the current situation."
)
MAX_TEXTS = 16
"""Texts in one request: with CUDA they run through the model in one pass."""
MAX_DOCUMENTS = 50
"""Documents in one rerank request: the most results match_journey returns."""
# prompt of the model card; score = P(yes)
RERANK_PREFIX = (
    "<|im_start|>system\nJudge whether the Document meets the requirements based on the Query "
    'and the Instruct provided. Note that the answer can only be "yes" or "no".<|im_end|>\n'
    "<|im_start|>user\n"
)
RERANK_SUFFIX = "<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"
LOCK = threading.Lock()
LOADED = {}
WORK = {}
"""The model work that holds LOCK, for /health, which answers beside it."""
REQUESTS = 0
"""Model requests that got LOCK since the start; the number of each is in WORK."""
DEVICES = ("auto", "cpu", "mps", "cuda")
DEVICE = "auto"
"""Where the encoders run. `auto` becomes `cuda`, `mps` or `cpu` when the worker starts."""
AUTOMATIC = False
"""DEVICE was chosen here, not named: a GPU that cannot take a model gives way to the processor."""


def choose_device(requested):
    """Sets DEVICE: `requested`, or for `auto` an NVIDIA GPU, else a Mac's (mps), else the cpu."""
    global DEVICE, AUTOMATIC
    AUTOMATIC = requested == "auto"
    if AUTOMATIC:
        import torch

        requested = (
            "cuda"
            if torch.cuda.is_available()
            else "mps"
            if torch.backends.mps.is_available()
            else "cpu"
        )
    DEVICE = requested


def free(device):
    """Gives back the memory of the models that were dropped; MPS keeps it cached otherwise."""
    gc.collect()
    if device == "mps":
        import torch

        torch.mps.empty_cache()


def place(model):
    """The model on DEVICE. A GPU that was chosen automatically and cannot take it, such as a
    full one, gives way to the processor for every model; /health then names the processor."""
    global DEVICE
    try:
        return model.to(DEVICE).eval()
    except RuntimeError:
        if not AUTOMATIC or DEVICE == "cpu":
            raise
        print(f"{DEVICE} cannot take the model: the encoders run on cpu.", flush=True)
        LOADED.clear()
        gpu, DEVICE = DEVICE, "cpu"
        model = model.to(DEVICE).eval()
        free(gpu)
        return model


class GgufReranker:
    """A GGUF reranker run by llama.cpp; it keeps the start that the prompts share."""

    def __init__(self, llm):
        self.llm = llm
        self.past = []

    def p_yes(self, ids, yes, no):
        """P(yes) after the prompt `ids`: the softmax of the logits of `no` and `yes`."""
        import llama_cpp

        shared = 0
        while shared < min(len(ids) - 1, len(self.past)) and ids[shared] == self.past[shared]:
            shared += 1
        self.past = []  # until llama.cpp holds the new prompt
        self.llm.n_tokens = shared
        self.llm.eval(ids[shared:])
        self.past = ids
        row = llama_cpp.llama_get_logits_ith(self.llm.ctx, -1)
        return 1 / (1 + math.exp(row[no] - row[yes]))


def load_gguf(entry, download):
    """The tokenizer and llama.cpp model of a GGUF reranker, on the GPU unless cpu is named."""
    from huggingface_hub import hf_hub_download, snapshot_download
    from llama_cpp import Llama, llama_supports_gpu_offload
    from transformers import AutoTokenizer

    source = RERANKERS[entry["tokenizer"]]
    folder = snapshot_download(
        source["repository"],
        revision=source["revision"],
        allow_patterns=TOKENIZER_FILES,
        local_files_only=not download,
    )
    tokenizer = AutoTokenizer.from_pretrained(folder)
    path = hf_hub_download(
        entry["repository"],
        entry["file"],
        revision=entry["revision"],
        local_files_only=not download,
    )

    def read(gpu):
        return Llama(
            model_path=path,
            n_ctx=4096,  # a prompt is at most two cuts of MAX_TOKENS and the template
            n_batch=2048,
            n_ubatch=512,
            n_gpu_layers=-1 if gpu else 0,
            logits_all=False,
            verbose=False,
        )

    gpu = DEVICE != "cpu" and llama_supports_gpu_offload()
    try:
        llm = read(gpu)
    except (ValueError, RuntimeError):  # what llama.cpp raises, also for a GPU that is full
        if not gpu or not AUTOMATIC:
            raise
        print("The GPU cannot take the reranker: it runs on cpu.", flush=True)
        llm = read(False)
    # P(yes) reads the logits of these two tokens: the file must have the tokenizer's
    for word in ("yes", "no"):
        if llm.tokenize(word.encode(), add_bos=False) != [tokenizer.convert_tokens_to_ids(word)]:
            raise RuntimeError(f"The GGUF reranker splits {word!r} unlike its tokenizer")
    return tokenizer, GgufReranker(llm)


def load(name, download=False):
    """The tokenizer and the model `name`, an encoder or a reranker. An NVIDIA GPU keeps every
    model it loaded; elsewhere only one model is kept in memory."""
    from huggingface_hub import snapshot_download
    from transformers import AutoModel, AutoModelForCausalLM, AutoTokenizer

    if name not in LOADED:
        if DEVICE != "cuda":
            LOADED.clear()
            free(DEVICE)
        entry = MODELS.get(name) or RERANKERS[name]
        if "file" in entry:
            LOADED[name] = load_gguf(entry, download)
            return LOADED[name]
        # Loaded from the folder of the pinned revision. Given the name of the repository,
        # transformers asks the hub about the model at every start, also with all files here.
        folder = snapshot_download(
            entry["repository"],
            revision=entry["revision"],
            allow_patterns=FILES,
            local_files_only=not download,
        )
        tokenizer = AutoTokenizer.from_pretrained(folder)
        if name in MODELS:
            tokenizer.padding_side = "right"  # embed() finds the last token of a text by its length
            model = place(AutoModel.from_pretrained(folder, attn_implementation="sdpa"))
        else:
            import torch

            tokenizer.padding_side = "left"  # scores() reads the last position
            model = place(
                AutoModelForCausalLM.from_pretrained(
                    folder, dtype=torch.bfloat16, attn_implementation="sdpa"
                )
            )
        LOADED[name] = (tokenizer, model)
    return LOADED[name]


def embed(name, texts):
    """One vector of length 1 per text: of its last token (`last-token`, Qwen) or of its first
    (`cls`, BGE-M3), as the catalog says the model was trained."""
    import torch

    tokenizer, model = load(name)
    # CUDA takes all texts in one pass, the shorter ones padded at their end: the model does not
    # look at the padding, so a text gets the vector it gets alone, but for rounding. A processor
    # is faster with one text at a time.
    size = len(texts) if DEVICE == "cuda" else 1
    vectors = []
    with torch.inference_mode():
        for start in range(0, len(texts), size):
            tokens = tokenizer(
                texts[start : start + size],
                truncation=True,
                max_length=MAX_TOKENS,
                padding=True,
                return_tensors="pt",
            ).to(DEVICE)
            states = model(**tokens).last_hidden_state
            if MODELS[name]["pooling"] == "last-token":
                last = tokens["attention_mask"].sum(1) - 1
                pooled = states[torch.arange(len(last), device=last.device), last]
            else:
                pooled = states[:, 0]
            vectors += torch.nn.functional.normalize(pooled, dim=1).tolist()
    return vectors


def scores(name, query, documents, step=lambda done: None):
    """P(yes) of reranker `name` per document, both cut to MAX_TOKENS. `step` gets the documents
    done, 0 once loaded, and can stop the work by raising."""
    tokenizer, model = load(name)
    step(0)

    def ids(text):
        return tokenizer(text, add_special_tokens=False)["input_ids"]

    query = tokenizer.decode(ids(query)[:MAX_TOKENS])
    prefix, suffix = ids(RERANK_PREFIX), ids(RERANK_SUFFIX)
    inputs = [
        prefix
        + ids(
            f"<Instruct>: {INSTRUCTION}\n<Query>: {query}\n"
            f"<Document>: {tokenizer.decode(ids(document)[:MAX_TOKENS])}"
        )
        + suffix
        for document in documents
    ]
    yes, no = tokenizer.convert_tokens_to_ids("yes"), tokenizer.convert_tokens_to_ids("no")
    if isinstance(model, GgufReranker):
        result = []
        for prompt in inputs:
            result.append(model.p_yes(prompt, yes, no))
            step(len(result))
        return result
    import torch

    size = len(inputs) if DEVICE == "cuda" else 1  # as in embed()
    result = []
    with torch.inference_mode():
        for start in range(0, len(inputs), size):
            # MPS keeps memory per input length: pad to few lengths
            tokens = tokenizer.pad(
                {"input_ids": inputs[start : start + size]},
                padding=True,
                pad_to_multiple_of=128 if DEVICE == "mps" else None,
                return_tensors="pt",
            ).to(DEVICE)
            # last position only: all logits take ~300 MB per 1,000 tokens
            logits = model(**tokens, logits_to_keep=1).logits[:, -1, [no, yes]].float()
            result += torch.softmax(logits, dim=1)[:, 1].tolist()
            step(len(result))
    return result


class ClientGone(Exception):
    """The client closed its connection: no one waits for the answer."""


def hung_up(connection):
    """Whether the client hung up: it sends nothing while it waits, so readable means closed."""
    try:
        readable, _, _ = select.select([connection], [], [], 0)
        return bool(readable) and connection.recv(1, socket.MSG_PEEK) == b""
    except (OSError, ValueError):
        return True


@contextlib.contextmanager
def working(task, name, total):
    """LOCK for the model work of one request, which /health reports while it runs."""
    global REQUESTS
    with LOCK:
        REQUESTS += 1
        now = time.monotonic()
        WORK.update(
            task=task,
            model=name,
            number=REQUESTS,
            done=0,
            total=total,
            started=now,
            moved=None,
            laps=[],
        )
        try:
            yield
        finally:
            WORK.clear()


def work_state():
    """WORK as /health shows it: its times in seconds, which a page on another clock can use."""
    work = dict(WORK)
    if not work:
        return None
    now, laps, moved = time.monotonic(), work["laps"], work["moved"]
    return {
        "task": work["task"],
        "model": work["model"],
        "number": work["number"],
        "loading": work["model"] not in LOADED,
        "done": work["done"],
        "total": work["total"],
        "seconds": round(now - work["started"], 2),
        # pace of the last documents (it changes when the system swaps), time on the current one
        "per_document": round(sum(laps) / len(laps), 3) if laps else None,
        "step_seconds": round(now - moved, 2) if moved is not None else None,
    }


def rerank(body, gone=lambda: False):
    name = body["model"]
    model = RERANKERS[name]
    query = body["query"]
    documents = body["documents"]
    if (
        body.get("repository") != model["repository"]
        or body.get("revision") != model["revision"]
        or body.get("maxTokens") != MAX_TOKENS
        or body.get("instruction") != INSTRUCTION
        or not isinstance(query, str)
        or not query.strip()
        or len(query) > 500_000
        or not isinstance(documents, list)
        or not 1 <= len(documents) <= MAX_DOCUMENTS
        or not all(isinstance(text, str) and len(text) <= 500_000 for text in documents)
    ):
        raise ValueError("Invalid rerank request")

    def step(done):
        now = time.monotonic()
        if WORK["moved"] is not None and done > WORK["done"]:
            lap = (now - WORK["moved"]) / (done - WORK["done"])
            WORK["laps"] = [*WORK["laps"][-4:], lap]
        WORK.update(done=done, moved=now)
        # on cuda all documents go in one pass: only before it
        if done < len(documents) and gone():
            raise ClientGone

    with working("rerank", name, len(documents)):
        if gone():  # it waited for LOCK
            raise ClientGone
        return {"scores": scores(name, query, documents, step)}


def encode(body):
    name = body["model"]
    model = MODELS[name]
    texts = body["texts"]
    if (
        body.get("repository") != model["repository"]
        or body.get("revision") != model["revision"]
        or body.get("maxTokens") != MAX_TOKENS
        or body.get("dimensions") != model["dimensions"]
        or body.get("template") != 1
        or body.get("attention") != "sdpa"
        or body.get("instruction") != INSTRUCTION
        or body.get("pooling") != model["pooling"]
        or body.get("mode") not in ("query", "document")
        or not isinstance(texts, list)
        or not 1 <= len(texts) <= MAX_TEXTS
        or not all(isinstance(text, str) and len(text) <= 500_000 for text in texts)
    ):
        raise ValueError("Invalid encoder request")
    # A query in the form the model was trained on, such as Qwen's with the task before it.
    if body["mode"] == "query" and "query" in model:
        texts = [model["query"].format(instruction=INSTRUCTION, text=text) for text in texts]
    with working("encode", name, len(texts)):
        if body.get("offsets") is True:
            if body["mode"] != "document" or len(texts) != 1:
                raise ValueError("Offsets require one document")
            tokenizer, _ = load(name)
            if not tokenizer.is_fast:
                return {"visibleEnd": None}
            tokens = tokenizer(texts[0], truncation=True, max_length=MAX_TOKENS,
                               return_offsets_mapping=True)
            end = max((end for _, end in tokens["offset_mapping"]), default=0)
            # The dashboard works in JavaScript UTF-16 offsets.
            return {"visibleEnd": len(texts[0][:end].encode("utf-16-le")) // 2}
        return {"vectors": embed(name, texts)}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.path != "/health":
            self.send_error(404)
            return
        data = json.dumps(worker_configuration()).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.path not in ("/encode", "/rerank", "/summarize"):
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= (12_000_000 if self.path == "/summarize" else 4_000_000):
                raise ValueError("Invalid body length")
            body = json.loads(self.rfile.read(length))
            if self.path == "/summarize":
                import summarize

                try:
                    answer = summarize.summarize(body)
                except summarize.NoSummary:
                    self.send_error(503, "The model wrote no valid summary")
                    return
            elif self.path == "/rerank":
                answer = rerank(body, lambda: hung_up(self.connection))
            else:
                answer = encode(body)
        except ClientGone:
            return
        except FileNotFoundError:
            # Before ValueError: huggingface-hub's error for a file it has not downloaded is both.
            flag = "--summaries" if self.path == "/summarize" else "--download"
            self.send_error(503, f"Model not downloaded: run scripts/semantic.py with {flag}")
            return
        except (KeyError, ValueError, TypeError):
            self.send_error(400, "Invalid encoder request")
            return
        except TimeoutError:
            self.send_error(504, "Local model request timed out")
            return
        except Exception:  # noqa: BLE001 — keep model errors containing patient text private
            # Model errors can contain input text, so return only a fixed message.
            self.send_error(
                503,
                "Local model unavailable. Check cached models and device configuration.",
            )
            return
        data = json.dumps(answer).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        with contextlib.suppress(BrokenPipeError, ConnectionResetError):
            self.wfile.write(data)


def worker_configuration():
    summary = sys.modules.get("summarize")
    torch = sys.modules.get("torch")
    return {
        "service": "patient-journey-semantic",
        # The device in use, and its name if it is a GPU: what shows that the GPU does the work.
        "device": DEVICE,
        "gpu": torch.cuda.get_device_name(0) if torch and DEVICE == "cuda" else None,
        "max_tokens": MAX_TOKENS,
        "attention": "sdpa",
        "models": {name: [m["repository"], m["revision"]] for name, m in MODELS.items()},
        "rerankers": {name: [m["repository"], m["revision"]] for name, m in RERANKERS.items()},
        "loaded": list(LOADED),
        "requests": REQUESTS,
        "work": work_state(),
        "summary": {
            "model": summary.MODEL,
            "repository": summary.REPOSITORY,
            "revision": summary.REVISION,
            "device": summary.DEVICE,
            "loaded": summary.LOADED is not None,
        }
        if summary
        else None,
    }


LOCAL = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def health(port):
    try:
        with LOCAL.open(f"http://127.0.0.1:{port}/health", timeout=0.5) as response:
            return json.load(response)
    except (OSError, ValueError, urllib.error.URLError):
        return None


def available_port(preferred):
    with socket.socket() as connection:
        try:
            connection.bind(("127.0.0.1", preferred))
        except OSError:
            connection.bind(("127.0.0.1", 0))
        return connection.getsockname()[1]


def stop(child):
    if child.poll() is None:
        try:
            os.killpg(child.pid, signal.SIGTERM)
        except ProcessLookupError:
            return
        try:
            child.wait(timeout=10)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait()


def interrupt(*_):
    raise KeyboardInterrupt


def local_summaries(environment):
    """Whether the matcher asks this worker for its summaries: not with the Gemini API or `none`."""
    return (environment.get("SUMMARY_PROVIDER") or "local") == "local"


def run_application(command, ui_port, device="auto"):
    # Windows has no process groups: the programs started here could not be stopped.
    if not hasattr(os, "killpg"):
        raise RuntimeError("The AI commands need Linux, macOS or WSL.")
    root = Path(__file__).resolve().parent.parent
    environment = dict(os.environ)
    environment.pop("VIRTUAL_ENV", None)
    models = environment.get("SEMANTIC_MODELS") or ",".join(CATALOG["default"])
    environment["SEMANTIC_MODEL"] = environment.get("SEMANTIC_MODEL") or models.split(",")[0]
    environment["SEMANTIC_MODELS"] = models
    if not environment.get("DATABASE_URL"):
        raise ValueError(
            "DATABASE_URL is required. Run this through make debug-ai or make index-ai."
        )
    endpoint = urlsplit(environment.get("SEMANTIC_URL") or "http://127.0.0.1:8766")
    if endpoint.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise ValueError("SEMANTIC_URL must use a loopback host")
    port = endpoint.port or 8766
    for stopping in (signal.SIGTERM, signal.SIGHUP):  # SIGHUP: the terminal was closed
        signal.signal(stopping, interrupt)
    with contextlib.ExitStack() as cleanup:

        def launch(arguments, directory):
            child = subprocess.Popen(
                arguments,
                cwd=directory,
                env=environment,
                start_new_session=True,
            )
            cleanup.callback(stop, child)
            return child

        # An encoder of its own, also next to one that runs: the command that started that one
        # stops it when it ends.
        port = available_port(port)
        print(
            "Preparing the local encoders. Missing weights will be downloaded.",
            flush=True,
        )
        worker = launch(
            [
                "uv",
                "run",
                "--locked",
                "scripts/semantic.py",
                "--prepare",
                # Only matching commands with the local summary provider need Gemma.
                *(["--summaries"] if command != "index" and local_summaries(environment) else []),
                "--device",
                device,
                "--port",
                str(port),
            ],
            root,
        )
        expected = worker_configuration()
        while True:
            status = health(port)
            # The worker chooses its device and loads Gemma itself; the rest is this version's.
            if status and all(
                status.get(key) == expected[key]
                for key in ("service", "max_tokens", "attention", "models", "rerankers")
            ):
                break
            if worker.poll() is not None:
                raise RuntimeError("The local encoder could not start. See its output above.")
            time.sleep(0.2)
        environment["SEMANTIC_URL"] = f"http://127.0.0.1:{port}"
        device = status.get("gpu") or status.get("device")
        print(f"Encoder ready at {environment['SEMANTIC_URL']} ({device}).", flush=True)
        if command == "index":
            return launch(
                ["node", "src/main.ts", "ai_summary"],
                root / "matcher/indexer",
            ).wait()

        def wait(*programs):
            # Until one of them ends, also the encoder: without it the AI approach answers
            # degraded, and a service that waited only for the server would never restart.
            while worker.poll() is None and all(program.poll() is None for program in programs):
                time.sleep(0.2)
            if worker.poll() is not None:
                raise RuntimeError("The local encoder ended. See its output above.")
            return next((code for code in (p.poll() for p in programs) if code), 0)

        environment["MCP_PORT"] = str(available_port(int(environment.get("MCP_PORT") or 3000)))
        server = launch(["node", "src/main.ts"], root / "matcher/mcp-server")
        if command == "start":
            return wait(server)
        gui_port = available_port(ui_port)
        gui = launch(
            [
                str(root / "crawler/.venv/bin/python"),
                "../debug/server.py",
                "--port",
                str(gui_port),
            ],
            root / "crawler",
        )
        print(f"Open http://127.0.0.1:{gui_port} and choose Matcher.", flush=True)
        print("Ctrl+C stops the services started by this command.", flush=True)
        return wait(gui, server)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--download", action="store_true", help="Download the pinned models and exit"
    )
    parser.add_argument(
        "--device",
        default=os.environ.get("SEMANTIC_DEVICE") or "auto",
        help="auto (an NVIDIA GPU, else the GPU of a Mac, else the processor), cpu, mps or cuda",
    )
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument(
        "--run",
        choices=["debug", "index", "start"],
        help="Manage the encoder and application together",
    )
    parser.add_argument("--ui-port", type=int, default=8765)
    parser.add_argument("--prepare", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument(
        "--summaries", action="store_true", help="Prepare Gemma for abstract generation"
    )
    args = parser.parse_args()
    if args.device not in DEVICES:  # argparse does not check a default, here SEMANTIC_DEVICE
        parser.error(f"the device must be one of: {', '.join(DEVICES)}")
    if args.run:
        return run_application(args.run, args.ui_port, args.device)
    choose_device(args.device)
    if args.download or args.prepare:
        # The models in use, as the matcher's programs are told; without that, the default ones.
        # reranker only with RERANK_MODEL
        reranker = os.environ.get("RERANK_MODEL")
        if reranker and reranker not in RERANKERS:
            raise ValueError(f"RERANK_MODEL must name a model of: {', '.join(RERANKERS)}")
        for name in [
            *(os.environ.get("SEMANTIC_MODELS") or ",".join(CATALOG["default"])).split(","),
            *([reranker] if reranker else []),
        ]:
            if name not in MODELS and name != reranker:
                raise ValueError(f"SEMANTIC_MODELS must name models of: {', '.join(MODELS)}")
            try:
                load(name)
            except OSError:
                load(name, download=True)
        if args.download:
            return 0
    if args.summaries:
        import summarize

        # Preparing weights must not keep an unused retrieval model beside Gemma in RAM.
        if DEVICE != "cuda":
            LOADED.clear()
            free(DEVICE)
        try:
            summarize.load()
        except OSError:
            summarize.load(download=True)
        print(f"Gemma ready: {summarize.REPOSITORY} ({summarize.DEVICE}).", flush=True)
    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError, RuntimeError) as error:
        raise SystemExit(str(error)) from None
