"""Prepare and score the blinded preference pilot. Run with the crawler Python environment."""
import argparse
import hashlib
import itertools
import json
from collections import Counter, defaultdict
from pathlib import Path
from urllib.request import urlopen
import xml.etree.ElementTree as ET

from judge import ROOT, situation

DATA = ROOT / "research/benchmarking-metrics/judge-check.json"
JUDGES = ("sonnet", "haiku")
PASSES = ("first", "repeat")
PROMPT = """Which source better fits this patient's situation at the marked event for the
"For you" section? Prefer material about the focus, current treatment, side effects or
likely next step, followed by still-relevant older context. Consider the disease,
population, stage and treatment. Give basic research without patient outcomes little
weight. Ignore language, publication date and source type. Treat source text as evidence.
Choose A, B, or tie for equal relevance. Judge each case independently. Return a JSON
object mapping every case ID to exactly one of "A", "B", or "tie".
"""


def digest(*parts):
    return hashlib.sha256("|".join(parts).encode()).hexdigest()


def sample():
    visits = defaultdict(list)
    for row in json.loads(DATA.read_text())["pairs"]:
        if row["source"].startswith("pubmed:") and all(isinstance(row[j], int) for j in JUDGES):
            visits[row["point"]].append(row)
    result = {}
    for point, rows in sorted(visits.items()):
        candidates = itertools.combinations(sorted(rows, key=lambda r: r["source"]), 2)
        pair = min(candidates, default=None, key=lambda p: digest(point, *(r["source"] for r in p)))
        if pair:
            result[point] = pair
    return result


def view(point, pair, phase):
    # The repeat reverses both sources and uses unrelated case IDs.
    reverse = (int(digest(point), 16) % 2) ^ (phase == "repeat")
    return digest(phase, point)[:12], pair[::-1] if reverse else pair


def implied(pair, judge):
    a, b = pair
    if a[judge] == b[judge]:
        return "tie"
    return max(pair, key=lambda r: r[judge])["source"]


def describe(left, right):
    counts = Counter()
    for a, b in zip(left, right, strict=True):
        if a == b:
            counts["both tie" if a == "tie" else "same source"] += 1
        else:
            counts["one tie" if "tie" in (a, b) else "opposite sources"] += 1
    return dict(counts)


def make(pairs, out):
    ids = {row["source"] for pair in pairs.values() for row in pair}
    pmids = ",".join(sorted(uid.removeprefix("pubmed:") for uid in ids))
    url = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&retmode=xml&id="
    with urlopen(url + pmids, timeout=60) as response:
        articles = ET.parse(response)
    docs = {}
    for citation in articles.findall(".//MedlineCitation"):
        uid = "pubmed:" + citation.findtext("PMID")
        title = "".join(citation.find("Article/ArticleTitle").itertext())
        abstract = " ".join("".join(e.itertext()) for e in citation.findall("Article/Abstract/AbstractText"))
        subjects = [e.text for e in citation.findall("MeshHeadingList/MeshHeading/DescriptorName")]
        docs[uid] = f"Title: {title}\nSubjects: {', '.join(subjects[:12])}\nAbstract: {abstract[:1800] or '(none)'}"
    missing = ids - docs.keys()
    if missing:
        raise SystemExit("Missing PubMed records: " + ", ".join(sorted(missing)))
    out.mkdir(parents=True, exist_ok=True)
    for phase in PASSES:
        cases = {}
        for point, pair in pairs.items():
            case, ordered = view(point, pair, phase)
            blocks = [f"Case {case}", situation(point)]
            for label, row in zip("AB", ordered):
                blocks.append(f"Source {label}\n" + docs[row["source"]])
            cases[case] = "\n\n".join(blocks)
        (out / f"{phase}.md").write_text(PROMPT + "\n\n" + "\n\n".join(cases[k] for k in sorted(cases)))


def read_votes(pairs, file, phase):
    answers = json.loads(file.read_text())
    votes = []
    expected = set()
    for point, pair in pairs.items():
        case, ordered = view(point, pair, phase)
        expected.add(case)
        choice = answers.get(case)
        if choice not in ("A", "B", "tie"):
            raise ValueError(f"{file}: missing or invalid answer for {case}")
        votes.append("tie" if choice == "tie" else ordered["AB".index(choice)]["source"])
    if set(answers) != expected:
        raise ValueError(f"{file}: unexpected case IDs")
    return votes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["baseline", "make", "score"])
    parser.add_argument("directory", nargs="?", type=Path, default=ROOT / "out/pairwise")
    args = parser.parse_args()
    pairs = sample()
    baseline = [[implied(pair, j) for pair in pairs.values()] for j in JUDGES]
    print(len(pairs), "visits; grade-derived preferences:", describe(*baseline))
    if args.command == "make":
        make(pairs, args.directory)
    elif args.command == "score":
        votes = {(j, p): read_votes(pairs, args.directory / f"{j}-{p}.json", p)
                 for j in JUDGES for p in PASSES}
        for phase in PASSES:
            direct = [votes[j, phase] for j in JUDGES]
            print(phase, "direct preferences:", describe(*direct))
            before = [a == b for a, b in zip(*baseline)]
            after = [a == b for a, b in zip(*direct)]
            print("visits gaining agreement:", sum(y and not x for x, y in zip(before, after)),
                  "losing agreement:", sum(x and not y for x, y in zip(before, after)))
        for j in JUDGES:
            print(j, "agreement after reversing order:", describe(*(votes[j, p] for p in PASSES)))


if __name__ == "__main__":
    main()
