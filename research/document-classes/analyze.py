"""Compare the topic classifiers on the 300 papers: first guess, top 3, and several tags per paper."""

import json
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
REF = json.load(open(HERE / "reference.json"))
CAP = 3


def ranked(p: dict) -> list[tuple[str, float]]:
    return sorted(p.items(), key=lambda kv: -kv[1])


def tags_relative(p, r):
    top = ranked(p)
    return [t for t, v in top[:CAP] if v >= r * top[0][1]]


def tags_cumulative(p, c):
    out, s = [], 0.0
    for t, v in ranked(p)[:CAP]:
        out.append(t); s += v
        if s >= c:
            break
    return out


def tags_chosen(p, ratio=0.01, cap=8):
    """The rule of the classification job: every class with at least 1% of the top class's probability, at most 8."""
    top = ranked(p)
    return [t for t, v in top[:cap] if v >= ratio * top[0][1]]


def score(rows):
    n = len(rows)
    top1 = sum(ranked(r["probabilities"])[0][0] in REF[r["id"]]["target"] for r in rows) / n
    lenient = sum(ranked(r["probabilities"])[0][0] in set(REF[r["id"]]["specific"]) | set(REF[r["id"]]["general"])
                  for r in rows) / n
    top3 = sum(bool({t for t, _ in ranked(r["probabilities"])[:3]} & set(REF[r["id"]]["target"])) for r in rows) / n
    rules = {}
    for name, f, xs in (("rel", tags_relative, (0.5, 0.2, 0.1, 0.05)), ("cum", tags_cumulative, (0.8, 0.9, 0.95, 0.99))):
        for x in xs:
            hit = total = full = any_ = ntags = 0
            for r in rows:
                tags, target = set(f(r["probabilities"], x)), set(REF[r["id"]]["target"])
                hit += len(tags & target); total += len(target); ntags += len(tags)
                full += target <= tags; any_ += bool(tags & target)
            rules[f"{name}{x}"] = {"recall": hit / total, "all": full / n, "any": any_ / n, "tags": ntags / n}
    multi = [r for r in rows if len(REF[r["id"]]["target"]) >= 2]
    # Papers with two or more reference topics: at least two of them among the first k.
    both = {f"top{k}": sum(len(set(REF[r["id"]]["target"]) & {t for t, _ in ranked(r["probabilities"])[:k]}) >= 2
                           for r in multi) / len(multi) for k in (2, 3)}
    total = sum(len(REF[r["id"]]["target"]) for r in rows)
    chosen = [set(tags_chosen(r["probabilities"])) for r in rows]
    rules["chosen"] = {"recall": sum(len(c & set(REF[r["id"]]["target"])) for c, r in zip(chosen, rows)) / total,
                       "tags": sum(map(len, chosen)) / n}
    return {"n": n, "top1": top1, "top1_lenient": lenient, "top3": top3, "multi_disease_papers": len(multi),
            "multi_both_found": both, "rules": rules}


def main():
    files = sys.argv[1:] or sorted(str(p) for p in (HERE / "runs").glob("*.json") if not any(x in p.name for x in ("trial", "warmup", "nonpubmed", "summary")))
    table = {}
    for f in files:
        d = json.load(open(f))
        rows = [r for r in d["rows"] if REF[r["id"]]["target"]]
        s = score(rows)
        s |= {"docs_per_s": d["docs_per_s"], "tokens_per_doc": d["input_tokens"] / max(1, len(d["rows"])),
              "errors": len(d["errors"])}
        table[Path(f).stem] = s
    print(f"{'model':16} {'n':>4} {'top1':>6} {'len.':>6} {'top3':>6} {'doc/s':>7} | tags by rel0.2: recall all any tags | cum0.9: recall all any tags")
    for k, s in table.items():
        a, b = s["rules"]["rel0.2"], s["rules"]["cum0.9"]
        print(f"{k:16} {s['n']:4} {s['top1']:6.1%} {s['top1_lenient']:6.1%} {s['top3']:6.1%} {s['docs_per_s']:7.1f} | "
              f"{a['recall']:6.1%} {a['all']:6.1%} {a['any']:6.1%} {a['tags']:4.2f} | {b['recall']:6.1%} {b['all']:6.1%} {b['any']:6.1%} {b['tags']:4.2f}")
    json.dump(table, open(HERE / "runs/summary.json", "w"), indent=1)


if __name__ == "__main__":
    main()
