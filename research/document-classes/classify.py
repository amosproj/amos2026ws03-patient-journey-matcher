"""Choice questions over the 134 crawl topics, sent to a decision-model API (Jev, Gemini Decision, Kev).

  python classify.py jev|gemini|kev [--mode single|short|twostep] [--docs FILE] [--url URL] [--model NAME] [--limit N]
single: one question over all 134 topics with their first terms. short: the same with labels only.
twostep: first the field (18 options), then the topics of the top fields (until 90 %, at most 3).
Keys come from the environment: TYPESAFE_API_KEY (Jev), GEMINI_API_KEY (Gemini Decision). Reads sample.jsonl (the
documents of sample-ids.txt, exported from the documents table; not committed), writes runs/<name>.json.
"""

import argparse
import json
import os
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
TOPICS = [{"id": t["id"], "label": t["label"], "terms": t.get("terms") or []}
          for t in (yaml.safe_load(f.read_text()) for f in sorted((ROOT / "crawler/topics").glob("*.yaml")))]
SUMMARY_LIMIT = 4000
INSTRUCTIONS = ("Which disease topic is this document mainly about? Choose the most specific topic that fits. "
                "Use a topic ending in 'in general' only when no specific topic fits.")


def description(t: dict) -> str:
    if t["id"].startswith("general_"):
        return f"{t['label']}: a disease of this field that has no topic of its own, or the field as a whole."
    return ", ".join(t["terms"][:4])


BY_ID = {t["id"]: t for t in TOPICS}
OPTIONS = {t["label"]: description(t) for t in TOPICS}
SHORT_OPTIONS = {t["label"]: ("no specific topic fits" if t["id"].startswith("general_") else "") for t in TOPICS}
LABEL_TO_ID = {t["label"]: t["id"] for t in TOPICS}
NONE_LABEL = "No disease topic"
SHORT_NONE_OPTIONS = SHORT_OPTIONS | {NONE_LABEL: "the document is not about any disease or health condition"}
LABEL_TO_ID[NONE_LABEL] = "none"

AREAS = json.load(open(HERE / "topic-areas.json"))
GENERAL = [t for t in TOPICS if t["id"].startswith("general_")]
AREA_MEMBERS = {g["id"]: [t for t, fields in AREAS.items() if g["id"] in fields] for g in GENERAL}
AREA_LABEL = {g["id"]: g["label"].removesuffix(" in general") for g in GENERAL}
AREA_OPTIONS = {AREA_LABEL[g["id"]]: (", ".join(BY_ID[m]["label"] for m in AREA_MEMBERS[g["id"]])
                                      or "health topics that fit no field") for g in GENERAL}
AREA_TO_ID = {v: k for k, v in AREA_LABEL.items()}
AREA_INSTRUCTIONS = ("Which medical field is this document mainly about? Each field lists its disease topics. "
                     "Choose General medicine only when no field fits.")
AREA_MASS, AREA_CAP = 0.9, 3


def chosen_areas(area_probabilities: dict) -> list[str]:
    out, mass = [], 0.0
    for area, p in sorted(area_probabilities.items(), key=lambda kv: -kv[1])[:AREA_CAP]:
        out.append(area); mass += p
        if mass >= AREA_MASS:
            break
    return out


def step_two_options(areas: list[str]) -> dict:
    keep = set(areas) | {m for a in areas for m in AREA_MEMBERS[a]}
    return {t["label"]: description(t) for t in TOPICS if t["id"] in keep}


def document_block(d: dict) -> str:
    summary = (d.get("summary") or "").strip()[:SUMMARY_LIMIT] or "(none)"
    types = d.get("publication_types") or []
    types = ", ".join(json.loads(types) if isinstance(types, str) else types) or "(none)"
    return (f"Title: {d.get('title')}\nSource: {d.get('source')}, {d.get('content_type')}\n"
            f"Publication types: {types}\nSummary: {summary}")


def request_for(backend: str, d: dict, args, options: dict, instructions: str) -> urllib.request.Request:
    question = {"topic": {"type": "choice", "instructions": instructions, "criteria": options}}
    if backend == "gemini":
        body = {"model": args.model or "gemini-decision-1", "input": document_block(d), "questions": question}
        headers = {"x-goog-api-key": os.environ["GEMINI_API_KEY"]}
        url = "https://generativelanguage.googleapis.com/v1beta/decisions"
    else:
        body = {"model": args.model or "jev-1.14.0", "state": document_block(d), "questions": question}
        headers = {"Authorization": f"Bearer {args.key}"} if args.key else {}
        url = args.url or "https://api.typesafe.ai/v1/systemone"
    return urllib.request.Request(url, json.dumps(body).encode(), headers | {"Content-Type": "application/json"})


def ask(backend: str, d: dict, args, options: dict, instructions: str) -> dict:
    request = request_for(backend, d, args, options, instructions)
    for attempt in range(8):
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                answer = json.load(response)
            break
        except urllib.error.HTTPError as error:
            if error.code not in (429, 500, 502, 503, 504) or attempt == 7:
                return {"id": d["id"], "error": f"{error.code} {error.read()[:400]!r}"}
            time.sleep(2 ** attempt)
        except (urllib.error.URLError, TimeoutError) as error:
            if attempt == 7:
                return {"id": d["id"], "error": f"network {error}"}
            time.sleep(2 ** attempt)
    topic = (answer.get("answers") or {}).get("topic") or {}
    usage = answer.get("usage") or {}
    return {"id": d["id"], "model": answer.get("model"), "probabilities": topic.get("probabilities") or {},
            "blocked": (answer.get("prompt_feedback") or {}).get("block_reason"),
            "input_tokens": usage.get("input_tokens", usage.get("total_input_tokens", 0))}


def decide(backend: str, d: dict, args) -> dict:
    if args.mode in ("single", "short", "short-none"):
        options = {"single": OPTIONS, "short": SHORT_OPTIONS, "short-none": SHORT_NONE_OPTIONS}[args.mode]
        r = ask(backend, d, args, options, INSTRUCTIONS)
        if "error" not in r:
            r["probabilities"] = {LABEL_TO_ID.get(k, k): v for k, v in r["probabilities"].items()}
        return r
    first = ask(backend, d, args, AREA_OPTIONS, AREA_INSTRUCTIONS)
    if "error" in first or not first["probabilities"]:
        return first
    area_p = {AREA_TO_ID.get(k, k): v for k, v in first["probabilities"].items()}
    areas = chosen_areas(area_p)
    options = step_two_options(areas)
    if len(options) == 1:
        second = {"probabilities": {next(iter(options)): 1.0}, "input_tokens": 0}
    else:
        second = ask(backend, d, args, options, INSTRUCTIONS)
        if "error" in second:
            return second
    return {"id": d["id"], "model": first.get("model"), "areas": area_p, "chosen": areas,
            "probabilities": {LABEL_TO_ID.get(k, k): v for k, v in second["probabilities"].items()},
            "input_tokens": (first.get("input_tokens") or 0) + (second.get("input_tokens") or 0)}


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("backend", choices=["jev", "gemini", "kev"])
    p.add_argument("--url")
    p.add_argument("--model")
    p.add_argument("--limit", type=int)
    p.add_argument("--threads", type=int, default=8)
    p.add_argument("--out")
    p.add_argument("--mode", choices=["single", "short", "short-none", "twostep"], default="single")
    p.add_argument("--docs", default=str(HERE / "sample.jsonl"))
    args = p.parse_args()
    args.key = os.environ["TYPESAFE_API_KEY"] if args.backend == "jev" else None
    docs = [json.loads(line) for line in open(args.docs)][: args.limit]
    start = time.perf_counter()
    with ThreadPoolExecutor(args.threads) as pool:
        rows = list(pool.map(lambda d: decide(args.backend, d, args), docs))
    seconds = time.perf_counter() - start
    good = [r for r in rows if "error" not in r and r["probabilities"]]
    out = {"backend": args.backend, "model": args.model, "mode": args.mode, "docs": Path(args.docs).name, "answered_by": sorted({str(r["model"]) for r in good}),
           "documents": len(rows), "seconds": seconds, "docs_per_s": len(rows) / seconds,
           "input_tokens": sum(r.get("input_tokens") or 0 for r in good),
           "errors": [r for r in rows if "error" in r or not r.get("probabilities")], "rows": good}
    name = args.out or (f"{args.backend}{'-' + args.model if args.model else ''}"
                        f"{'' if args.mode == 'single' else '-' + args.mode}{'-trial' if args.limit else ''}.json")
    (HERE / "runs").mkdir(exist_ok=True)
    (HERE / "runs" / name).write_text(json.dumps(out, indent=1))
    print(json.dumps({k: (len(v) if k in ("rows", "errors") else v) for k, v in out.items()}))
    if out["errors"]:
        print("first error:", json.dumps(out["errors"][0])[:500])


if __name__ == "__main__":
    main()
