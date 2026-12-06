# Evaluating without expert grades

Nobody on the team is a domain expert, and the documents cannot all be graded. Three kinds of evidence need no judgment of ours; each was tried on our data on 2026-11-29. The summary and the metric we use are in [benchmarking metrics and method](../benchmarking-metrics.md).

1. **Sources that experts cite.** A treatment guideline lists the papers that matter for each stage of a disease. An approach must keep the papers of another stage out.
2. **Controlled pairs.** Two journeys that differ in one fact, and a rule for how the results must change.
3. **LLM grades, checked.** What two judges agree on (wrong disease or stage, fitting or not) and what they do not (the exact grade).

## Signal 1: sources that experts cite

PDQ (Physician Data Query) is the cancer information database of the US National Cancer Institute. Its [summary on prostate cancer treatment](https://www.cancer.gov/types/prostate/hp/prostate-treatment-pdq) for health professionals is written and kept up to date by an editorial board for adult cancer treatment. It has one section per stage (I to IV, recurrent disease), and each section cites the studies its recommendations rest on: 379 PubMed papers in total, many with a level of evidence, and 15 named as key references. We need only the PubMed IDs, which are in [`pdq-prostate-papers.json`](pdq-prostate-papers.json).

**Reading the stage from a journey.** Two Sonnet agents and one Haiku agent labelled every event of the ten journeys on their own: no diagnosis yet, localized, or advanced (metastases, a recurrence after treatment, castration-resistant), and the current treatment. All three gave the same stage for 187 of 189 events and the same treatment for 186. The two open events are check-ups at which the PSA starts to rise after surgery. So the stage can be read from the journey; that models agree does not show that a person would, and no person checked. The labels are in [`journey-stages.json`](journey-stages.json).

**Do the guideline papers agree with the LLM grades?** Stages I to III count as localized, stage IV and recurrence as advanced. The first three rows are random pairs of a point and a paper, graded by Sonnet on 2026-11-29, so they do not depend on what an approach found. The last three are pairs that an approach returned, with their earlier grades.

| Sample | Paper cited for | Pairs | Fitting (grade 2 or 3) | Grade 0 |
|---|---|---:|---:|---:|
| Random | Another stage | 40 | 1 (3 %) | 25 (63 %) |
| Random | The patient's stage | 26 | 6 (23 %) | 9 (35 %) |
| Random | The patient's stage and current treatment | 24 | 9 (38 %) | 2 (8 %) |
| Returned by an approach | Another stage | 171 | 1 % | 82 % |
| Returned by an approach | The patient's stage | 231 | 51 % | 20 % |
| Returned by an approach | The patient's stage and current treatment | 93 | 72 % | 0 % |

- **A paper of another stage is a wrong result.** 1 of 40 fits, and asked directly, the judge says in 40 of 40 that the paper does not apply to the patient's stage (Haiku: 39 of 40).
- **A paper of the patient's stage is not a good result by itself.** Three stage groups are too coarse: a radiotherapy trial is cited for localized disease and does not fit a patient under active surveillance. With the current treatment as a second key it is 38 %. Papers that an approach returned fit more often, because the approach has chosen them.
- So these papers work as a check for wrong results and not as a list of right ones. Where the judge and the guideline differ, we cannot say which is right.

**On the approaches.** 104 points with a diagnosis, timeline as input, the local database with all 379 papers:

| Approach | Papers of another stage in the first 10 | In the first 30 | Papers of the patient's stage in the first 10 | In the first 30 |
|---|---:|---:|---:|---:|
| Keyword | 2 | 8 | 16 | 37 |
| Graph | 1 | 4 | 41 | 103 |
| Both fused | 1 | 5 | 19 | 74 |

- All three already keep papers of another stage out: 1 or 2 in 1,040 places. The check guards against a change that breaks this; it does not separate these approaches.
- Graph returns more papers of the patient's stage, but the difference comes from patients 6, 7, 8 and 10, and the sign-flip test over patients gives p = 0.22 for the first 10 and 0.11 for the first 30, so both can be chance.

What to use:

| Metric | Use |
|---|---|
| Guideline papers of another stage in the first 10 | Yes: wrong results, without a grade, where the corpus holds the papers |
| Papers on a treatment before and after it starts | Yes, as a [controlled pair](#signal-2-controlled-pairs) |
| Share of the guideline papers that are in the database | Yes, for the crawler. Not tried: the production database is not measured |
| Guideline papers of the patient's stage in the first 10 | No, until a finer key than the stage is tried |

**Limits.**

- **The referee is an LLM.** The agreement above is between the guideline and LLM judges, not with a clinician.
- **Original studies, few reviews.** By PubMed publication type 40 of the 379 PDQ papers are reviews, against 35 % of keyword's and 41 % of graph's first 10. A good review in the first 10 is rarely among the guideline papers.
- **For clinicians, in English, on PubMed.** No videos, podcasts or Zenodo records, and nothing on whether a patient can read the source.
- **Not in benchmark v1.** Its snapshot (PR #102) holds 8 of the 379 papers, so the check runs on the local database and not on the benchmark.
- **Never tune on it.** The graph research already cites this PDQ page for staging, so prostate cancer is not an untouched test for the graph approach.
- **Other diseases.** PDQ summaries exist for cancers only. For other diseases the reference lists of guidelines and Cochrane reviews are an option, for example through [OpenAlex](../sources/openalex.md), as the CLEF eHealth collections for [systematic reviews](https://ceur-ws.org/Vol-2380/paper_250.pdf) do. We did not try it.

## Signal 2: controlled pairs

Change one fact of a journey and check that the results move as they must. The check is a rule, not a grade, so anyone can verify it, and it needs a journey and no grades.

```sh
node --env-file=.env scripts/controlled-pairs.mjs                         # all journeys
node --env-file=.env scripts/controlled-pairs.mjs Patient-11 Patient-12
```

It runs every matcher the server offers: keyword, graph, their fusion, and the AI summary approach when `SEMANTIC_MODEL` is set.

[`scripts/controlled-pairs.mjs`](../../scripts/controlled-pairs.mjs) builds the pairs from the fields of an event in `timeline.json` and matches both versions with `as_of` at the date of that event:

| Fact in the journey | Changed copy | Titles counted in the first 10 |
|---|---|---|
| `parameters.finding` names metastases | The finding says "Kein Nachweis von Fernmetastasen" and the metastasis flags are removed; the reverse if the finding denies them | naming metastases |
| `parameters.genetics` holds a mutation | Label and finding say that no pathogenic mutation was found, `genetics` is removed | naming olaparib, PARP or BRCA |
| `parameters.psa_event` is `castration_resistance` | The event becomes a stable check-up with the label of the patient's last check-up | naming castration resistance |
| Any event | Another `patient_id`; the events in reverse order | all: the first 10 must stay the same |

The first three rules come from facts of the prostate cancer journeys; on journeys of other diseases only the last row applies until rules for their facts are added. Benchmark v1 (PR #102) tags six journeys with `negation_trap`, a condition the journey rules out; they are the first candidates for such rules.

A pair passes when the version with the fact has more such titles than the version without. The guideline papers were too few in the first 30 to count, so the check is a word in the title.

**Measured** on 2026-11-29 on the 20 prostate cancer journeys (18 pairs, 368 events; [`controlled-pairs.json`](controlled-pairs.json)):

| Change | The results must | Keyword | Graph |
|---|---|---|---|
| A finding on metastases denied or stated (12 pairs) | show fewer results on metastases when the finding denies them | 48 titles with the finding, 15 without; 11 of 12 pairs pass | 92 and 0; 12 of 12 |
| A mutation or castration resistance taken out (6 pairs) | drop the results on it | 28 titles with the fact, 4 without; 6 of 6 | 46 and 0; 6 of 6 |
| Another patient ID | stay the same | the same first 10 at 368 of 368 events | 368 of 368 |
| The events in reverse order | stay the same | 361 of 368 | 364 of 368 |
| The same journey as a timeline and as a patient graph | share most of the first 10 | 12 % shared | 42 % |
| `as_of` before a treatment starts | show fewer guideline papers on that treatment than while it runs | 0.17 per point before, 0.58 during | 0.00 and 0.94 |
| The same drug, another disease | keep the paper on the other disease out of the first 30 | not run | all four control papers out ([cross-disease evaluation](../graph-based-matching.md#4-results)) |

The last three rows come from existing lists and from `controls` in [`disease-cases.json`](../../matcher/evaluation/disease-cases.json), not from the script.

- Graph shows no result on a fact the journey denies or does not have. Keyword shows 19 in 180 places.
- Journeys without grades give the same picture. On Patient-11 to Patient-20, which nobody graded, both approaches pass 9 of 9 pairs, and keyword shows 11 such results in 90 places, graph none.
- For the same patient given as a patient graph, keyword returns a mostly different first 10, and it shows guideline papers on a treatment before the treatment starts.
- The order in which the events are listed should not matter and does at a few events.

Testing without a known right answer is established as metamorphic testing, also [for search engines](https://ro.uow.edu.au/eispapers/5699), and as [CheckList](https://arxiv.org/abs/2005.04118) for language models, with the same two kinds of test: a change that must not matter and a change that must move the result in a known direction.

## Signal 3: what LLM grades can carry

150 pairs were graded on 2026-11-29 by Sonnet and by Haiku, each with the prompt of the keyword round and with a second prompt that first asks four yes-or-no questions: the patient's disease, the stage, a treatment the patient has had or is about to get, results in patients. Haiku graded 119 of the pairs with the first prompt. Pairs, grades and both prompts are in [`judge-check.json`](judge-check.json).

| Compared | Pairs | Same grade | Within one | Same side of grade 2 | Same on grade 0 |
|---|---:|---:|---:|---:|---:|
| Sonnet, the two prompts | 150 | 79 % | 100 % | 95 % | 89 % |
| Haiku, the two prompts | 119 | 76 % | 100 % | 88 % | 96 % |
| Sonnet and Haiku, grade only | 119 | 75 % | 99 % | 89 % | 94 % |
| Sonnet and Haiku, questions first | 150 | 73 % | 99 % | 88 % | 92 % |

Sonnet and Haiku gave the same answer on the disease in 100 %, on results in patients in 95 %, on the stage in 93 % and on the treatment in 89 %.

- **Judges almost never differ by more than one grade, and often by one.** The exact grade is the unstable part; "fitting or not" holds in 88 to 95 %.
- **The questions do not make the grade more stable.** [Farzi and Dietz](https://arxiv.org/abs/2507.09488) report that grading by criteria can bring the order of systems closer to that of people; between our two judges it changed nothing.
- **The answers are more stable than the grade, and a teammate can check them** against the journey and the abstract. The stage answer also matches the guideline: "no" for 40 of 40 papers of another stage.
- **Grade 0 is not a clean count of wrong results.** Of the 40 papers of another stage, the grade-only prompt gave 25 a 0 and 14 a 1; with the questions first 33 got a 0. The scale allows both: "a setting that does not apply" is 0, "a different setting" is 1.

**Proposal.**

- Keep the four questions in the judge's prompt, and count results on the wrong stage by the stage answer next to grade 0.
- Keep precision@5 as a guard next to nDCG@10 ([the metric we use](../benchmarking-metrics.md#the-metric-we-use)).
- Grade on the production database before the final comparison. With 600,000 documents the first 10 hold other papers than on a slice, and approaches lose differently with size: embeddings lose more than word matching ([Reimers and Gurevych](https://aclanthology.org/2021.acl-short.77)). The cost is bounded: 129 points × 10 results × 3 approaches is at most 3,870 pairs.

**Pilot: do judges agree more when comparing two papers directly?** We selected one pair at each of the 30 visits across ten synthetic patients with at least two PubMed papers graded individually by both Sonnet and Haiku. A hash of the visit and source IDs chooses the pair without using the grades. On these pairs, the existing grade-only judgments imply the same preference at 22 of 30 visits (73%): both pick the same paper at 18 and both imply a tie at four. At the other eight visits, one judge implies a tie and the other prefers one paper. The judges never prefer opposite papers in this sample.

For the direct comparison, each judge reads the journey through the visit and the two sources, then chooses A, B or tie. The first pass measures agreement. A fresh session with both sources reversed measures each judge's consistency. Report how many visits gain or lose agreement relative to the grades and distinguish ties from opposite choices. This is a descriptive pilot: several visits belong to the same patient, the original sample includes deliberately difficult cases, and agreement alone cannot establish clinical relevance. Direct votes are pending.

From the repository root, run `cd crawler && uv run python ../scripts/pairwise-judge.py make` to write the blinded packets to `out/pairwise/`. Only public record IDs go to PubMed. The packets use the current titles, subjects and first 1,800 characters of the abstracts. Some historical grades used shorter abstracts, so a change in agreement could also reflect a difference in the source text. For a comparison that isolates the judging method, repeat individual grading on the same text with the same model versions. Give each judge only one packet per session and record its model version. Save its JSON responses beside the packets as `sonnet-first.json`, `haiku-first.json`, `sonnet-repeat.json` and `haiku-repeat.json`. Run the same command with `score` in place of `make` to compare the answers. See [Carterette et al.](https://www.cs.cmu.edu/~pbennett/papers/HereOrThere-ECIR-2008.pdf) for direct preference judgments and [Arabzadeh and Clarke](https://arxiv.org/abs/2504.12558) for a comparison of LLM judgment methods.
