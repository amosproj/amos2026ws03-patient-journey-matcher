"""Reference topics of a PubMed paper: topics whose MeSH descriptors include one of its major MeSH topics."""

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
TOPICS = json.load(open(HERE / "topic-mesh.json"))
BY_MESH: dict[str, set[str]] = {}
for tid, t in TOPICS.items():
    for m in t["descriptors"]:
        BY_MESH.setdefault(m, set()).add(tid)


def reference(d: dict) -> dict[str, list[str]]:
    hit: set[str] = set()
    for s in d.get("subjects") or []:
        if s.get("scheme") == "mesh" and s.get("major"):
            hit |= BY_MESH.get(s["id"].split("Q")[0], set())
    specific = sorted(t for t in hit if not t.startswith("general_"))
    general = sorted(t for t in hit if t.startswith("general_"))
    return {"specific": specific, "general": general, "target": specific or general}


if __name__ == "__main__":
    from collections import Counter
    docs = [json.loads(l) for l in open(HERE / "sample.jsonl")]
    refs = {d["id"]: reference(d) for d in docs}
    json.dump(refs, open(HERE / "reference.json", "w"), indent=1)
    c = Counter("specific" if r["specific"] else "general only" if r["general"] else "none" for r in refs.values())
    print(c)
    print("specific topics per paper:", Counter(len(r["specific"]) for r in refs.values()))
    print("distinct target topics:", len({t for r in refs.values() for t in r["target"]}))
    for d in docs[:5]:
        print(d["title"][:90], "->", refs[d["id"]]["target"])
