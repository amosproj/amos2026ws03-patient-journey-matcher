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
"""Local embedding worker. Run with uv run scripts/semantic.py [--download].

Only fixed, pinned models are accepted. Request texts are kept in memory.
"""

import argparse
import contextlib
import gc
import json
import os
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

MODELS = {
    "qwen": ("Qwen/Qwen3-Embedding-0.6B", "97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3"),
    "bge": ("BAAI/bge-m3", "5617a9f61b028005a4858fdac845db406aefb181"),
}
# What a model needs of its repository: the configuration, the weights and the tokenizer.
FILES = [
    "config.json",
    "model.safetensors",
    "pytorch_model.bin",
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "vocab.json",
    "merges.txt",
    "sentencepiece.bpe.model",
]
POOLING = {"qwen": "last-token", "bge": "cls"}
MAX_TOKENS = 512
INSTRUCTION = (
    "Given a patient's current medical situation and history, "
    "retrieve resources relevant to the current situation."
)
LOCK = threading.Lock()
LOADED = {}
DEVICE = "cpu"


def load(name, download=False):
    """The tokenizer and the model `name`; only one model is kept in memory."""
    from huggingface_hub import snapshot_download
    from transformers import AutoModel, AutoTokenizer

    if name not in LOADED:
        LOADED.clear()
        gc.collect()
        repository, revision = MODELS[name]
        # Loaded from the folder of the pinned revision. Given the name of the repository,
        # transformers asks the hub about the model at every start, also with all files here.
        folder = snapshot_download(
            repository,
            revision=revision,
            allow_patterns=FILES,
            local_files_only=not download,
        )
        tokenizer = AutoTokenizer.from_pretrained(folder)
        model = AutoModel.from_pretrained(folder, attn_implementation="sdpa")
        LOADED[name] = (tokenizer, model.to(DEVICE).eval())
    return LOADED[name]


def embed(name, texts):
    """One vector of length 1 per text: of its last token for Qwen, of its first for BGE-M3."""
    import torch

    tokenizer, model = load(name)
    position = -1 if POOLING[name] == "last-token" else 0
    vectors = []
    with torch.inference_mode():
        # One text at a time: without padding, the last position is the last token.
        for text in texts:
            tokens = tokenizer(text, truncation=True, max_length=MAX_TOKENS, return_tensors="pt")
            states = model(**tokens.to(DEVICE)).last_hidden_state[0]
            vectors.append(torch.nn.functional.normalize(states[position], dim=0).tolist())
    return vectors


def encode(body):
    name = body["model"]
    repository, revision = MODELS[name]
    texts = body["texts"]
    if (
        body.get("device") != DEVICE
        or body.get("repository") != repository
        or body.get("revision") != revision
        or body.get("maxTokens") != MAX_TOKENS
        or body.get("dimensions") != 1024
        or body.get("template") != 1
        or body.get("attention") != "sdpa"
        or body.get("instruction") != INSTRUCTION
        or body.get("pooling") != POOLING[name]
        or body.get("mode") not in ("query", "document")
        or not isinstance(texts, list)
        or not 1 <= len(texts) <= 4
        or not all(isinstance(text, str) and len(text) <= 500_000 for text in texts)
    ):
        raise ValueError("Invalid encoder request")
    if name == "qwen" and body["mode"] == "query":
        texts = [f"Instruct: {INSTRUCTION}\nQuery: {text}" for text in texts]
    with LOCK:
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
        if self.path not in ("/encode", "/summarize"):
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
            else:
                answer = encode(body)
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
    return {
        "service": "patient-journey-semantic",
        "device": DEVICE,
        "max_tokens": MAX_TOKENS,
        "attention": "sdpa",
        "models": {name: list(value) for name, value in MODELS.items()},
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
    """Whether the matcher asks this worker for its summaries, not the Gemini API."""
    return (environment.get("SUMMARY_PROVIDER") or "local") == "local"


def run_application(command, ui_port):
    # Windows has no process groups: the programs started here could not be stopped.
    if not hasattr(os, "killpg"):
        raise RuntimeError("The AI commands need Linux, macOS or WSL.")
    root = Path(__file__).resolve().parent.parent
    environment = dict(os.environ)
    environment.pop("VIRTUAL_ENV", None)
    environment["SEMANTIC_DEVICE"] = DEVICE
    environment["SEMANTIC_MODEL"] = environment.get("SEMANTIC_MODEL") or "qwen"
    environment["SEMANTIC_MODELS"] = environment.get("SEMANTIC_MODELS") or "qwen,bge"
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
                # Gemma only where it writes the summaries: not for the index, not beside Gemini.
                *(["--summaries"] if command != "index" and local_summaries(environment) else []),
                "--device",
                DEVICE,
                "--port",
                str(port),
            ],
            root,
        )
        while True:
            status = health(port)
            if status and all(
                status.get(key) == value
                for key, value in worker_configuration().items()
                if key != "summary"
            ):
                break
            if worker.poll() is not None:
                raise RuntimeError("The local encoder could not start. See its output above.")
            time.sleep(0.2)
        environment["SEMANTIC_URL"] = f"http://127.0.0.1:{port}"
        print(f"Encoder ready at {environment['SEMANTIC_URL']} ({DEVICE}).", flush=True)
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
    global DEVICE
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--download", action="store_true", help="Download both pinned models and exit"
    )
    parser.add_argument(
        "--device",
        choices=["cpu", "mps"],
        default=os.environ.get("SEMANTIC_DEVICE") or "cpu",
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
    DEVICE = args.device
    if args.run:
        return run_application(args.run, args.ui_port)
    if args.download or args.prepare:
        for name in MODELS:
            try:
                load(name)
            except OSError:
                load(name, download=True)
        if args.download:
            return 0
    if args.summaries:
        import summarize

        # Preparing weights must not keep an unused retrieval model beside Gemma in RAM.
        LOADED.clear()
        gc.collect()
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
