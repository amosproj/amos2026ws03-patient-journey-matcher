"""Batches for LLM judges and merging their grades (research/matching-evaluation.md).

    cd crawler && uv run python ../scripts/judge.py make PAIRS OUTDIR [--questions]
    cd crawler && uv run python ../scripts/judge.py merge OUTDIR GRADES
    cd crawler && uv run python ../scripts/judge.py export GRADES JUDGMENTS "what the grades are for"

PAIRS is a JSON list of [point, source], such as ["patient-7-e16", "pubmed:26598941"]: the journey
patientdata/Patient-7 with event e16 as the focus. make writes OUTDIR/batch-NN.md, each about
60,000 characters. One LLM agent reads a batch and writes batch-NN.json next to it. merge collects
those into GRADES, export writes them in the short form the evaluation reads (judgments.ts).
--questions asks for disease, stage, treatment and results in patients before the grade.

Relative paths are read from the repository root. Reads DATABASE_URL from the environment or
crawler/.env. The rubric is written for the prostate cancer journeys.
"""

# ruff: noqa: E501 (the prompts keep their lines)

import asyncio
import collections
import json
import os
import re
import sys
from pathlib import Path

import asyncpg
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[1]
LIMIT = 60_000  # characters per batch
HEADER = """You grade how well a source fits a prostate cancer patient's situation, for a "For you" section that helps the patient understand where he is now (not medical advice).
The situation is the patient's journey (synthetic, German labels) up to today; the last event, marked CURRENT, is the focus. Older events are context.

Grades:
3 = Fits the focus: the current situation, an ongoing treatment or its side effects, or the likely next step.
2 = Fits the context: an older event that still matters (it defines the disease such as Gleason/stage/metastases/BRCA2; its effects continue such as continence after surgery or bone/heart effects under ongoing ADT; it is part of a PSA trend; or it explains the next step), or the disease state in general at this stage.
1 = Right disease, but generic, a past phase that no longer matters, or a different situation/setting.
0 = Wrong disease or population, or a phase/setting that does not apply to this patient (e.g. screening for a patient with recurrence, active surveillance for metastatic disease).

Rules:
- Words are not enough: a paper sharing drug names or genes but about another cancer (e.g. olaparib in breast cancer) is 0.
- Lab research without patient outcomes (cell lines, molecular mechanisms only) gets at most 1.
- A treatment the patient did not get, in a setting he is not in, is 1 or 0.
- Source type, language and publication date do not change the grade.
- Judge from title, abstract and subjects only.

## Your task
Below are patient situations (CALL) and sources (SOURCE). Grade every source for its call on its own, as if it were the only one: do not rank sources against each other, and do not let one source's grade influence another's.
For each source give a one-sentence reason, then the grade 0, 1, 2 or 3.
Write one JSON object to the output file named in your instructions: {"<KEY>": {"reason": "...", "grade": 0}, ...} with the KEY line of each source copied exactly. Grade every source; no other keys."""
HEADER_QUESTIONS = """You check how well a source fits a prostate cancer patient's situation, for a "For you" section that helps the patient understand where he is now (not medical advice).
The situation is the patient's journey (synthetic, German labels) up to today; the last event, marked CURRENT, is the focus. Older events are context.

First answer four questions per source with "yes" or "no", from the title, abstract and subjects only:
- disease: Is the source about prostate cancer in patients like this one (not another cancer, not another population)?
- stage: Does the source apply to the stage and setting the patient is in today (for example localized disease, recurrence after local treatment, metastatic hormone-sensitive disease, castration-resistant disease)? A source on a stage or setting the patient is not in is "no".
- treatment: If the source is about a treatment or a management strategy: has the patient had it, is he on it, or is it the likely next step? Answer "yes" as well when the source is not about a treatment.
- clinical: Does the source report or review results in patients (not only cell lines, animals or molecular mechanisms)?

Then give the grade:
3 = Fits the focus: the current situation, an ongoing treatment or its side effects, or the likely next step.
2 = Fits the context: an older event that still matters (it defines the disease such as Gleason/stage/metastases/BRCA2; its effects continue such as continence after surgery or bone/heart effects under ongoing ADT; it is part of a PSA trend; or it explains the next step), or the disease state in general at this stage.
1 = Right disease, but generic, a past phase that no longer matters, or a different situation/setting.
0 = Wrong disease or population, or a phase/setting that does not apply to this patient (e.g. screening for a patient with recurrence, active surveillance for metastatic disease).

Rules:
- Words are not enough: a paper sharing drug names or genes but about another cancer (e.g. olaparib in breast cancer) is 0.
- Lab research without patient outcomes (cell lines, molecular mechanisms only) gets at most 1.
- A treatment the patient did not get, in a setting he is not in, is 1 or 0.
- Source type, language and publication date do not change the grade.
- Judge from title, abstract and subjects only.

## Your task
Below are patient situations (CALL) and sources (SOURCE). Judge every source for its call on its own, as if it were the only one: do not rank sources against each other, and do not let one source's answers influence another's.
For each source give the four answers, a one-sentence reason, then the grade 0, 1, 2 or 3.
Write one JSON object to the output file named in your instructions: {"<KEY>": {"disease": "yes", "stage": "no", "treatment": "yes", "clinical": "yes", "reason": "...", "grade": 0}, ...} with the KEY line of each source copied exactly. Judge every source; no other keys."""
ANSWERS = ("disease", "stage", "treatment", "clinical")


def split(point):
    """patient-7-e16 -> (Patient-7, e16); other journeys keep their folder name."""
    journey, event = re.fullmatch(r"(.+)-(e\d+)", point).groups()
    number = re.fullmatch(r"patient-(\d+)", journey, re.IGNORECASE)
    return (f"Patient-{number[1]}" if number else journey), event


def events_until(point):
    journey, focus_id = split(point)
    events = json.loads((ROOT / "patientdata" / journey / "timeline.json").read_text())["events"]
    focus = next(e for e in events if e["id"] == focus_id)
    return [e for e in events if e["date"] <= focus["date"]], focus


def situation(point):
    events, focus = events_until(point)
    lines = []
    for e in events:
        parameters = "; ".join(
            f"{k}={', '.join(map(str, v)) if isinstance(v, list) else v}"
            for k, v in (e.get("parameters") or {}).items()
            if k != "psa_value"
        )
        mark = ">> CURRENT EVENT (focus) " if e is focus else ""
        lines.append(
            f"{mark}{e['date']} [{e['type']}] {e['label']}"
            + (f" ({parameters})" if parameters else "")
        )
    return "\n".join(lines)


def source_text(d):
    subjects = [
        s.get("label") or s.get("id") if isinstance(s, dict) else str(s) for s in d["subjects"][:12]
    ]
    head = f"Type: {d['content_type']}"
    if d["publication_types"]:
        head += f" ({', '.join(d['publication_types'][:4])})"
    if d["language"]:
        head += f", language {d['language']}"
    if d["year"]:
        head += f", {d['year']}"
    parts = [f"Title: {d['title']}", head]
    if subjects:
        parts.append("Subjects: " + "; ".join(filter(None, subjects)))
    parts.append("Abstract/description: " + (d["summary"] or "(none)"))
    return "\n".join(parts)


async def sources(ids):
    url = os.environ.get("DATABASE_URL") or dotenv_values(ROOT / "crawler/.env").get("DATABASE_URL")
    if not url:
        raise SystemExit("DATABASE_URL is not set")
    connection = await asyncpg.connect(url)
    try:
        rows = await connection.fetch(
            """SELECT id, title, content_type, publication_types, language, subjects,
                      left(coalesce(summary, ''), 1800) AS summary,
                      extract(year FROM published_at)::int AS year
               FROM documents WHERE id = ANY($1::text[])""",
            list(ids),
        )
    finally:
        await connection.close()
    return {r["id"]: {**dict(r), "subjects": json.loads(r["subjects"] or "[]")} for r in rows}


def make(pairs_file, out, questions):
    pairs = json.loads((ROOT / pairs_file).read_text())
    out = ROOT / out
    out.mkdir(parents=True, exist_ok=True)
    known = asyncio.run(sources({source for _, source in pairs}))
    by_point = collections.defaultdict(list)
    for point, source in pairs:
        if source in known:
            by_point[point].append(source)
        else:
            print("no such document:", source)
    batches, text, keys = [], "", []
    for point, ids in by_point.items():
        head = f"\n\n# CALL {point}\n## Patient journey up to today\n{situation(point)}\n"
        text += head
        for source in ids:
            block = f"\n## SOURCE\nKEY: {point}|{source}\n{source_text(known[source])}\n"
            if keys and len(text) + len(block) > LIMIT:
                batches.append((text, keys))
                text, keys = head, []
            text += block
            keys.append(f"{point}|{source}")
    if keys:
        batches.append((text, keys))
    header = HEADER_QUESTIONS if questions else HEADER
    for number, (text, keys) in enumerate(batches):
        (out / f"batch-{number:02d}.md").write_text(header + text)
        (out / f"batch-{number:02d}.keys.json").write_text(json.dumps(keys))
    print(len(batches), "batches,", sum(len(keys) for _, keys in batches), "pairs")


def merge(out, target):
    out, target = ROOT / out, ROOT / target
    grades = json.loads(target.read_text()) if target.exists() else {}
    added = 0
    for keys_file in sorted(out.glob("batch-*.keys.json")):
        answer_file = out / keys_file.name.replace(".keys.json", ".json")
        if not answer_file.exists():
            print("missing", answer_file.name)
            continue
        answers = json.loads(answer_file.read_text())
        for key in json.loads(keys_file.read_text()):
            answer = answers.get(key)
            if not answer or answer.get("grade") not in (0, 1, 2, 3) or not answer.get("reason"):
                print("bad or missing grade:", answer_file.name, key)
                continue
            grades[key] = {k: answer[k] for k in ("grade", "reason", *ANSWERS) if k in answer}
            added += 1
    target.write_text(json.dumps(grades, ensure_ascii=False, indent=0))
    print("merged", added, "->", len(grades), "grades")


def export(grades_file, target, about):
    points = collections.defaultdict(lambda: collections.defaultdict(list))
    for key, answer in json.loads((ROOT / grades_file).read_text()).items():
        point, source = key.split("|", 1)
        points[point][str(answer["grade"])].append(source)
    result = {
        point: {
            "as_of": events_until(point)[1]["date"],
            "grades": {g: " ".join(sorted(by_grade[g])) for g in "3210" if g in by_grade},
        }
        for point, by_grade in sorted(
            points.items(), key=lambda p: [int(n) for n in re.findall(r"\d+", p[0])]
        )
    }
    (ROOT / target).write_text(
        json.dumps({"version": 1, "about": about, "points": result}, ensure_ascii=False, indent=2)
        + "\n"
    )
    print(
        len(result), "points,", sum(len(g) for p in points.values() for g in p.values()), "grades"
    )


if __name__ == "__main__":
    command, *arguments = sys.argv[1:] or [""]
    if command == "make" and len(arguments) in (2, 3):
        make(arguments[0], arguments[1], "--questions" in arguments[2:])
    elif command == "merge" and len(arguments) == 2:
        merge(*arguments)
    elif command == "export" and len(arguments) == 3:
        export(*arguments)
    else:
        raise SystemExit(__doc__)
