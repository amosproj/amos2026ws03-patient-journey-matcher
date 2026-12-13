"""Matcher and Fusion screens: match_journey for a journey with the steps of the match, and
Index › Graph, the normalization of patient graphs and PubTator3 annotations."""

import contextlib
import json
import math
import os
import re
import subprocess
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Generator
from pathlib import Path
from typing import Any

from common import LOCAL, MATCHER_DIR, ROOT, URL_PASSWORD, matcher_missing, mcp_port, mcp_running
from encoder import CATALOG, RERANKERS, encoder_state, summary_provider
from indexing import matcher_environment

JOURNEYS_DIR = ROOT / "patientdata"
"""The synthetic journeys of #14, one `timeline.json` per patient."""
JOURNEY_ID = re.compile(r"[0-9A-Za-z_-]+")
DEMO_JOURNEY = {
    "patient_id": "demo-1",
    "events": [
        {
            "id": "e1",
            "type": "surgery",
            "label": "Radikale Prostatektomie",
            "date": "2027-01-22",
        },
        {
            "id": "e2",
            "type": "progression",
            "label": "PSA-Anstieg – Biochemisches Rezidiv",
            "date": "2028-12-25",
        },
    ],
}
"""The journey of the example arguments in Documentation/user/mcp-interface.md."""
MATCH_TIMEOUT = 240
RERANK_TIMEOUT = 900
"""How long the Reranked screen waits for one reranker pass: bf16 takes minutes on a Mac."""
RERANKED = ("graph_keyword_rerank", "ai_summary_rerank")
"""The algorithms of the Reranked screen, with a reranker of its choice."""
RUNNING: dict[str, subprocess.Popen[str]] = {}
"""Matcher runs that the Reranked screen can stop, by the id the page gave each."""
STOPPED: set[str] = set()
RUNNING_LOCK = threading.Lock()
RUN_ID = re.compile(r"[0-9A-Za-z-]{1,64}")


def stored_patients(filename: str) -> list[str]:
    def number(path: Path) -> tuple[int, str]:
        digits = re.search(r"\d+", path.parent.name)
        return int(digits.group()) if digits else 0, path.parent.name

    paths = sorted(JOURNEYS_DIR.glob(f"*/{filename}"), key=number)
    return [path.parent.name for path in paths]


def match_meta() -> dict[str, Any]:
    reranker = os.environ.get("RERANK_MODEL")
    return {
        "journeys": ["demo", *stored_patients("timeline.json")],
        "graphs": stored_patients("graph.json"),
        "rerankers": list(RERANKERS),
        # what the Reranked screen starts on: the reranker of the MCP server, if one is set
        "reranker": reranker if reranker in RERANKERS else None,
        "missing": matcher_missing(),
        "temporal": {
            "enabled": (os.environ.get("TEMPORAL_BONUS_ENABLED") or "true").strip().lower() == "true",
            "weight": os.environ.get("TEMPORAL_WEIGHT") or "0.2",
        },
        "summary_threshold": int(os.environ.get("SUMMARY_THRESHOLD_CHARACTERS") or 2000),
        "summary_provider": summary_provider(),
        "summary": encoder_state().get("summary"),
        "mcp": {"url": f"http://127.0.0.1:{mcp_port()}/mcp", "running": mcp_running()},
    }


def load_journey(journey_id: str, *, graph: bool = False) -> Any:
    if graph:
        return json.loads(graph_file("patient", journey_id).read_text(encoding="utf-8"))
    if journey_id == "demo":
        return DEMO_JOURNEY
    path = JOURNEYS_DIR / journey_id / "timeline.json"
    if not JOURNEY_ID.fullmatch(journey_id) or not path.exists():
        raise LookupError(f"No journey {journey_id}")
    return json.loads(path.read_text(encoding="utf-8"))


def match_environment(request: dict[str, Any]) -> dict[str, str]:
    """Only the local process for this match or its explanation sees the overrides."""
    environment = matcher_environment()
    tuning = request.get("tuning")
    if isinstance(tuning, dict):
        if "temporalEnabled" in tuning:
            if tuning["temporalEnabled"] not in (0, 1):
                raise ValueError("Invalid temporal bonus switch")
            environment["TEMPORAL_BONUS_ENABLED"] = (
                "true" if tuning["temporalEnabled"] else "false"
            )
        if "recencyWeight" in tuning:
            if type(tuning["recencyWeight"]) not in (int, float):
                raise ValueError("Invalid recencyWeight")
            environment["TEMPORAL_WEIGHT"] = str(tuning["recencyWeight"])
    return environment


def run_matcher(
    command: str,
    request: dict[str, Any],
    technique: str | None = None,
    summary_threshold: int | None = None,
    reranker: str | None = None,
    run_id: str | None = None,
) -> dict[str, Any]:
    """A tool by the matcher's own code: `explain` is `match_journey` with the steps of the
    match, `get_source` is that tool."""
    environment = match_environment(
        request.get("request", {}) if command == "semantic_explain" else request
    )
    if summary_threshold is not None:
        if type(summary_threshold) is not int or not 1 <= summary_threshold <= 2**53 - 1:
            raise ValueError("Summary threshold must be a positive safe integer")
        environment["SUMMARY_THRESHOLD_CHARACTERS"] = str(summary_threshold)
    if technique is not None:
        if technique not in CATALOG["models"]:
            raise ValueError("Unknown semantic technique")
        environment["SEMANTIC_MODEL"] = technique
    if reranker is not None:
        environment["RERANK_MODEL"] = reranker
        environment["RERANK_TIMEOUT_MS"] = str(RERANK_TIMEOUT * 1000)
    # with a reranker: the match, then the passes of "Test each history event"
    timeout = MATCH_TIMEOUT if reranker is None else 3 * RERANK_TIMEOUT
    process = subprocess.Popen(
        ["node", "src/main.ts", command],
        cwd=MATCHER_DIR / "mcp-server",
        env=environment,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    if run_id is not None:
        with RUNNING_LOCK:
            RUNNING[run_id] = process
    try:
        stdout, stderr = process.communicate(json.dumps(request), timeout=timeout)
    except subprocess.TimeoutExpired as error:
        process.kill()
        process.communicate()
        raise RuntimeError(f"The matcher did not answer within {timeout} s") from error
    finally:
        with RUNNING_LOCK:
            RUNNING.pop(run_id, None)
            stopped = run_id in STOPPED
            STOPPED.discard(run_id)
    if stopped:
        raise RuntimeError("The match was stopped")
    try:
        answer: dict[str, Any] = json.loads(stdout)
        return answer
    except json.JSONDecodeError as error:
        lines = URL_PASSWORD.sub(r"\1<redacted>@", stderr).strip().splitlines()
        # Node prints the error message after the source line and before the stack.
        message = next((line for line in lines if re.match(r"\w*Error\b", line)), "")
        message = message or f"The matcher failed (exit code {process.returncode})"
        raise RuntimeError(message) from error


def stop_match(body: dict[str, Any]) -> dict[str, bool]:
    """Stops a Reranked-screen match; the encoder stops once the matcher's connection is gone."""
    run_id = body.get("run")
    if not isinstance(run_id, str):
        raise ValueError("Invalid run")
    with RUNNING_LOCK:
        process = RUNNING.get(run_id)
        if process is None:
            return {"stopped": False}
        STOPPED.add(run_id)
    process.terminate()
    return {"stopped": True}


def call_mcp(tool: str, arguments: dict[str, Any]) -> dict[str, Any]:
    """A tool of the running MCP server (`make start`), as a client gets it."""
    call = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": tool, "arguments": arguments},
    }
    url = f"http://127.0.0.1:{mcp_port()}/mcp"
    request = urllib.request.Request(
        url,
        data=json.dumps(call).encode(),
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        },
    )
    try:
        with LOCAL.open(request, timeout=MATCH_TIMEOUT) as response:
            body = response.read().decode()
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"The MCP server answered HTTP {error.code}") from error
    except OSError as error:
        # urllib wraps what went wrong on connecting; a timeout while reading comes as it is.
        reason = error.reason if isinstance(error, urllib.error.URLError) else error
        if isinstance(reason, ConnectionRefusedError):
            raise RuntimeError(f"No MCP server on {url}: run make start") from error
        if isinstance(reason, TimeoutError):
            raise RuntimeError(
                f"The MCP server on {url} did not answer within {MATCH_TIMEOUT} s"
            ) from error
        raise RuntimeError(f"The MCP server on {url} could not be reached: {reason}") from error
    # The server answers as an event stream with one message.
    data = [line[5:] for line in body.splitlines() if line.startswith("data:")]
    not_mcp = f"{url} did not answer like an MCP server"
    try:
        message = json.loads("".join(data) or body)
    except json.JSONDecodeError as error:
        raise RuntimeError(not_mcp) from error
    if not isinstance(message, dict):
        raise RuntimeError(not_mcp)
    if "error" in message:
        failure = message["error"]
        return {"error": {"code": str(failure.get("code")), "message": failure.get("message")}}
    result = message.get("result")
    if not isinstance(result, dict):
        raise RuntimeError(not_mcp)
    if result.get("isError"):
        text = "".join(part.get("text", "") for part in result.get("content", []))
        try:
            refused = json.loads(text)
            return {"error": {"code": refused["error_code"], "message": refused["message"]}}
        except (ValueError, KeyError, TypeError):
            return {"error": {"code": "INVALID_REQUEST", "message": text}}
    if "structuredContent" not in result:
        raise RuntimeError(not_mcp)
    return {"answer": result["structuredContent"]}


def match(body: dict[str, Any]) -> dict[str, Any]:
    request = body.get("request")
    if not isinstance(request, dict):
        raise ValueError("request must be the arguments of match_journey")
    started = time.monotonic()
    if body.get("via") == "mcp":
        # Tuning is not part of the tool: the server ranks with its own constants.
        arguments = {key: value for key, value in request.items() if key != "tuning"}
        result = {"steps": [], **call_mcp("match_journey", arguments)}
    else:
        technique = body.get("technique")
        if technique is not None and (
            technique not in CATALOG["models"]
            or request.get("algorithm") not in ("ai_summary", "ai_summary_rerank")
        ):
            raise ValueError("Invalid semantic technique")
        reranker = body.get("reranker")
        if reranker is not None and (
            reranker not in RERANKERS or request.get("algorithm") not in RERANKED
        ):
            raise ValueError("Invalid reranker")
        if request.get("algorithm") == "ai_summary" and encoder_state()["status"] != "running":
            raise RuntimeError("The AI approach needs the encoder: start it under Index › AI")
        if request.get("algorithm") in RERANKED and encoder_state()["status"] != "running":
            raise RuntimeError("The reranker runs in the encoder: start it under Index › AI")
        run_id = body.get("run")
        if run_id is not None and not (isinstance(run_id, str) and RUN_ID.fullmatch(run_id)):
            raise ValueError("Invalid run")
        result = run_matcher(
            "explain", request, technique, body.get("summary_threshold"), reranker, run_id
        )
    return {**result, "seconds": round(time.monotonic() - started, 2)}


def source(body: dict[str, Any]) -> dict[str, Any]:
    """`get_source` for the example client, the same way as its match."""
    source_id = body.get("source_id")
    if not isinstance(source_id, str):
        raise ValueError("source_id must be the ID of a source")
    arguments = {"source_id": source_id}
    started = time.monotonic()
    if body.get("via") == "mcp":
        result = call_mcp("get_source", arguments)
    else:
        result = run_matcher("get_source", arguments)
    return {**result, "seconds": round(time.monotonic() - started, 2)}


def semantic_technique(body: dict[str, Any]) -> str:
    technique = body.get("technique")
    if not isinstance(technique, str) or technique not in CATALOG["models"]:
        raise ValueError("Select an encoder for the semantic match")
    if encoder_state()["status"] != "running":
        raise RuntimeError("Start the encoder under Index › AI")
    return technique


def semantic_explain(body: dict[str, Any]) -> dict[str, Any]:
    return run_matcher("semantic_explain", body, semantic_technique(body))


def semantic_explain_stream(body: dict[str, Any]) -> Generator[bytes, None, None]:
    technique = semantic_technique(body)
    environment = {**match_environment(body.get("request", {})), "SEMANTIC_MODEL": technique}
    return stream_semantic_worker(body, environment)


def stream_semantic_worker(
    body: dict[str, Any], environment: dict[str, str]
) -> Generator[bytes, None, None]:
    """Forward each progress record and keep the same overall timeout as the JSON route."""
    with subprocess.Popen(
        ["node", "src/main.ts", "semantic_explain", "--stream"],
        cwd=MATCHER_DIR / "mcp-server",
        env=environment,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    ) as worker:
        assert worker.stdin is not None and worker.stdout is not None
        expired = threading.Event()

        def stop_at_deadline() -> None:
            expired.set()
            worker.kill()

        timeout = threading.Timer(MATCH_TIMEOUT, stop_at_deadline)
        timeout.start()
        try:
            try:
                worker.stdin.write(json.dumps(body).encode())
                worker.stdin.close()
            except BrokenPipeError as error:
                raise RuntimeError("The semantic explanation could not start.") from error
            yield from worker.stdout
            if expired.is_set():
                raise RuntimeError(f"The explanation took longer than {MATCH_TIMEOUT} s.")
            if worker.wait() != 0:
                raise RuntimeError("The semantic explanation stopped before it finished.")
        finally:
            timeout.cancel()
            if worker.poll() is None:
                worker.kill()


# ── Index › Graph: the normalization of patient graphs and PubTator3 annotations (#80) ──

GRAPH_DIR = MATCHER_DIR / "algorithms" / "graph"
PUBTATOR_FIXTURES = GRAPH_DIR / "fixtures" / "pubtator"
GRAPH_TIMEOUT = 30
GRAPH_ENVIRONMENT = ("PATH", "HOME", "LANG", "SYSTEMROOT")
"""All the normalizer gets of this server's environment: it needs no keys and no database."""


def graph_meta() -> dict[str, Any]:
    """The graphs the screen can show: patient graphs of `make graph` and PubTator3 fixtures."""
    return {
        "patients": stored_patients("graph.json"),
        "papers": sorted(path.stem for path in PUBTATOR_FIXTURES.glob("*.json")),
        "missing": matcher_missing(),
    }


def graph_file(kind: str, name: str) -> Path:
    if not JOURNEY_ID.fullmatch(name):
        raise ValueError(f"Not a graph name: {name}")
    if kind == "patient":
        path = JOURNEYS_DIR / name / "graph.json"
    elif kind == "paper":
        path = PUBTATOR_FIXTURES / f"{name}.json"
    else:
        raise ValueError(f"Not a graph kind: {kind}")
    if not path.exists():
        raise LookupError(f"No {kind} graph {name}")
    return path


def graph_normalize(kind: str, name: str, min_score: str) -> dict[str, Any]:
    """The NormalizedGraph of one file, by the graph package's own `normalize --json`, and how
    many nodes and edges or annotations and relations the file has before it."""
    path = graph_file(kind, name)
    try:
        score = float(min_score or 0)
    except ValueError as error:
        raise ValueError(f"min_score is not a number: {min_score}") from error
    if not math.isfinite(score) or not 0 <= score <= 1:
        raise ValueError(f"min_score must be between 0 and 1: {min_score}")
    missing = matcher_missing()
    if missing:
        raise ValueError(missing)
    try:
        done = subprocess.run(
            ["node", "scripts/normalize.ts", str(path), "--json", "--min-score", str(score)],
            cwd=GRAPH_DIR,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=GRAPH_TIMEOUT,
            env={key: os.environ[key] for key in GRAPH_ENVIRONMENT if key in os.environ},
        )
    except subprocess.TimeoutExpired as error:
        raise RuntimeError(f"The normalization did not finish within {GRAPH_TIMEOUT} s") from error
    graphs: Any = None
    if done.returncode == 0:
        with contextlib.suppress(json.JSONDecodeError):
            graphs = json.loads(done.stdout)
    if not isinstance(graphs, list):
        lines = (done.stderr.strip() or done.stdout.strip()).splitlines()
        message = next((line for line in lines if re.match(r"\w*Error\b", line)), "")
        message = message or f"The normalization failed (exit code {done.returncode})"
        raise RuntimeError(message)
    if not graphs:
        raise LookupError(f"The {kind} file {name} has no document")
    return {
        "kind": kind,
        "name": name,
        "before": graph_size(kind, path),
        "graph": graphs[0],
        "original": json.loads(path.read_text(encoding="utf-8")) if kind == "patient" else None,
    }


def graph_size(kind: str, path: Path) -> dict[str, int]:
    """How many nodes and edges, or annotations and relations of the first document, a file
    has. The normalizer has read it already, so an odd shape only gives zeros here."""
    try:
        raw: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        raw = None

    def items(value: Any, key: str) -> list[Any]:
        found = value.get(key) if isinstance(value, dict) else None
        return found if isinstance(found, list) else []

    if kind == "patient":
        return {"nodes": len(items(raw, "nodes")), "edges": len(items(raw, "edges"))}
    # An export (`{"PubTator3": [...]}`), a list of documents or one document, as the script reads.
    documents = raw if isinstance(raw, list) else items(raw, "PubTator3") or [raw]
    first = documents[0] if documents else None
    return {
        "annotations": sum(len(items(p, "annotations")) for p in items(first, "passages")),
        "relations": len(items(first, "relations")),
    }
