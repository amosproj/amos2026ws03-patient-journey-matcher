"""Index screen dispatch uses the selected technique even when both encoders are enabled, the
Index › AI screen starts and stops the local encoder, and the Reranked screen runs its matches."""

import asyncio
import importlib.util
import signal
import socket
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

ROOT = Path(__file__).resolve().parents[2]
HEALTH = {"service": "patient-journey-semantic", "device": "cpu"}
PARTS = ("common", "db_view", "encoder", "indexing", "info", "matching", "runs")


def part(name):
    """A module of the server the fixture loaded; its functions look up names there."""
    return sys.modules[name]


@pytest.fixture
def module(monkeypatch):
    for name in PARTS:  # fresh modules, so no state of one test reaches the next
        monkeypatch.delitem(sys.modules, name, raising=False)
    spec = importlib.util.spec_from_file_location(
        "debug_index_test_server", ROOT / "debug/server.py"
    )
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, module)
    spec.loader.exec_module(module)
    for setting in ("SEMANTIC_URL", "SEMANTIC_DEVICE", "SUMMARY_PROVIDER"):  # of the developer
        monkeypatch.delenv(setting, raising=False)
    return module


@pytest.fixture
def server(module, monkeypatch):
    monkeypatch.setattr(
        part("indexing"),
        "matcher_environment",
        lambda: {"SEMANTIC_MODEL": "qwen", "SEMANTIC_MODELS": "qwen,bge"},
    )
    monkeypatch.setattr(part("encoder"), "encoder_health", lambda url: HEALTH)
    return module


@pytest.mark.parametrize(
    ("technique", "arguments", "models"),
    [
        ("keyword", ["keyword"], "qwen,bge"),
        ("qwen", ["ai_summary"], "qwen"),
        ("bge", ["ai_summary"], "bge"),
        ("semantic", ["ai_summary"], "qwen,bge"),
    ],
)
def test_selected_index_process(server, monkeypatch, technique, arguments, models):
    thread = Mock()
    monkeypatch.setattr(server.threading, "Thread", thread)
    run = server.start_indexer(technique)
    environment = thread.call_args.kwargs["args"][1]
    process = Mock(return_value=SimpleNamespace(stdout=[], wait=lambda: 0))
    monkeypatch.setattr(part("indexing").subprocess, "Popen", process)
    part("indexing").run_indexer(run, environment)
    assert process.call_args.args[0] == ["node", "src/main.ts", *arguments]
    assert process.call_args.kwargs["env"]["SEMANTIC_MODELS"] == models
    assert run.status == "finished"


def test_unknown_index_selection_is_refused(server):
    with pytest.raises(ValueError, match="Choose"):
        server.start_indexer("unknown")


@pytest.mark.parametrize("technique", ["qwen", "bge", "semantic"])
def test_semantic_overview_uses_only_selected_models(server, monkeypatch, technique):
    profiles = [
        {"model": "qwen", "table": "ai_summary.qwen_fixture"},
        {"model": "bge", "table": "ai_summary.bge_fixture"},
    ]
    monkeypatch.setattr(part("indexing"), "semantic_profiles", lambda: profiles)

    class Connection:
        async def fetchval(self, sql, *args):
            return True

    async def rows(connection, sql, *args):
        assert "keyword." not in sql
        assert "embedding" in sql
        return [
            {
                "source": "pubmed",
                "content_type": "journal_article",
                "documents": 5,
                "indexed": 3,
                "pending": 1,
                "empty": 1,
            }
        ]

    monkeypatch.setattr(part("indexing"), "fetch_json", rows)
    result = asyncio.run(server.index_overview(Connection(), technique))
    expected = ["qwen", "bge"] if technique == "semantic" else [technique]
    assert [model["model"] for model in result["models"]] == expected
    assert all(model["indexed"] == 3 and model["pending"] == 1 for model in result["models"])
    assert "words" not in result and "extension" not in result


def test_ai_indexing_needs_the_encoder(server, monkeypatch):
    monkeypatch.setattr(part("encoder"), "encoder_health", lambda url: None)
    monkeypatch.setattr(server.threading, "Thread", Mock())
    with pytest.raises(RuntimeError, match="needs the encoder"):
        server.start_indexer("qwen")
    assert server.start_indexer("keyword").approach == "keyword"


def test_the_models_of_the_catalog_are_the_choices_of_the_screens(module, monkeypatch):
    catalog = part("encoder").CATALOG
    indexing = part("indexing")
    assert indexing.INDEX_TECHNIQUES["semantic"][1] == ",".join(catalog["default"])
    # A model that is only in the catalog: the screens offer it, and it is indexed alone.
    monkeypatch.setitem(catalog["models"], "other", {"label": "Other"})
    monkeypatch.setattr(part("runs"), "refresh_env", lambda: {})
    assert part("runs").meta()["encoders"] == [
        {"name": "qwen", "label": "Qwen", "default": True},
        {"name": "bge", "label": "BGE-M3", "default": True},
        {"name": "other", "label": "Other", "default": False},
    ]
    for name in ("qwen", "bge"):
        assert indexing.INDEX_TECHNIQUES[name][:2] == (["ai_summary"], name)
    with pytest.raises(ValueError, match="Choose one of: all, keyword, graph, semantic, qwen, bge"):
        indexing.start_indexer("other")  # not in the catalog when the server started


class Process:
    """The encoder's process: what uv started, with the lines it wrote."""

    pid = 4242

    def __init__(self, arguments, **options):
        self.arguments, self.options = arguments, options
        self.stdout = iter(
            [
                "model.safetensors:  10%|#         | 1/10\n",
                "model.safetensors:  50%|#####     | 5/10\n",
                "\n",
                "Loaded\n",
            ]
        )
        self.code = None

    def poll(self):
        return self.code

    def wait(self, timeout=None):
        self.code = -signal.SIGTERM if self.code is None else self.code
        return self.code


class Thread:
    """Runs its target at once, so that the encoder's lines are read before the test looks."""

    def __init__(self, target, daemon):
        self.target = target

    def start(self):
        self.target()


@pytest.fixture
def encoder(module, monkeypatch):
    """`start_encoder` with the configured port taken, nothing answering and no real process."""
    monkeypatch.setattr(part("encoder").subprocess, "Popen", Process)
    monkeypatch.setattr(module.threading, "Thread", Thread)
    monkeypatch.setattr(part("encoder"), "encoder_health", lambda url: None)
    monkeypatch.setenv("VIRTUAL_ENV", "/the/crawler/.venv")
    stopped = []
    monkeypatch.setattr(part("encoder").os, "killpg", lambda pid, sent: stopped.append((pid, sent)))
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        port = taken.getsockname()[1]
        monkeypatch.setenv("SEMANTIC_URL", f"http://127.0.0.1:{port}")
        state = module.start_encoder()
    return SimpleNamespace(state=state, taken=port, stopped=stopped)


def test_the_encoder_starts_on_a_free_port_and_reaches_the_matcher(module, encoder):
    process = part("encoder").ENCODER.process
    port = int(process.arguments[-1])
    assert process.arguments == [
        "uv", "run", "--locked", "scripts/semantic.py", "--prepare", "--summaries",
        "--device", "auto", "--port", str(port),
    ]  # fmt: skip
    assert port != encoder.taken
    assert process.options["cwd"] == ROOT
    assert process.options["start_new_session"] is True
    assert "VIRTUAL_ENV" not in process.options["env"]
    assert encoder.state["status"] == "starting" and encoder.state["own"] is True
    # A progress bar keeps one line per file.
    assert encoder.state["lines"] == ["model.safetensors:  50%|#####     | 5/10", "Loaded"]
    assert encoder.state["device"] == "auto"  # until it runs and names its device
    assert part("encoder").with_encoder({"DATABASE_URL": "postgresql://x"}) == {
        "DATABASE_URL": "postgresql://x",
        "SEMANTIC_URL": f"http://127.0.0.1:{port}",
    }
    with pytest.raises(RuntimeError, match="already starting"):
        module.start_encoder()


@pytest.mark.parametrize("provider", ["gemini", "none"])
def test_the_encoder_starts_without_gemma_when_the_provider_is_not_local(
    module, monkeypatch, provider
):
    monkeypatch.setenv("SUMMARY_PROVIDER", provider)
    monkeypatch.setattr(part("encoder").subprocess, "Popen", Process)
    monkeypatch.setattr(module.threading, "Thread", Thread)
    monkeypatch.setattr(part("encoder"), "encoder_health", lambda url: None)
    module.start_encoder()
    arguments = part("encoder").ENCODER.process.arguments
    assert arguments[:5] == ["uv", "run", "--locked", "scripts/semantic.py", "--prepare"]
    assert "--summaries" not in arguments


def test_the_encoder_does_not_start_where_it_could_not_be_stopped(module, monkeypatch):
    started = Mock()
    monkeypatch.setattr(part("encoder").subprocess, "Popen", started)
    monkeypatch.delattr(part("encoder").os, "killpg")  # Windows has no process groups
    with pytest.raises(RuntimeError, match="Linux, macOS or WSL"):
        module.start_encoder()
    started.assert_not_called()


def test_a_stop_ends_the_process_group_but_not_during_an_ai_index_run(module, encoder):
    part("common").INDEXING = SimpleNamespace(status="running", approach="ai_summary")
    with pytest.raises(RuntimeError, match="stop the indexer first"):
        module.stop_encoder()
    part("common").INDEXING = SimpleNamespace(status="running", approach="keyword")
    assert module.stop_encoder()["status"] == "stopped"
    assert encoder.stopped == [(Process.pid, signal.SIGTERM)]
    assert part("encoder").ENCODER is None
    assert "SEMANTIC_URL" not in part("encoder").with_encoder({})


def test_an_encoder_that_ended_shows_why(module, encoder):
    part("encoder").ENCODER.process.code = 1
    state = module.encoder_state()
    assert (state["status"], state["code"]) == ("failed", 1)
    assert state["lines"][-1] == "Loaded"
    assert part("encoder").with_encoder({}) == {}


def test_the_encoder_of_another_command_shows_but_stays(module, monkeypatch):
    monkeypatch.setattr(part("encoder"), "encoder_health", lambda url: {**HEALTH, "device": "mps"})
    state = module.encoder_state()
    assert (state["status"], state["own"], state["device"]) == ("running", False, "mps")
    # A GPU shows by its name: what tells that the encoder does not run on the processor.
    health = {**HEALTH, "device": "cuda", "gpu": "NVIDIA RTX PRO 6000"}
    monkeypatch.setattr(part("encoder"), "encoder_health", lambda url: health)
    assert module.encoder_state()["device"] == "NVIDIA RTX PRO 6000"
    assert state["url"] == "http://127.0.0.1:8766"
    with pytest.raises(RuntimeError, match="already running"):
        module.start_encoder()
    with pytest.raises(RuntimeError, match="started no encoder"):
        module.stop_encoder()


def test_the_encoder_tells_what_it_works_on(module, monkeypatch):
    work = {"task": "rerank", "model": "qwen-4b", "number": 3, "done": 7, "total": 20}
    health = {**HEALTH, "work": work, "loaded": ["qwen-4b"], "requests": 3}
    monkeypatch.setattr(part("encoder"), "encoder_health", lambda url: health)
    state = module.encoder_state()
    assert (state["work"], state["loaded"], state["requests"]) == (work, ["qwen-4b"], 3)
    monkeypatch.setattr(part("encoder"), "encoder_health", lambda url: None)
    state = module.encoder_state()
    assert (state["work"], state["loaded"], state["requests"]) == (None, [], None)


def matcher_process(stdout='{"answer": {}}', returncode=0):
    """subprocess.Popen for a matcher run that answers `stdout`."""
    process = Mock(returncode=returncode)
    process.communicate.return_value = (stdout, "")
    return Mock(return_value=process)


def test_match_summary_threshold_is_passed_as_environment_configuration(module, monkeypatch):
    matching = part("matching")
    monkeypatch.setattr(matching, "matcher_environment", lambda: {"PATH": "/bin"})
    popen = matcher_process()
    monkeypatch.setattr(matching.subprocess, "Popen", popen)
    request = {"journey": {"patient_id": "demo"}, "algorithm": "keyword"}
    matching.match({"request": request, "summary_threshold": 3000})
    assert popen.call_args.kwargs["env"]["SUMMARY_THRESHOLD_CHARACTERS"] == "3000"
    assert popen.return_value.communicate.call_args.args[0] == matching.json.dumps(request)


@pytest.mark.parametrize("threshold", [0, -1, 1.5, True, "2000", 2**53])
def test_match_rejects_invalid_summary_threshold(module, monkeypatch, threshold):
    matching = part("matching")
    monkeypatch.setattr(matching, "matcher_environment", lambda: {})
    with pytest.raises(ValueError, match="Summary threshold"):
        matching.match({"request": {"algorithm": "keyword"}, "summary_threshold": threshold})


def test_match_gives_the_rerank_screen_its_reranker(module, monkeypatch):
    matching = part("matching")
    monkeypatch.setattr(matching, "matcher_environment", lambda: {"PATH": "/bin"})
    monkeypatch.setattr(matching, "encoder_state", lambda: {"status": "running"})
    popen = matcher_process()
    monkeypatch.setattr(matching.subprocess, "Popen", popen)
    request = {"journey": {"patient_id": "demo"}, "algorithm": "graph_keyword_rerank"}
    matching.match({"request": request, "reranker": "qwen-4b"})
    assert popen.call_args.kwargs["env"]["RERANK_MODEL"] == "qwen-4b"
    # minutes without an NVIDIA GPU: the screen waits longer than an MCP client would
    assert popen.call_args.kwargs["env"]["RERANK_TIMEOUT_MS"] == "900000"
    assert popen.return_value.communicate.call_args.kwargs["timeout"] > matching.RERANK_TIMEOUT
    ai = {**request, "algorithm": "ai_summary_rerank"}
    matching.match({"request": ai, "reranker": "qwen-4b-q8", "technique": "qwen"})
    assert popen.call_args.kwargs["env"]["RERANK_MODEL"] == "qwen-4b-q8"
    assert popen.call_args.kwargs["env"]["SEMANTIC_MODEL"] == "qwen"
    for body in (
        {"request": request, "reranker": "other"},
        {"request": {**request, "algorithm": "keyword"}, "reranker": "qwen-4b"},
    ):
        with pytest.raises(ValueError, match="Invalid reranker"):
            matching.match(body)
    monkeypatch.setattr(matching, "encoder_state", lambda: {"status": "stopped"})
    with pytest.raises(RuntimeError, match="start it under Index"):
        matching.match({"request": request, "reranker": "qwen-4b"})


def test_the_rerank_screen_can_stop_its_match(module, monkeypatch):
    matching = part("matching")
    monkeypatch.setattr(matching, "matcher_environment", lambda: {"PATH": "/bin"})
    monkeypatch.setattr(matching, "encoder_state", lambda: {"status": "running"})
    popen = matcher_process(stdout="", returncode=-15)

    def stopped_while_it_works(*_args, **_kwargs):
        assert matching.stop_match({"run": "run-1"}) == {"stopped": True}
        return "", ""

    popen.return_value.communicate.side_effect = stopped_while_it_works
    monkeypatch.setattr(matching.subprocess, "Popen", popen)
    request = {"journey": {"patient_id": "demo"}, "algorithm": "graph_keyword_rerank"}
    with pytest.raises(RuntimeError, match="stopped"):
        matching.match({"request": request, "run": "run-1"})
    popen.return_value.terminate.assert_called_once()
    assert matching.RUNNING == {}
    assert matching.stop_match({"run": "run-1"}) == {"stopped": False}
    with pytest.raises(ValueError, match="Invalid run"):
        matching.match({"request": request, "run": "../run"})


def test_the_rerank_screen_starts_on_the_reranker_of_the_server(module, monkeypatch):
    matching = part("matching")
    monkeypatch.setattr(matching, "encoder_state", lambda: {"summary": None})
    monkeypatch.setattr(matching, "mcp_running", lambda: False)
    monkeypatch.setenv("RERANK_MODEL", "qwen-4b-q8")
    meta = matching.match_meta()
    assert (meta["reranker"], meta["rerankers"]) == ("qwen-4b-q8", ["qwen-4b", "qwen-4b-q8"])
    monkeypatch.setenv("RERANK_MODEL", "other")
    assert matching.match_meta()["reranker"] is None


def test_mcp_matches_use_server_configuration(module, monkeypatch):
    matching = part("matching")
    call = Mock(return_value={"answer": {}})
    monkeypatch.setattr(matching, "call_mcp", call)
    request = {"journey": {"patient_id": "demo"}, "algorithm": "keyword"}
    matching.match(
        {
            "request": {**request, "tuning": {"recencyWeight": 0.3}},
            "via": "mcp",
            "summary_threshold": 3000,
        }
    )
    call.assert_called_once_with("match_journey", request)


def test_the_temporal_weight_of_a_request_only_reaches_its_local_match(module, monkeypatch):
    matching = part("matching")
    monkeypatch.setattr(matching, "matcher_environment", lambda: {"TEMPORAL_WEIGHT": "0.2"})
    popen = matcher_process()
    monkeypatch.setattr(matching.subprocess, "Popen", popen)
    for algorithm in ("keyword", "graph", "graph_keyword"):
        for weight, passed in ((0.3, "0.3"), (0, "0")):
            tuning = {"recencyWeight": weight}
            matching.match({"request": {"algorithm": algorithm, "tuning": tuning}})
            assert popen.call_args.kwargs["env"]["TEMPORAL_WEIGHT"] == passed
    assert matching.match_environment({}) == {"TEMPORAL_WEIGHT": "0.2"}
    with pytest.raises(ValueError, match="recencyWeight"):
        matching.match_environment({"tuning": {"recencyWeight": "0.3"}})
