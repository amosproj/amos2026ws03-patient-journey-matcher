# Benchmarking metrics and method

For #89: how we evaluate the matching approaches today, whether the metrics are the right ones, whether the method holds, and what to change, given that nobody on the team is a domain expert and the documents cannot all be graded. The grading rules and the runner are in [matching evaluation](matching-evaluation.md). The approaches are compared on [benchmark v1](benchmark-dataset.md) of #90; the results are in the [approach comparison](approach-comparison.md) (#70).

## Result

- The main score is nDCG@10. Sources are graded 0 to 3, and the grades 0, 1, 2, 3 count 0, 1, 3, 7 (2^grade − 1), so a grade 3 counts more than twice as much as a grade 2. The score is higher the closer the best sources are to the top of the first 10. It is divided by the score of ten sources of grade 3 instead of the best graded list, so it does not change when other sources get graded ([the metric we use](#the-metric-we-use)).
- A change to an approach is kept only if three values (guards) do not get worse:
  - results on the wrong disease or stage in the first 10
  - precision@5, the share of fitting sources in the first 5
  - the controlled pairs: two journeys that differ in one fact must get results that differ in a known way
- Response time is only reported: AIlixir said results don't need to be returned in real time.
- Five candidates for the main score were compared on our data:
  - nDCG@10 with gain 7, 3, 1 for the grades 3, 2, 1 (chosen)
  - nDCG@10 with gain 3, 2, 1, the plain grades
  - nDCG@10 on fitting or not (grades 2 and 3 fit, the rest do not)
  - precision@5
  - precision@10

  The two graded nDCG@10 variants separate two approaches most clearly. We keep 7, 3, 1 because the runner and all earlier results use it.
- TREC Clinical Trials, the closest public benchmark, uses graded relevance, nDCG@10 as the main score and precision@5 too, and we found no metric that would tell us more ([literature](benchmarking-metrics/literature.md)).
- The method needs four fixes: one LLM judge per comparison, tests that count patients because the points of one patient are not independent, the fixed divisor above, and all approaches on the same documents ([weak points](benchmarking-metrics/weak-points.md)). The new divisor does not change which of graph and keyword wins in ten published comparisons ([divisor](benchmarking-metrics/weak-points.md#3-the-runners-ndcg10-depends-on-what-was-graded)).
- Two checks need no grades: papers a guideline cites for another stage count as wrong results, and the controlled pairs ([evaluating without expert grades](benchmarking-metrics/without-expert-grades.md)).
- Benchmark v1 fits the method. It brings journeys no approach was tuned on, a locked split, a frozen snapshot of the documents and a fixed jury of three LLM judges. Still open: the judges' flags for wrong results, and the guideline papers, which are not in its snapshot ([benchmark v1](#benchmark-v1)).
- The method finds clear differences but not small ones. On the 10 graded prostate cancer patients it reliably finds differences of 0.05 to 0.10 nDCG@10; on benchmark v1, with 19 journeys and one or two points each, 0.07 to 0.12 ([does the method hold](#does-the-method-hold)).
- We cannot say how good the results are for a patient. No method without experts or users can.

## The metric we use

One number to improve, three that must not get worse.

| Role | Metric | Why |
|---|---|---|
| Target | nDCG@10, where the grades 0, 1, 2, 3 count 0, 1, 3, 7, divided by the score of ten sources of grade 3 | Of five candidates, the two graded nDCG@10 variants separated two approaches most clearly, and unlike precision it rewards the order within the first 10 |
| Guard | Results on the wrong disease or stage in the first 10: grade 0 today; the judges' flags for wrong disease or population and wrong phase or setting once `benchmark.json` keeps them | These confuse a patient, and nDCG@10 hardly sees them: a grade 0 earns nothing, a grade 1 earns 1 of the 7 points of a grade 3 |
| Guard | Precision@5: the share of the first 5 with grade 2 or 3 | Covers the few cards the app shows, and two judges agree most on its line between grade 1 and 2 (88 to 95 %) |
| Guard | Controlled pairs passed | Needs no grades, so it does not depend on the LLM judge |
| Reported | Response time: the median (p50) and the time 95 % of calls stay under (p95) | Not a guard: AIlixir said results don't need to be returned in real time |

A change to an approach is kept when all of this holds:

1. All variants run on the same documents and points, one judge model with one prompt grades them, and every source in each first 10 has a grade.
2. nDCG@10 rises on the journeys the change was chosen on (`dev` of benchmark v1) and on the locked ones (`holdout`), and the test over patients across all journeys of the benchmark puts the rise beyond chance (p < 0.05: with equal variants, a rise this large would come up in fewer than 5 of 100 cases). The test takes each patient's mean difference, flips its sign at random and looks how often chance alone gives so large a mean (sign-flip test). Comparing more than two variants at once makes false differences more likely, so their p-values are corrected for it ([Otero et al.](https://arxiv.org/abs/2501.03930), Benjamini-Hochberg).
3. No guard gets worse beyond chance.

When the AI-based approach is compared, the scores are also computed from the votes of each judge alone, and a difference counts only if it holds for each of them. Benchmark v1 keeps the three votes of every grade, one per vendor, so this needs no new grades. In rankings of 30 to 50 systems, LLM judges placed LLM-based re-rankers 9 to 17 places too high ([Fröbe et al.](https://doi.org/10.1145/3726302.3730218)); that the same holds for embedding models is our assumption. A bias of one vendor shows in this check, a bias all LLM judges share does not; only the controlled pairs are free of the judges.

If nDCG@10 does not move beyond chance, the variants count as equal and the simpler one stays. Means are also reported per disease area of benchmark v1, as a description: with two or three journeys per area they cannot carry a test. Scores on Patient-1 to Patient-10 (local database) and on benchmark v1 (its snapshot) are never averaged together.

**Why nDCG@10 is the target.** Five candidates on the same lists of 2026-11-29: keyword, graph, and both combined by rank fusion ("fused"), with the timeline as input.

| Candidate | How clearly it separates fused from graph (t) | Points where fused and keyword tie | Keyword minus graph, with the graph or the keyword round's grades |
|---|---:|---:|---|
| nDCG@10, gain 7, 3, 1 (ours) | 3.3 | 2 % | 0.013 or 0.065 |
| nDCG@10, gain 3, 2, 1 | 3.8 | 2 % | 0.018 or 0.057 |
| nDCG@10, fitting or not | 2.5 | 11 % | 0.021 or 0.065 |
| Precision@5 | 2.1 | 42 % | 0.029 or 0.076 |
| Precision@10 | 1.7 | 26 % | 0.009 or 0.050 |

t is the mean difference over the 10 patients divided by its standard error: the larger, the clearer the difference. "Fitting or not" counts grades 2 and 3 as fitting and the rest as not. The last column uses, for the 697 pairs that two earlier grading rounds both graded, the grade of one round or the other ([the judge is not fixed](benchmarking-metrics/weak-points.md#1-the-llm-judge-is-not-fixed)).

- **It is the most sensitive.** nDCG@10 with grades separates fused from graph with t above 3, precision@5 with 2.1. Precision@5 gives two approaches the same score at 42 % of the points, so small tuning steps would not show.
- **No candidate is safe from a change of judge.** For every one of them, the gap between keyword and graph moves by 0.04 to 0.05 with the other round's grades. So one judge per comparison is a condition, and a coarser metric would not replace it.
- **The gain 7, 3, 1 stays.** The gain 3, 2, 1 separates fused from graph a little more clearly (t 3.8 against 3.3) and fused from keyword a little less (1.6 against 1.8). That is no reason to leave the gain that the runner and all earlier results use.
- **The divisor is fixed.** nDCG divides by the score of the best possible first 10. Nobody knows that list in a database that keeps growing, so the runner takes the best order of the sources graded so far, which changes with every grading round. We divide by the score of ten sources of grade 3 instead. On the prostate cancer points this changes no result, because 126 of 129 points already have ten known sources of grade 3: keyword 0.557, graph 0.544, fused 0.597 instead of 0.598, the same t. But the score no longer depends on what else was graded: if only the first 10 of keyword and graph had grades, the runner would give keyword 0.644, the fixed divisor still 0.557. A point with fewer than ten fitting sources cannot reach 1, which costs nothing when approaches are compared on the same points. On benchmark v1 the divisor matters more: 25 of its 37 points have fewer than ten sources of grade 3 (median 8), and there the runner divides by less, on average by 16 %.
- **It needs the guards.** nDCG@10 rewards grade 3 most: in the [keyword tuning](keyword-tuning.md#results) a higher focus weight raised it a little and also brought more results on the wrong setting.

The controlled pairs run with [`scripts/controlled-pairs.mjs`](../scripts/controlled-pairs.mjs), and [`scripts/judge.py`](../scripts/judge.py) makes the batches for the LLM judge. The runner reports the fixed divisor as `ndcg_10_fixed`, and `pnpm compare` adds the test over patients and the scores per judge ([approach comparison](approach-comparison.md#add-a-variant)). The judge's answer on disease and stage is counted for one judge of the jury ([more variants with one judge](approach-comparison.md#more-variants-with-one-judge)); for the jury a wrong result is still a source with grade 0 ([judge check](benchmarking-metrics/without-expert-grades.md#signal-3-what-llm-grades-can-carry)).

## Does the method hold?

The concerns raised while choosing the method, and what answers them.

| Concern | Why the method still holds | What stays open |
|---|---|---|
| Nobody on the team is a domain expert. Most results look fitting, but we cannot tell the best one | The judge checks a source against the journey, on facts anyone can verify: two models agree on the disease in 100 % and on the stage in 93 %. Where approaches differ clearly, LLM grades put them in nearly the same order as people do (0.89 on the [TREC 2024 RAG track](benchmarking-metrics/weak-points.md#5-no-expert-has-checked-the-grades), where 1 is the same order). Benchmark v1 takes the median of three judges of three vendors, whose agreement is 0.89 where 1 is full agreement | Between close approaches the order is unreliable (0.56 among the 15 best runs), and no person has checked our grades |
| The database is too large to grade | Only what an approach shows gets a grade: points × 10 × approaches, however large the database | Recall: whether the best paper in the database was found |
| The best possible first 10, which nDCG divides by, is unknown and changes as the database grows | The divisor is fixed at the score of ten sources of grade 3. On our points the results stay the same, and a score no longer moves with what else was graded | A point with fewer than ten fitting sources cannot reach 1, so means are reported per disease group |
| A grade holds for one journey, and all journeys are synthetic | A change counts only if it holds on the `holdout` journeys of benchmark v1, which no matcher was tuned on. The controlled pairs need no grades, so they also check journeys nobody graded | Real journeys are not covered. At most the order of the approaches carries over to them, not the scores |
| Many grades on few journeys tune the approaches to those journeys | Every test runs over patients, not points. More journeys with a few points each beat more points of the same journeys, and benchmark v1 adds 19 journeys in nine disease areas (table below) | On Patient-1 to Patient-10, differences of 0.05 to 0.10 nDCG@10 are detected reliably; on benchmark v1, 0.07 to 0.12 |
| Does the method hold at all? | It is the method of TREC Clinical Trials with an LLM in place of people. The tuning steps measured so far, keyword from 0.54 to 0.72 and graph from 0.145 to 0.631, are several times the smallest difference that can be detected | Small tuning steps and a change of judge are within the noise. How good the results are for a patient needs an expert or users |

**What the score covers.** A grade belongs to one point of one journey, so the score says how an approach does on the journeys we graded: ten synthetic prostate cancer journeys, a few points of 18 other cases, and the 37 points of benchmark v1 on 19 journeys in nine disease areas. Even among those the better approach changes with the patient: graph is ahead of keyword for 3 of the 10 patients and behind for 7, for 4 of them by less than 0.03 (from −0.21 to +0.14 nDCG@10).

**How large a difference must be to be detected** by the test over patients in 8 of 10 cases, estimated from the spread within and between our patients (fixed divisor, timeline as input):

| Journeys | Fused against graph | Fused against keyword | Graph against keyword |
|---|---:|---:|---:|
| Patient-1 to Patient-10: 10 journeys × 13 points | 0.054 | 0.065 | 0.101 |
| Benchmark v1: 19 journeys, 37 points | 0.072 | 0.085 | 0.124 |
| Its `holdout` alone: 9 journeys, 17 points | 0.116 | 0.137 | 0.199 |
| Benchmark v1 with four points per journey | 0.056 | 0.067 | 0.099 |

- Two more points per benchmark journey, 36 points and at most 1,440 pairs for the jury, lower the smallest detectable difference by about a fifth. The `holdout` alone confirms only large changes, so the test runs over all journeys of the benchmark and the direction is checked on both splits.
- The table assumes that the journeys spread like Patient-1 to Patient-10, the only ones with saved lists of all approaches per point. The spread of benchmark v1 can be measured from the results of its `pool` step.
- A change of judge moves the gap between keyword and graph by 0.05, as much as a real effect, so one judge per comparison is a condition.
- The controlled pairs need no grades, so they can run on journeys nobody graded. On Patient-11 to Patient-20, which stay without grades, 9 pairs built by script from the facts in the journeys gave the same picture as on the graded ones ([controlled pairs](benchmarking-metrics/without-expert-grades.md#signal-2-controlled-pairs)).

## Benchmark v1

Benchmark v1 of #90 is the dataset this method runs on. How it meets the proposals of this page:

| Proposal | Benchmark v1 | Open |
|---|---|---|
| Journeys no approach was tuned on; more journeys rather than more points | 19 new journeys in nine disease areas, two of them prostate cancer, with edge cases such as a second disease or a revised diagnosis | One or two points per journey, 37 in total |
| A locked set | `dev`: 10 journeys, 20 points; `holdout`: 9 journeys, 17 points; tuning uses `dev` only | |
| All approaches on the same documents | A frozen snapshot of 10,000 documents of the full corpus of 2026-11-29, each with a hash; `pool` runs all four matchers on it | Its candidates come from keyword, a MeSH search per diagnosis and BM25, none from the AI-based approach, which still brought 264 of the 966 graded pairs that no other matcher returned |
| One fixed judge that sees neither approach nor rank | Three LLM judges of three vendors and one rule: the median of three votes within one grade, else a fourth judge. All three agree on 64 % of 966 pairs; Krippendorff's α, which is 1 for full agreement, is 0.89 | |
| Every source in each first 10 graded | `judged_10` is 1 for all four matchers | A changed matcher needs the jury for its new sources |
| A check for a judge's bias towards the AI-based approach | Every grade keeps its three votes, one per vendor, and `pnpm compare` scores with each judge's votes alone | |
| The judge's answer on disease and stage, for the guard on wrong results | Each judge flags wrong disease or population and wrong phase or setting before it grades | The flags are not kept in `benchmark.json` |
| nDCG@10 divided by the score of ten grade-3 sources | `ndcg_10_fixed` of the runner | |
| Guideline papers of another stage as wrong results | | 8 of the 379 PDQ papers are in the snapshot, too few for the check |
| Controlled pairs | Six journeys are tagged `negation_trap`, a condition the journey rules out | The rules of `scripts/controlled-pairs.mjs` cover prostate cancer facts only |

The first numbers of PR #102, with the runner's divisor: keyword 0.444, graph 0.372, fused 0.489 and AI-based 0.648 nDCG@10. On 19 journeys only differences of about 0.07 to 0.12 are detected reliably, so the lead of the AI-based approach, 0.16 over fused, is clear, and whether fused beats keyword (0.045) is not. The judges are LLMs, so the check per judge above comes before the lead counts. The [approach comparison](approach-comparison.md) ran that check: the lead holds with the fixed divisor and for each judge.

## Claims and evidence

What this page claims, checked on our own data on 2026-11-29. The data is next to this page: the [guideline papers](benchmarking-metrics/pdq-prostate-papers.json), the [stage at every event](benchmarking-metrics/journey-stages.json), the [judge check](benchmarking-metrics/judge-check.json) with its two prompts, and the [controlled pairs](benchmarking-metrics/controlled-pairs.json). The result lists are local run data, not in the repository.

| Claim | Measured | Verdict |
|---|---|---|
| The grade depends on the judge, mostly between 3 and 2 | Two earlier rounds give the same grade to 66 % of 697 pairs. Counting one round's or the other's grade for them moves keyword from 0.557 to 0.621 nDCG@10. Sonnet and Haiku with the same prompt agree on 75 % | Holds |
| "Fitting or not" and the stage are more stable than the grade | Same side of grade 2: 88 to 95 %. Stage answer of two models: 93 %. Same grade: 63 to 79 % | Holds |
| A metric on "fitting or not" is safer from a change of judge than nDCG@10 | The gap between keyword and graph moves by about 0.05 for both with the other round's grades | Does not hold |
| Asking for facts first makes the grade more stable | Sonnet and Haiku agree on the grade in 75 % without the questions, in 73 % with them | Does not hold. The answers are stable, the grade is not more so |
| The points of one patient are not independent | The uncertainty range over patients is 1.4 times as wide as over points | Holds, less than we assumed |
| The stage can be read from the journey without medical judgment | Three LLM labelers give the same stage for 187 of 189 events | Holds for models. No person checked |
| A paper the guideline cites for another stage is a wrong result | Fitting in 1 of 40 random pairs, and in 1 % of 171 pairs that approaches returned | Holds |
| A paper the guideline cites for the patient's stage is a good result | Fitting in 6 of 26 random pairs, in 9 of 24 with the current treatment as a second key | Does not hold. The stage is too coarse a key |
| Guideline papers separate the approaches | Graph has 41 of the patient's stage in the first 10, keyword 16, but the difference comes from 4 of 10 patients (p = 0.22) | Not beyond chance |
| Controlled pairs give a number per approach | Built by script for 20 journeys: graph passes 18 of 18 pairs, keyword 17. Keyword shows 19 results on a fact the journey denies or does not have, graph none | Holds |

## How we evaluate today

Keyword and graph were tuned the same way: a fixed set of journey points, an LLM that grades every source a ranking puts in its first 10, and nDCG@10 as the number to raise.

| | Keyword (#58) | Graph (#69) | AI-based |
|---|---|---|---|
| Documents | 7,914, the local database | 29,720, a slice of the VM database: prostate cancer papers, graded sources, papers naming a patient drug or gene, 2 % of the rest | 120 synthetic resources |
| Points | 129 from 10 synthetic prostate cancer journeys, every event as the focus, without the middle of a run of identical check-ups and without events after death: 67 to choose a change on (5 patients), 62 to confirm it (5 patients) | The same 129, and 49 points of 18 cases with other diseases | 24 synthetic queries |
| Grades | 9,028 by an LLM, from the journey up to the focus and the title, abstract and subjects of the source | 6,860 by an LLM for the pooled first 10 of graph, keyword and both fused, without seeing the approach or the rank; 1,466 more for other diseases and later comparisons | Draft labels |
| What was tuned | About 150 variants of the ranking, one change each: the weight of the focus (12), the number of context terms (10), negation, a stand-in for a missing full text | The ranking rules, version by version: MeSH evidence, rarity of a concept, state of the disease, dated findings, the care question | The choice of model |
| A change was kept when | nDCG@10 rose on both sets of patients, the uncertainty range over all points (bootstrap interval) stayed above 0, and the guards held | Each version was measured on both sets; the last step with a sign-flip test over patients | |
| nDCG@10 | 0.54 before, 0.72 after | 0.145 before, 0.525 after with a patient graph, 0.631 with a timeline (at commit `03ed881`) | Not comparable |
| Written up in | [Keyword tuning](keyword-tuning.md) | [Graph results](graph-based-matching.md#4-results) | [AI results](ai-matching-results/performance-report.md) |

The loop behind both: measure, read the points that score worst, change one thing, grade every source that is new in a first 10, keep the change only if it holds on the patients it was not chosen on. The grades are in [`matcher/evaluation/`](../matcher/evaluation/); `make benchmark-graph` runs graph, keyword and their fusion on the 129 points ([compare matchers](matching-evaluation.md#compare-matchers)). The script of the keyword variants is not in the repository; the batches for the LLM judge are made with [`scripts/judge.py`](../scripts/judge.py).

What is measured:

| Question | Metric | Where |
|---|---|---|
| Are the best sources at the top? | nDCG@10 (the grades 0, 1, 2, 3 count 0, 1, 3, 7) | [runner](matching-evaluation.md#metrics) |
| Are the few cards the app shows good? | Precision@5, grade 2 or 3 | runner |
| How many results confuse the patient? | Grade 0 in the first 10 | runner |
| Can the score be trusted? | Share of the first 10 with a grade | runner |
| Is there anything useful at all? | Points with a grade 2 or 3 in the first 10 | cross-disease comparison |
| Is a difference more than chance? | Bootstrap over points (keyword), sign-flip test over patients (graph) | not in the runner |
| Was the approach tuned to the test? | Two sets of patients | `set` in the judgment files |
| How fast is it? | p50 and p95 of a `match_journey` call | `make benchmark-graph`, cross-disease comparison |

## Two constraints

| Constraint | Rules out | Still possible |
|---|---|---|
| Nobody on the team is a domain expert, and we do not expect one to grade for us. Most results look fitting to us, but we cannot tell a fitting source from the best one. | A grade for how good a source is. Our LLM judges disagree most between grade 3 and 2, and we cannot settle it. | Facts anyone can check against the journey: the disease, the stage, the treatment. And judgments that experts have published. |
| The production database holds more than 600,000 documents. | Recall: knowing if the best paper in the database was found. | Grading what an approach shows. The effort is points × 10 × approaches and does not grow with the database. TREC Clinical Trials 2021 made 35,832 judgments for a registry of about 375,000 trials. |

## Next steps

The approaches are compared by this method in the [approach comparison](approach-comparison.md) (#70).

**Still to do on benchmark v1.** The first two need the jury of #90 again:

1. **Keep the flags of all three judges in `benchmark.json`,** so the guard on wrong disease or stage counts them and not only grade 0. `pnpm compare --votes` counts those of one judge.
2. **Two more points per benchmark journey** where its events allow: 36 points, at most 1,440 pairs for the jury, lower the smallest detectable difference from 0.07 to 0.12 to 0.06 to 0.10.
3. **Rules for the facts of the benchmark journeys** in the controlled pairs, starting with the six tagged `negation_trap`. Until they exist, only the two checks that must leave the results unchanged apply to them.

**Later**

- The PDQ papers in a next snapshot, and the PDQ summary or the reference lists of guidelines or Cochrane reviews for the other diseases (not tried).
- Measure on the VM how many of the 379 PDQ papers the production database holds, and grade on the production database before the final comparison.
- Try a finer key than the stage (the PDQ subsection of a treatment) before guideline papers count as right results.

## Open questions for AIlixir

- Is a fitting paper that a patient cannot understand a good result? For example, a study that fits the patient's situation exactly but is written in dense medical or academic language. Out of scope for now: our grades say whether a source fits, not whether a patient can read it ([not measured](benchmarking-metrics/weak-points.md#not-measured)).
