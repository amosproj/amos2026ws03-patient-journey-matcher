"""Test 3: the topic classifiers on 100 non-PubMed documents (25 each from arXiv, YouTube, podcasts, Zenodo), labeled by hand.

kind disease: about a disease, accept = the topics that count as right; weak: touches a disease (communication,
methods on a disease dataset); none: about no disease. Off-topic documents get some topic anyway, so the question
is whether a probability threshold separates them.
"""

import json
import statistics
import sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
LABELS = json.load(open(HERE / "nonpubmed-labels.json"))


def top(p):
    return max(p.items(), key=lambda kv: kv[1])


def main():
    files = sys.argv[1:] or sorted(str(p) for p in (HERE / "runs").glob("nonpubmed-*.json"))
    table = {}
    print(f"{'run':28} {'disease top1':>12} {'top3':>6} {'weak top1':>9} | by source top1: arxiv youtube podcast zenodo"
          f" | median top-p: disease none | none<0.5 disease<0.5 | tok/doc")
    for f in files:
        d = json.load(open(f))
        rows = {r["id"]: r for r in d["rows"]}
        res = defaultdict(list); src = defaultdict(list); conf = defaultdict(list); misses = []
        for doc_id, lab in LABELS.items():
            r = rows.get(doc_id)
            if r is None:
                continue
            t, p = top(r["probabilities"])
            conf[lab["kind"]].append(p)
            if lab["kind"] == "none":
                continue
            hit = t in lab["accept"]
            res[lab["kind"]].append(hit)
            if lab["kind"] == "disease":
                src[lab["source"]].append(hit)
                top3 = [k for k, _ in sorted(r["probabilities"].items(), key=lambda kv: -kv[1])[:3]]
                res["top3"].append(bool(set(top3) & set(lab["accept"])))
            if not hit:
                misses.append((lab["title"][:70], t, round(p, 2), lab["accept"]))
        mean = lambda xs: sum(xs) / len(xs) if xs else float("nan")
        name = Path(f).stem.removeprefix("nonpubmed-")
        s = {"disease_top1": mean(res["disease"]), "disease_top3": mean(res["top3"]), "weak_top1": mean(res["weak"]),
             "by_source": {k: mean(v) for k, v in sorted(src.items())},
             "median_top_p": {k: statistics.median(v) for k, v in conf.items()},
             "none_below_0.5": mean([p < 0.5 for p in conf["none"]]), "disease_below_0.5": mean([p < 0.5 for p in conf["disease"]]),
             "none_topics": [top(rows[i]["probabilities"]) for i, l in LABELS.items() if l["kind"] == "none" and i in rows],
             "tokens_per_doc": d["input_tokens"] / max(1, len(d["rows"])), "docs_per_s": d["docs_per_s"],
             "errors": len(d["errors"]), "misses": misses}
        table[name] = s
        bs = s["by_source"]
        print(f"{name:28} {s['disease_top1']:12.1%} {s['disease_top3']:6.1%} {s['weak_top1']:9.1%} | "
              f"{bs.get('arxiv', 0):6.0%} {bs.get('youtube', 0):7.0%} {bs.get('podcast', 0):7.0%} {bs.get('zenodo', 0):6.0%} | "
              f"{s['median_top_p'].get('disease', 0):6.2f} {s['median_top_p'].get('none', 0):5.2f} | "
              f"{s['none_below_0.5']:8.0%} {s['disease_below_0.5']:11.0%} | {s['tokens_per_doc']:6.0f}")
    json.dump(table, open(HERE / "runs/summary-nonpubmed.json", "w"), indent=1)


if __name__ == "__main__":
    main()
