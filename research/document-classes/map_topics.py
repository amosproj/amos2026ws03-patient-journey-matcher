"""Topic -> MeSH disease descriptors: exact name or synonym match of the topic's label and terms."""

import gzip
import json
import re
from collections import defaultdict
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
mesh = json.load(gzip.open(ROOT / "matcher/terminology/data/mesh-terms.json.gz"))
names: dict[str, set[str]] = defaultdict(set)
children: dict[str, list[str]] = {}
title: dict[str, str] = {}


def norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


for mid, (name, synonyms, kids) in mesh["diseases"].items():
    title[mid] = name
    children[mid] = kids
    for n in [name, *synonyms]:
        names[norm(n)].add(mid)
        if "," in n:  # "Neoplasms, Prostate" -> "prostate neoplasms"
            head, _, tail = n.partition(",")
            names[norm(f"{tail} {head}")].add(mid)


def descendants(mid: str) -> set[str]:
    out, stack = set(), [mid]
    while stack:
        m = stack.pop()
        if m in out:
            continue
        out.add(m)
        stack.extend(children.get(m, []))
    return out


topics = [yaml.safe_load(f.read_text()) for f in sorted((ROOT / "crawler/topics").glob("*.yaml"))]
overrides = json.load(open(HERE / "topic-mesh-overrides.json"))
result, unmatched = {}, []
for t in topics:
    if t["id"] in overrides:
        roots = set(overrides[t["id"]])
        how = "override"
    else:
        roots = set()
        for phrase in [t["label"], *(t.get("terms") or [])]:
            roots |= names.get(norm(phrase), set())
        how = "names"
    if not roots:
        unmatched.append(t["id"])
    full = set()
    for r in roots:
        full |= descendants(r)
    result[t["id"]] = {"label": t["label"], "how": how, "roots": {r: title.get(r, "?") for r in sorted(roots)},
                       "descriptors": sorted(full)}
json.dump(result, open(HERE / "topic-mesh.json", "w"), indent=1)
print(len(topics), "topics,", len(unmatched), "unmatched:", " ".join(unmatched))
