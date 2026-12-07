# Comparison of the matching approaches

For #70: the four matchers that `match_journey` offers, compared on [benchmark v1](benchmark-dataset.md) by the method of [benchmarking metrics](benchmarking-metrics.md). Measured on the matcher VM: the ranking on 2026-12-04, the response time and the controlled pairs of all five variants on 2026-12-05. The ranked lists and the numbers of the tables are in [`approach-comparison/`](approach-comparison/), so a new model or approach can be added as one more variant ([add a variant](#add-a-variant)). The short version for stakeholders is the [summary](approach-comparison-summary.md).

![nDCG@10 by variant: the AI summary approach with Qwen 0.563 and with BGE-M3 0.469, the fusion of graph and keyword 0.411, keyword 0.381, graph 0.309; the votes of each judge alone give the same order.](approach-comparison/figures/quality.svg)

## Result

- **The AI summary approach with Qwen ranks best.** Its nDCG@10 is 0.563, against 0.469 for the same approach with the encoder BGE-M3, 0.411 for the fusion of graph and keyword, 0.381 for keyword and 0.309 for graph. The lead over each of them is beyond chance, holds on both sets of journeys and holds with the votes of each judge alone.
- **BGE-M3 comes second, but is not clearly ahead of the variants without a model.** The jury puts it ahead of keyword and graph, but GPT-6.1 Sol alone does not, and the method asks that a lead of an AI-based variant holds for each judge. Whether it beats the fusion is open. Its new sources were graded later by the three judges of the jury ([later variants](#later-variants)). It also fails 8 of the 18 controlled pairs, a guard of the method.
- **Keyword, graph and their fusion are close.** The fusion is ahead of graph beyond chance. Between keyword and graph, and between the fusion and keyword, the benchmark cannot tell.
- **Keyword shows the most results on a wrong disease or situation:** 36 % of its first 10, against 18 to 30 % for the others.
- **Only the AI summary approach is slow on the full database.** On 769,141 documents its median response time is 3.8 s with Qwen and 3.7 s with BGE-M3, because it has no vector index. Keyword, graph and the fusion answer in 0.17 to 0.28 s.
- **Each approach fails in its own way.** Keyword takes lab values and symptoms for the topic, graph returns nothing without a diagnosis it knows, the fusion is pulled down by the weaker part, and the AI summary approach returns the right drug in the wrong disease ([failure modes](#strengths-weaknesses-and-failure-modes)).
- **Four variants pass the check that needs no LLM judges, BGE-M3 does not.** When a journey denies a finding or loses a fact, the AI summary approach with Qwen and graph pass all 18 pairs, keyword and the fusion 17, the AI summary approach with BGE-M3 only 10. Of the four, Qwen keeps the most results on such a fact, and graph nearly none ([controlled pairs](#controlled-pairs)).
- **The approaches find different sources.** The first 10 of two approaches overlap by 7 to 11 %. Compared without the fusion, the AI summary approach brings 151 fitting sources that neither keyword nor graph has, keyword 97 and graph 90.

## Setup

| | |
|---|---|
| Variants | `keyword`, `graph`, their fusion `graph_keyword`, and `ai_summary` with the encoders Qwen3-Embedding-0.6B (`ai_summary-qwen`) and BGE-M3 (`ai_summary-bge`). A variant is an approach with its settings; for the AI summary approach, with its model |
| Code | `main` at `6e2ba1d`, with default settings |
| Request | `match_journey` over MCP with the `timeline.json` of the journey, the `as_of` of the point and `limit` 10 |
| Ranking quality | The 37 points of benchmark v1 (19 journeys, nine disease areas) on its snapshot of 10,000 documents. Every source in a first 10 has a grade of the benchmark's jury of three LLM judges; the sources that only BGE-M3 returned got theirs later from the same three ([later variants](#later-variants)) |
| Response time | On the snapshot and on the full database of the VM with 769,141 documents. Only the response time and the controlled pairs are measured there: the grades hold for the snapshot only |
| Machine | The matcher VM: 16 virtual cores (AMD EPYC Genoa), 31 GB of memory, PostgreSQL 18 in Docker with its default memory settings. The AI summary approach encodes each query on the GPU VM |

## Ranking quality

nDCG@10 is the main score, with the fixed divisor: 1 means ten sources of grade 3. Precision@5 is the share of the first 5 with grade 2 or 3, off-target@10 the share of the first 10 with grade 0 ([metrics](matching-evaluation.md#metrics)).

| Variant | nDCG@10 | `dev` (20 points) | `holdout` (17 points) | Precision@5 | Off-target@10 | Points without a fitting source |
|---|---:|---:|---:|---:|---:|---:|
| `ai_summary-qwen` | 0.563 | 0.540 | 0.590 | 0.611 | 0.178 | 2 |
| `ai_summary-bge` | 0.469 | 0.464 | 0.475 | 0.535 | 0.295 | 3 |
| `graph_keyword` | 0.411 | 0.408 | 0.413 | 0.503 | 0.257 | 1 |
| `keyword` | 0.381 | 0.370 | 0.394 | 0.449 | 0.359 | 4 |
| `graph` | 0.309 | 0.353 | 0.257 | 0.405 | 0.216 | 7 |

A fitting source has grade 2 or 3. The divisor of the runner, the best order of the graded sources of a point, grows with every source graded later, so its scores are only in `comparison.json`. With it PR #102 reported 0.648, 0.489, 0.444 and 0.372 for the first four, in the same order.

![The first 10 of all points by grade: the AI summary approach holds 176 results of grade 3 and 66 of grade 0 with Qwen and 136 and 109 with BGE-M3, keyword 107 and 133.](approach-comparison/figures/grades.svg)

**Is a difference more than chance?** The sign-flip test over the 19 journeys, with the p-values corrected for the ten comparisons. On 19 journeys only differences of about 0.07 to 0.12 can be detected reliably ([why](benchmarking-metrics.md#does-the-method-hold)).

![Difference in nDCG@10 per journey, each variant against the next: Qwen is ahead of BGE-M3 in 15 of 19 journeys, BGE-M3 ahead of the fusion in 12, the fusion ahead of keyword in 11, keyword ahead of graph in 12.](approach-comparison/figures/journeys.svg)

| Difference in nDCG@10 | All points | `dev` | `holdout` | Journeys where the first is higher / lower | p, corrected | With each judge alone |
|---|---:|---:|---:|---:|---:|---|
| `ai_summary-qwen` − `ai_summary-bge` | +0.094 | +0.076 | +0.115 | 15 / 4 | 0.007 | Holds: 0.004 to 0.018 |
| `ai_summary-qwen` − `graph_keyword` | +0.152 | +0.131 | +0.177 | 15 / 4 | 0.006 | Holds: 0.004 to 0.015 |
| `ai_summary-qwen` − `keyword` | +0.182 | +0.170 | +0.197 | 17 / 2 | <0.001 | Holds: 0.002 or less |
| `ai_summary-qwen` − `graph` | +0.254 | +0.187 | +0.333 | 16 / 3 | 0.002 | Holds: 0.002 to 0.006 |
| `ai_summary-bge` − `graph_keyword` | +0.059 | +0.055 | +0.062 | 12 / 7 | 0.167 | Not beyond chance |
| `ai_summary-bge` − `keyword` | +0.088 | +0.094 | +0.082 | 12 / 7 | 0.041 | For two of three: 0.024, 0.026, 0.066 |
| `ai_summary-bge` − `graph` | +0.160 | +0.111 | +0.218 | 13 / 6 | 0.012 | For two of three: 0.006, 0.011, 0.066 |
| `graph_keyword` − `graph` | +0.101 | +0.055 | +0.156 | 15 / 4 | 0.021 | For two of three: 0.006, 0.018, 0.066 |
| `graph_keyword` − `keyword` | +0.030 | +0.038 | +0.020 | 11 / 6 | 0.377 | Not beyond chance |
| `keyword` − `graph` | +0.072 | +0.017 | +0.136 | 12 / 7 | 0.232 | Not beyond chance |

- **The guards.** Off-target@10 is higher for keyword than for Qwen, the fusion and graph beyond chance (corrected p 0.002 to 0.040), and higher for BGE-M3 than for Qwen (0.006); no other two variants differ beyond chance. For precision@5 no difference is beyond chance after the correction; the AI summary approach with Qwen is closest (corrected p 0.111 against keyword and against graph).
- **The judges.** LLM judges may favour AI-based results, so the scores are also computed from the votes of each judge alone. All three put the five variants in the same order:

  | Variant | Jury | Claude Opus 5.5 | GPT-6.1 Sol | Gemini 4 Neon |
  |---|---:|---:|---:|---:|
  | `ai_summary-qwen` | 0.563 | 0.607 | 0.585 | 0.522 |
  | `ai_summary-bge` | 0.469 | 0.507 | 0.486 | 0.438 |
  | `graph_keyword` | 0.411 | 0.446 | 0.441 | 0.374 |
  | `keyword` | 0.381 | 0.413 | 0.405 | 0.340 |
  | `graph` | 0.309 | 0.332 | 0.350 | 0.277 |

  A bias that all three LLM judges share would not show here. Only a clinician's grades or the [controlled pairs](#controlled-pairs) are free of it.

**By disease area.** nDCG@10, with three to six points per area, so this describes and cannot carry a test.

![nDCG@10 by disease area as a heatmap: the AI summary approach is the best variant in eight of nine areas, with Qwen in six and with BGE-M3 in heart and autoimmune; the fusion is best in prostate cancer.](approach-comparison/figures/areas.svg)

| Area (points) | `ai_summary-qwen` | `ai_summary-bge` | `graph_keyword` | `keyword` | `graph` |
|---|---:|---:|---:|---:|---:|
| Prostate cancer (4) | 0.582 | 0.470 | 0.634 | 0.507 | 0.598 |
| Other cancers (4) | 0.715 | 0.568 | 0.466 | 0.392 | 0.396 |
| Heart (4) | 0.601 | 0.630 | 0.365 | 0.309 | 0.431 |
| Diabetes and metabolism (6) | 0.459 | 0.248 | 0.298 | 0.343 | 0.160 |
| Neurology (4) | 0.545 | 0.472 | 0.447 | 0.485 | 0.217 |
| Mental health (4) | 0.538 | 0.365 | 0.313 | 0.311 | 0.218 |
| Lung (3) | 0.680 | 0.632 | 0.510 | 0.304 | 0.427 |
| Autoimmune (4) | 0.452 | 0.532 | 0.360 | 0.367 | 0.362 |
| Infections (4) | 0.577 | 0.455 | 0.384 | 0.409 | 0.076 |

Prostate cancer is the one area where graph and the fusion are ahead: graph was built and tuned on prostate cancer journeys, keyword's term lists were written for them.

## Later variants

The jury graded what the four variants above returned. A variant that comes later returns sources without a grade: BGE-M3, the second encoder of the AI summary approach, had 169 such results among its 370, so the jury's grades placed it anywhere between 0.325 and 0.767. The three judges of the jury therefore graded again, each on its own and blind: for every point its whole pool and the new sources, 1,135 pairs, with the [prompt of the jury](../matcher/evaluation/benchmark/v1/judge-prompt.md) word for word ([steps](benchmark-dataset.md#grades-for-later-variants)). Each call saw only its point: the subagents of Claude Code got a few lines on reading their batch and writing their answer before the prompt and were told to read nothing else, and the two CLIs got the prompt and the batch in the call, in an empty folder. The votes are in the files `votes-<judge>.json` of [benchmark v1](../matcher/evaluation/benchmark/v1/), with the flags each judge set and the phrase it relied on.

**Do they grade as in the jury?** Each judge against its own votes in the jury, on the 966 pairs it graded there. The bar was set before the runs: a weighted kappa of 0.88, the lowest between two judges of the jury. Passing it shows that the grades fit, not that the model is the same: the settings the jury ran with are not known.

| Judge | How it ran | Same grade | Within one grade | Weighted kappa |
|---|---|---:|---:|---:|
| Claude Opus 5.5 | Claude Code, one fresh subagent per point | 82 % | 99.7 % | 0.922 |
| GPT-6.1 Sol | Codex CLI, reasoning effort xhigh from its configuration | 89 % | 99.1 % | 0.953 |
| Gemini 4 Neon | Antigravity CLI, XHigh for 7 points, High for 30 | 86 % | 99.8 % | 0.945 |

Gemini 4 Neon passes with each of its two settings: 0.922 on the 182 pairs of its XHigh points, 0.949 on the 784 pairs of its High points.

**Did they change their grades unevenly?** The mean change against the jury, by the variants that had the source in their first 10:

| Judge | Mean grade, jury → later | Only keyword, graph or the fusion (596 pairs) | Only Qwen (264) | Qwen and another (106) |
|---|---|---:|---:|---:|
| Claude Opus 5.5 | 1.63 → 1.54 | −0.11 | −0.01 | −0.16 |
| GPT-6.1 Sol | 1.52 → 1.52 | 0.00 | +0.01 | −0.05 |
| Gemini 4 Neon | 1.38 → 1.30 | −0.08 | −0.05 | −0.11 |

Claude Opus 5.5 lowers the sources of keyword, graph and the fusion, and hardly those that only Qwen returned; we do not know why. The other two change less, or more evenly. For the sources that only Qwen returned, found by an encoder like the new sources of BGE-M3, all three stay within 0.05 of a grade of the jury.

**The grade of a new source** follows from the three later votes by the [rule of the jury](benchmark-dataset.md#grades): 163 of the 169 directly. The other 6 went to the fourth judge, two to each model, with the [adjudicator prompt](../matcher/evaluation/benchmark/v1/adjudicator-prompt.md): Claude Opus 5.5 as a subagent of Claude Code, GPT-6.1 Sol at reasoning effort xhigh, Gemini 4 Neon at High. Its rulings are in [`rulings.json`](../matcher/evaluation/benchmark/v1/rulings.json), with those of a second round for three [candidates of the AI summary approach](ai-model-candidates.md). A source the jury graded keeps the jury's grade, whatever the judges said about it later, so [`benchmark.json`](../matcher/evaluation/benchmark/v1/benchmark.json) is unchanged.

**Two readings.** The grades of BGE-M3 thus come from two rounds: the jury's for the sources it saw, the later ones for its new sources. The scores with each judge alone above keep that judge's votes of the jury for the sources it saw. With its new grades for all sources instead, every variant is graded in one round ([`comparison-<judge>.json`](approach-comparison/)). A result counts where both readings agree:

- **Qwen beats BGE-M3 in every reading:** for the jury and for each judge in both readings (corrected p 0.004 to 0.039).
- **BGE-M3 beats keyword and graph for two of the three judges.** For Claude Opus 5.5 and Gemini 4 Neon it does in both readings (0.004 to 0.026), for GPT-6.1 Sol in neither (0.066 to 0.137). The [method](benchmarking-metrics.md#the-metric-we-use) counts a lead of an AI-based variant only if it holds for each judge, so these two leads do not count, although the jury's grades put them beyond chance (0.041 and 0.012).
- **Whether BGE-M3 beats the fusion is open:** it is ahead by 0.059 for the jury (0.167). Only with their new grades for all sources do Claude Opus 5.5 and Gemini 4 Neon put it ahead beyond chance (0.021 and 0.025); GPT-6.1 Sol does not, in either reading.
- **The two encoders find different sources:** their first 10 overlap by 27 %, and BGE-M3 is ahead of Qwen in two of the nine disease areas, heart and autoimmune. It has more results of grade 0: 30 % of its first 10, against 18 % for Qwen.

**What the judges flagged.** Before it grades a source, a judge flags it as about another disease or population, the wrong phase or setting, lab research only or too vague. The jury's flags are not kept in `benchmark.json`, but the later votes keep them. The figure and the table count those of Claude Opus 5.5 with its new grades: the results in the first 10 of all points that it flagged, of 370 per variant (graph returned 318).

![Results Claude Opus 5.5 flagged in the first 10: keyword has the most on a wrong disease or population, the fusion the most on a wrong phase or setting.](approach-comparison/figures/flags.svg)

| Variant | Wrong disease or population | Wrong phase or setting |
|---|---:|---:|
| `ai_summary-qwen` | 39 | 51 |
| `ai_summary-bge` | 62 | 70 |
| `graph_keyword` | 63 | 90 |
| `keyword` | 99 | 67 |
| `graph` | 57 | 76 |

GPT-6.1 Sol and Gemini 4 Neon flag in the same pattern: keyword has the most results on a wrong disease or population (110 and 116), the fusion the most on a wrong phase or setting (142 and 164), and Qwen the fewest of both. This fits the failure modes below.

**The lists of BGE-M3** were first made from its vectors in the full database, restricted to the 10,000 documents of the snapshot. Since 2026-12-05 the snapshot has its own BGE-M3 index, and `pool` gives the same lists at all 37 points.

## Response time

The round trip of `match_journey` over MCP in one process, with the statement timeout of the server (10 s) and without its answer cache: one pass over the 37 points that is not timed, then five timed ones, 185 calls per variant. On each database all five variants were timed in one session, each point asked of every variant in an order that turns with each call, so that a slower or faster stretch of the machine falls on all of them alike. The VM was otherwise quiet: the daily index job was reading full texts and the transcription service was running, no crawl. No call reached the timeout. The numbers are in [`latency-benchmark_v1.json`](approach-comparison/latency-benchmark_v1.json) and [`latency-patient_journey_matcher.json`](approach-comparison/latency-patient_journey_matcher.json).

![Median response time on the snapshot and on the full database, on a logarithmic scale: keyword, graph and the fusion stay under 0.3 s, the AI summary approach takes 3.8 s with Qwen and 3.7 s with BGE-M3 on the full database.](approach-comparison/figures/response-time.svg)

| Variant | Snapshot, 10,000 documents: median | 95 % under | Full database, 769,141 documents: median | 95 % under |
|---|---:|---:|---:|---:|
| `keyword` | 109 ms | 133 ms | 166 ms | 242 ms |
| `graph` | 49 ms | 111 ms | 273 ms | 1,016 ms |
| `graph_keyword` | 113 ms | 152 ms | 280 ms | 1,052 ms |
| `ai_summary-qwen` | 98 ms | 116 ms | 3,787 ms | 4,261 ms |
| `ai_summary-bge` | 88 ms | 105 ms | 3,704 ms | 4,234 ms |

- **Keyword** takes about half again as long with 77 times the documents: its BM25 indexes do the search.
- **Graph** depends on the diagnosis: under 10 ms where none is mapped and the list stays empty, about 1 s for lung cancer with COPD, where many papers share the diagnosis.
- **The fusion** asks both parts for 30 results at the same time and takes about as long as the slower one.
- **The AI summary approach** has no vector index, so every query is compared with every stored vector. Of its 3.8 s on the full database, the encoder on the GPU VM takes 30 to 70 ms and this search the rest. That is about 0.5 s per 100,000 documents, and the server stops a search after 10 s. AIlixir does not need answers in real time, so about 4 s works today; with a growing database it will not.
- **BGE-M3** is as fast as Qwen.
- **Taking turns costs time.** Timed alone later the same day, in one pass of 37 calls, keyword took 135 ms and the AI summary approach with Qwen 3.5 s on the full database, probably because the variants push each other's data out of the memory. Between sessions the AI summary approach varies by about 15 %: alone it took 3.0 s and 3.5 s on 2026-12-04.
- **Index size** on the full database: 6.6 GB for keyword (4.7 GB of them for the full texts), 2.5 GB for graph and 4.4 GB for the AI summary approach with Qwen.

## Strengths, weaknesses and failure modes

Read from the lists of this run and the steps of the matchers at their worst points. The point names are those of [`benchmark.json`](../matcher/evaluation/benchmark/v1/benchmark.json) without the prefix `bench-`.

### Keyword

- **Strong** when the focus event holds terms that are the same in English. At `obesity-fatty-liver-e12` (0.779) these are "Roux-en-Y gastric bypass", "STOP-Bang" and "Epworth sleepiness scale". It needs no model and no diagnosis it knows, and it returned ten results at every point.
- **Weak:** 133 of its 370 results (36 %) have grade 0, the most of all variants.
- **Lab values and units become search terms.** At `pulmonary-fibrosis-e06` the focus event starts nintedanib and lists the baseline lab. The terms "alt", "ast", "bilirubin" and "mmhg" outweigh the drug: nine of ten results are about the liver in other diseases and all ten have grade 0, while 14 sources of grade 3 are known for this point.
- **Symptoms and other drugs outweigh the cause.** At `type-one-diabetes-pump-e07`, a ketoacidosis after a blocked pump catheter, "nausea", "vomiting" and "abdominal pain" bring gastroparesis, appendicitis and pancreatitis (score 0). At `ulcerative-colitis-e07`, "prednisolone", "drug tapering" and "remission" bring five papers on lupus.
- **German words stay German.** The term lists translate what the prostate cancer journeys use and some common symptoms. Words such as "antifibrotischen", "Katheterokklusion" or "immunvermittelte" find nothing, and the diagnosis is often named only in an older event, where it is one of ten context terms.

### Graph

- **Strong** where it knows the diagnosis and the drug: at `pulmonary-fibrosis-e06` (0.836, eight of ten results of grade 3) it has the best list of all variants, and at `afib-diabetes-kidney-e04` (0.690) only BGE-M3 does better. It is the best single approach for prostate cancer.
- **Weak:** the lowest nDCG@10, and 7 of 37 points without any fitting source. It returns PubMed papers only, as its index comes from PubTator3.
- **No diagnosis, no results.** At 4 points the list is empty, because no diagnosis of the journey could be mapped: severe asthma in a journey of one event (`asthma-biologic-e01`), HIV (`hiv-new-diagnosis-e05` and `-e09`, where only the infections the journey rules out were mapped), and a fatty liver that is still a suspicion (`obesity-fatty-liver-e05`).
- **A revised diagnosis stays.** At `multiple-sclerosis-revised-e06` the first working diagnosis, migraine with aura, is still the patient's diagnosis and multiple sclerosis is not: five of ten results are about migraine or a headache with aura (0.050). The same journey scores 0.020 at its second point.
- **Few papers for a narrow heading.** `anxiety-disorder-e04` gets only four results: four papers of the snapshot carry the MeSH heading Generalized Anxiety Disorder, while 61 name the disorder in their title.
- **A finished phase.** At `stroke-carotid-e11` the focus is the blood pressure months after the operation. All ten results are about the carotid stenosis and its operation, nine of them grade 1.

### Fusion of graph and keyword

- **Strong** as the safest of the three without a model: only 1 point without a fitting source (keyword 4, graph 7), fewer off-target results than keyword beyond chance, and the best scores for prostate cancer.
- **Weak:** on nDCG@10 it cannot be told from keyword (+0.030), and it costs the time of both parts.
- **The weaker part pulls it down.** Both parts count the same. The fused score is above both parts at 11 points, between them at 23 and below both at 3. At `pulmonary-fibrosis-e06` graph scores 0.836 and keyword 0, the fusion 0.530; at `multiple-sclerosis-revised-e06` keyword scores 0.643 and graph 0.050, the fusion 0.295. Where graph returns nothing (4 points), the fusion is the keyword list.

### AI summary

- **Strong** in every disease area (0.45 to 0.72), and with Qwen the best of the five variants at 18 of 37 points, with BGE-M3 at 8 more. 176 of its 370 results have grade 3 (keyword 107, graph 64). It matches German journeys to English abstracts without term lists or a mapped diagnosis, and it is the only variant that returned podcast episodes.
- **Weak:** its response time grows with the number of documents ([response time](#response-time)), it needs the encoder for every query, and it is the only approach whose results carry neither matched terms nor an explanation.
- **The right drug in the wrong disease.** At `wilson-disease-e11` the patient switches from D-penicillamine to trientine. Five of ten results are about cystinuria, which is treated with the same drug, and one is about rheumatoid arthritis (score 0.030). At `depression-recurrent-e05`, the switch to mirtazapine, three results are about mirtazapine for post-traumatic stress disorder.
- **The wrong patient group.** At `type-one-diabetes-pump-e07` the patient is 24 years old; four of ten results are about children, adolescents or teens (grade 0).
- **A treatment that has ended.** At `multiple-sclerosis-revised-e11` the patient moves on from dimethyl fumarate to ocrelizumab; five of ten results are still about dimethyl fumarate.
- **A rare disease gets look-alikes.** The list always has ten results, however few fit. For Wilson disease the snapshot holds few sources, and both points score 0.2 or less, as for every other variant.

One point, `pneumonia-sepsis-e09`, has no fitting source in the snapshot, so every variant scores below 0.08 there.

## Controlled pairs

A journey and a copy with one fact changed must get results that differ in a known way: when a finding on metastases is denied instead of stated, or a mutation or castration resistance is taken out, fewer titles in the first 10 must name it ([rules](benchmarking-metrics/without-expert-grades.md#signal-2-controlled-pairs)). The check needs no grades, so it does not depend on the LLM judges. Its rules cover the 20 prostate cancer journeys `Patient-1` to `Patient-20` only: 18 pairs and 368 events, here on the full database, every variant in one run ([`controlled-pairs.json`](approach-comparison/controlled-pairs.json)).

![Titles that name a fact when the journey has it and when the journey denies it: graph keeps 1, the fusion 6, keyword 15, the AI summary approach 27 with Qwen and 53 with BGE-M3.](approach-comparison/figures/controlled-pairs.svg)

| | `keyword` | `graph` | `graph_keyword` | `ai_summary-qwen` | `ai_summary-bge` |
|---|---:|---:|---:|---:|---:|
| Pairs passed, of 18 | 17 | 18 | 17 | 18 | 10 |
| Titles that name the fact when the journey has it | 97 | 136 | 123 | 102 | 75 |
| Titles that name the fact when the journey denies it or does not have it | 15 | 1 | 6 | 27 | 53 |
| Events with the same first 10 for another patient ID, of 368 | 368 | 368 | 368 | 368 | 368 |
| Events with the same first 10 for the events in reverse order, of 368 | 361 | 364 | 362 | 344 | 338 |

- **Four variants react clearly to the fact:** with the fact in the journey, 4 to 136 times as many titles name it as without. BGE-M3 hardly does: 75 against 53.
- **With Qwen the AI summary approach passes and reacts least of the four.** It passes all 18 pairs, like graph. But 27 of its 180 results still name a fact the journey denies or does not have, against 15 for keyword, 6 for the fusion and 1 for graph. The check measures the reaction to a single fact, not how well the results fit, so it neither confirms nor refutes the lead in nDCG@10.
- **With BGE-M3 it fails 8 of the 18 pairs,** six of them where the journey denies or states metastases.
- **The order of the events matters where two share a day.** Three journeys have such events. The listing order then decides which of the two is the focus and how the history reads, and the AI summary approach returns a different first 10 at 24 events with Qwen and 30 with BGE-M3, the others at 4 to 7.

## What follows

Our reading of the results, not a measurement.

- **Keyword stays useful as the fallback.** It answers every journey within about 0.2 s and needs nothing but the database.
- **Fusing all three with equal weights would not raise nDCG@10.** Fused offline from the first 30 results of each approach (`pool` with the limit 30), the way [`fusion.ts`](../matcher/core/src/fusion.ts) fuses graph and keyword, the lists score between 0.517 and 0.566, depending on the 26 of their 370 results that the jury did not grade. That is at best what the AI summary approach reaches alone. The same computation reproduces the lists of `graph_keyword` at all 37 points. The fused lists are not in the repository.
- **Each failure mode names a next step:** no lab values and units as keyword terms, diagnoses beyond cancer and revised diagnoses for graph, and a check of the disease for the results of the AI summary approach.

## Limitations

- **LLM grades, no clinician.** The scores say which variant three LLM judges prefer. The lead of the AI summary approach holds for each of them, but a shared preference for AI-based results cannot be ruled out without grades from people.
- **19 journeys.** The order of keyword, graph and their fusion is not settled; a difference under 0.07 does not show.
- **Wrong results are grade 0 for the jury.** Its flags for a wrong disease or phase are not kept in `benchmark.json` ([open steps](benchmarking-metrics.md#next-steps)); the flags above are those the judges set later.
- **Timeline input only.** The benchmark journeys have no patient graph, so the graph input of `match_journey` is not compared.
- **The indexes of the full database are behind.** On 2026-12-05 its keyword index lacked 14,781 of the 769,141 documents, its graph index 75,129 PubMed papers and its AI index 7,719 documents for Qwen and 7,408 for BGE-M3: the daily index job has been reading full texts since 2026-11-30. This touches the response times and the controlled pairs on the full database, not the ranking quality, which uses the snapshot.
- **The second encoder was graded later.** The new sources of BGE-M3 got their grades from the three judges in a later round, with settings that are known, while those of the jury are not; the sources the jury saw keep its grades.
- **Title and abstract.** Grades and matching use the abstract; podcasts with vague show notes score low whatever the episode says.

## Add a variant

A variant is one folder of ranked lists in [`approach-comparison/runs/`](approach-comparison/runs/): a new encoder, a changed matcher or a new approach. The scripts take every variant the matchers offer ([`createVariants`](../matcher/approaches/src/registry.ts)): each approach and fusion, and what an encoder adds once per encoder in `SEMANTIC_MODELS`. So a new approach is one more entry in the registry, a new encoder one more name in `SEMANTIC_MODELS`. Keep the folders that are there, so the earlier variants stay in every later table.

1. **Index** the variant on the snapshot database, which is read-only: the one run that adds the index allows writes in its own connection ([add an index](benchmark-dataset.md#corpus-snapshot)). A new encoder is an entry in [`models.json`](../matcher/algorithms/ai-summary/models.json) first. `check` then shows the lists of the earlier variants unchanged.
2. **Rank.** `pool` writes one folder per variant; the lists of the earlier ones come out byte for byte the same. Rename the folder of a changed matcher, for example to `keyword-proximity`, so that it does not replace the earlier one.

   ```sh
   DATABASE_URL=<snapshot database> SEMANTIC_MODELS=qwen,bge,<model> node scripts/benchmark-v1.mjs pool research/approach-comparison/runs 10
   ```

3. **Score.** `compare` prints the tables of this page as Markdown for the named folders in that order, or for all, and writes every number to a file. With `--votes` once for each judge and `--rulings`, the grades the judges gave later count as well, for the sources the jury never saw:

   ```sh
   cd matcher
   pnpm --filter @matcher/evaluation compare ../research/approach-comparison/runs ai_summary-qwen ai_summary-bge graph_keyword keyword graph --votes evaluation/benchmark/v1/votes-claude-opus-5-5.json --votes evaluation/benchmark/v1/votes-gpt-6.1-sol.json --votes evaluation/benchmark/v1/votes-gemini-4-neon.json --rulings evaluation/benchmark/v1/rulings.json --json ../research/approach-comparison/comparison.json
   ```

4. **Grade what is new.** A source without a grade counts as 0, so a new variant looks worse than it is until `Judged@10` is 1. The three judges of the jury grade its new sources ([grades for later variants](benchmark-dataset.md#grades-for-later-variants)); then score again as above. With one `--votes` the grades of one judge count, for every variant it graded, and `--jury-first` keeps its votes of the jury. Write the reading of each judge with its new grades for all sources; the figures also need the one of Claude Opus 5.5 with its votes of the jury first:

   ```sh
   for judge in claude-opus-5-5 gpt-6.1-sol gemini-4-neon; do
     pnpm --filter @matcher/evaluation compare ../research/approach-comparison/runs ai_summary-qwen ai_summary-bge graph_keyword keyword graph --votes evaluation/benchmark/v1/votes-$judge.json --json ../research/approach-comparison/comparison-$judge.json
   done
   pnpm --filter @matcher/evaluation compare ../research/approach-comparison/runs ai_summary-qwen ai_summary-bge graph_keyword keyword graph --votes evaluation/benchmark/v1/votes-claude-opus-5-5.json --jury-first --json ../research/approach-comparison/comparison-claude-opus-5-5-jury-first.json
   ```

5. **Time and check** every variant in one session on the matcher VM, one command after the other: the response time on the snapshot and on the full database, then the controlled pairs on the full database. Each command covers every variant and writes its whole file; a variant without an index on a database is left out there. On 2026-12-05 the three took 2, 32 and 81 minutes, the last with two journeys at a time.

   ```sh
   export SEMANTIC_MODELS=qwen,bge,<model>
   DATABASE_URL=<snapshot database> node scripts/benchmark-v1.mjs latency research/approach-comparison
   DATABASE_URL=<full database> node scripts/benchmark-v1.mjs latency research/approach-comparison
   DATABASE_URL=<full database> node scripts/controlled-pairs.mjs --json research/approach-comparison/controlled-pairs.json --parallel 2
   ```

6. **Write it down.** Add the row of the variant to the tables above, with the date and the commit if they differ from the setup. `node scripts/comparison-figures.mjs` draws the figures again from the files of [`approach-comparison/`](approach-comparison/). Their alt texts on this page name variants and numbers: correct them by hand, and the table of the [summary](approach-comparison-summary.md) with them.
