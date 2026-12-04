# Comparison of the matching approaches

For #70: the four matchers that `match_journey` offers, compared on [benchmark v1](benchmark-dataset.md) by the method of [benchmarking metrics](benchmarking-metrics.md). Measured on 2026-12-04 on the matcher VM. The ranked lists and the numbers of the tables are in [`approach-comparison/`](approach-comparison/), so a new model or approach can be added as one more variant ([add a variant](#add-a-variant)). The short version for stakeholders is the [summary](approach-comparison-summary.md).

![nDCG@10 by variant: the AI summary approach with Qwen 0.563, the fusion of graph and keyword 0.411, keyword 0.381, graph 0.309; the votes of each judge alone give the same order. BGE-M3, the second encoder of the AI summary approach, has the grades of one judge only: 0.507, where the same judge gives Qwen 0.607 and the fusion 0.446.](approach-comparison/figures/quality.svg)

## Result

- **The AI summary approach ranks best.** Its nDCG@10 is 0.563, against 0.411 for the fusion of graph and keyword, 0.381 for keyword and 0.309 for graph. The lead over each of the three is beyond chance, holds on both sets of journeys and holds with the votes of each judge alone.
- **Qwen is the better of its two encoders.** One judge of the jury graded the results of BGE-M3 as well: 0.607 for Qwen and 0.507 for BGE-M3 with its votes of the jury first, as in the figure above, and 0.585 and 0.500 with new grades for all sources. BGE-M3 beats keyword and graph too; whether it beats their fusion is open ([more variants with one judge](#more-variants-with-one-judge)).
- **Keyword, graph and their fusion are close.** The fusion is ahead of graph beyond chance. Between keyword and graph, and between the fusion and keyword, the benchmark cannot tell.
- **Keyword shows the most results on a wrong disease or situation:** 36 % of its first 10, against 18 to 26 % for the others.
- **Only the AI summary approach is slow on the full database.** On 765,693 documents its median response time is 3.0 s, because it has no vector index. Keyword, graph and the fusion answer in 0.13 to 0.27 s.
- **Each approach fails in its own way.** Keyword takes lab values and symptoms for the topic, graph returns nothing without a diagnosis it knows, the fusion is pulled down by the weaker part, and the AI summary approach returns the right drug in the wrong disease ([failure modes](#strengths-weaknesses-and-failure-modes)).
- **All four pass the check that needs no LLM judges, and the AI summary approach reacts least.** When a journey denies a finding or loses a fact, it and graph pass all 18 pairs, keyword and the fusion 17. But it keeps the most results on such a fact, and graph nearly none ([controlled pairs](#controlled-pairs)).
- **The approaches find different sources.** The first 10 of two approaches overlap by 7 to 11 %. Compared without the fusion, the AI summary approach brings 151 fitting sources that neither keyword nor graph has, keyword 97 and graph 90.

## Setup

| | |
|---|---|
| Variants | `keyword`, `graph`, their fusion `graph_keyword`, and `ai_summary` with the encoder Qwen3-Embedding-0.6B (`ai_summary-qwen`). A variant is an approach with its settings; for the AI summary approach, with its model. Its second encoder BGE-M3 (`ai_summary-bge`) came after the jury and has the grades of [one judge](#more-variants-with-one-judge) |
| Code | `main` at `6e2ba1d`, with default settings |
| Request | `match_journey` over MCP with the `timeline.json` of the journey, the `as_of` of the point and `limit` 10 |
| Ranking quality | The 37 points of benchmark v1 (19 journeys, nine disease areas) on its snapshot of 10,000 documents. Every source in a first 10 has a grade of the benchmark's jury of three LLM judges |
| Response time | On the snapshot and on the full database of the VM with 765,693 documents. Only the response time is measured there: the grades hold for the snapshot only |
| Machine | The matcher VM: 16 virtual cores (AMD EPYC Genoa), 31 GB of memory, PostgreSQL 18 in Docker with its default memory settings. The AI summary approach encodes each query on the GPU VM |

## Ranking quality

nDCG@10 is the main score, with the fixed divisor: 1 means ten sources of grade 3. Precision@5 is the share of the first 5 with grade 2 or 3, off-target@10 the share of the first 10 with grade 0 ([metrics](matching-evaluation.md#metrics)).

| Variant | nDCG@10 | `dev` (20 points) | `holdout` (17 points) | Precision@5 | Off-target@10 | Points without a fitting source |
|---|---:|---:|---:|---:|---:|---:|
| `ai_summary-qwen` | 0.563 | 0.540 | 0.590 | 0.611 | 0.178 | 2 |
| `graph_keyword` | 0.411 | 0.408 | 0.413 | 0.503 | 0.257 | 1 |
| `keyword` | 0.381 | 0.370 | 0.394 | 0.449 | 0.359 | 4 |
| `graph` | 0.309 | 0.353 | 0.257 | 0.405 | 0.216 | 7 |

A fitting source has grade 2 or 3. With the divisor of the runner the scores are 0.648, 0.489, 0.444 and 0.372, as PR #102 first reported them: the order is the same.

![The first 10 of all points by grade: the AI summary approach holds 176 results of grade 3 and 66 of grade 0, keyword 107 and 133.](approach-comparison/figures/grades.svg)

**Is a difference more than chance?** The sign-flip test over the 19 journeys, with the p-values corrected for the six comparisons. On 19 journeys only differences of about 0.07 to 0.12 can be detected reliably ([why](benchmarking-metrics.md#does-the-method-hold)).

![Difference in nDCG@10 per journey: the AI summary approach is ahead of the fusion in 15 of 19 journeys, the fusion ahead of keyword in 11, keyword ahead of graph in 12.](approach-comparison/figures/journeys.svg)

| Difference in nDCG@10 | All points | `dev` | `holdout` | Journeys where the first is higher / lower | p, corrected | With each judge alone |
|---|---:|---:|---:|---:|---:|---|
| `ai_summary-qwen` − `graph_keyword` | +0.152 | +0.131 | +0.177 | 15 / 4 | 0.004 | Holds: 0.003 to 0.012 |
| `ai_summary-qwen` − `keyword` | +0.182 | +0.170 | +0.197 | 17 / 2 | <0.001 | Holds: 0.001 or less |
| `ai_summary-qwen` − `graph` | +0.254 | +0.187 | +0.333 | 16 / 3 | 0.001 | Holds: 0.001 to 0.006 |
| `graph_keyword` − `graph` | +0.101 | +0.055 | +0.156 | 15 / 4 | 0.019 | For two of three: 0.005, 0.017, 0.063 |
| `graph_keyword` − `keyword` | +0.030 | +0.038 | +0.020 | 11 / 6 | 0.377 | Not beyond chance |
| `keyword` − `graph` | +0.072 | +0.017 | +0.136 | 12 / 7 | 0.251 | Not beyond chance |

- **The guards.** Off-target@10 is higher for keyword than for each other variant beyond chance (corrected p 0.001 to 0.032); the other three do not differ beyond chance. For precision@5 no difference is beyond chance after the correction; the AI summary approach is closest (corrected p 0.067 against keyword and against graph).
- **The judges.** LLM judges may favour AI-based results, so the scores are also computed from the votes of each judge alone. All three put the four variants in the same order:

  | Variant | Jury | Claude Opus 5.5 | GPT-6.1 Sol | Gemini 4 Neon |
  |---|---:|---:|---:|---:|
  | `ai_summary-qwen` | 0.563 | 0.607 | 0.585 | 0.522 |
  | `graph_keyword` | 0.411 | 0.446 | 0.441 | 0.374 |
  | `keyword` | 0.381 | 0.413 | 0.405 | 0.340 |
  | `graph` | 0.309 | 0.332 | 0.350 | 0.277 |

  A bias that all three LLM judges share would not show here. Only a clinician's grades or the [controlled pairs](#controlled-pairs) are free of it.

**By disease area.** nDCG@10, with three to six points per area, so this describes and cannot carry a test.

![nDCG@10 by disease area as a heatmap: the AI summary approach is the best variant in eight of nine areas, the fusion in prostate cancer.](approach-comparison/figures/areas.svg)

| Area (points) | `ai_summary-qwen` | `graph_keyword` | `keyword` | `graph` |
|---|---:|---:|---:|---:|
| Prostate cancer (4) | 0.582 | 0.634 | 0.507 | 0.598 |
| Other cancers (4) | 0.715 | 0.466 | 0.392 | 0.396 |
| Heart (4) | 0.601 | 0.365 | 0.309 | 0.431 |
| Diabetes and metabolism (6) | 0.459 | 0.298 | 0.343 | 0.160 |
| Neurology (4) | 0.545 | 0.447 | 0.485 | 0.217 |
| Mental health (4) | 0.538 | 0.313 | 0.311 | 0.218 |
| Lung (3) | 0.680 | 0.510 | 0.304 | 0.427 |
| Autoimmune (4) | 0.452 | 0.360 | 0.367 | 0.362 |
| Infections (4) | 0.577 | 0.384 | 0.409 | 0.076 |

Prostate cancer is the one area where graph and the fusion are ahead: graph was built and tuned on prostate cancer journeys, keyword's term lists were written for them.

## More variants with one judge

The jury graded what the four variants above returned. A variant that comes later returns sources without a grade: BGE-M3, the second encoder of the AI summary approach, has 169 such results among its 370, so the jury's grades place it anywhere between 0.325 and 0.767. One judge of the jury, Claude Opus 5.5, therefore graded again: for every point its whole pool and the new sources, 1,135 pairs, blind. It ran as a subagent of Claude Code, one fresh agent per point, which got the [prompt of the jury](../matcher/evaluation/benchmark/v1/judge-prompt.md) word for word after a few lines on reading its batch and writing its answer. Its votes are in [`votes-claude-opus-5-5.json`](../matcher/evaluation/benchmark/v1/votes-claude-opus-5-5.json), with the flags it set and the phrase it relied on.

**Is it the same judge?** On the 966 pairs it had graded in the jury it gives the same grade to 82 %, stays within one grade for 99.7 %, and the weighted kappa is 0.92. The bar was set before the run: 0.88, the lowest kappa between two judges of the jury. No vote contradicts its own flags.

**It grades stricter than before, and not evenly.** Its mean grade for the 966 pairs fell from 1.63 to 1.54. Sources that only keyword, graph or the fusion had returned lost 0.11 of a grade on average, sources that only Qwen had returned 0.01; we do not know why. So every result is read in two ways: with the new grades for all sources, and with the votes of the jury first, where a pooled source keeps the vote this judge gave in the jury and only the new sources get a new grade (`--jury-first`). A result counts where both agree.

![nDCG@10 of five variants with the votes of one judge, in two readings. With the new grades for all sources: Qwen 0.585, BGE-M3 0.500, the fusion 0.396, keyword 0.362, graph 0.301. With the votes of the jury first: 0.607, 0.507, 0.446, 0.413, 0.332.](approach-comparison/figures/one-judge.svg)

| Variant | nDCG@10 | With the votes of the jury first | Precision@5 | Off-target@10 | Wrong disease or population | Wrong phase or setting |
|---|---:|---:|---:|---:|---:|---:|
| `ai_summary-qwen` | 0.585 | 0.607 | 0.686 | 0.127 | 39 | 51 |
| `ai_summary-bge` | 0.500 | 0.507 | 0.600 | 0.200 | 62 | 70 |
| `graph_keyword` | 0.396 | 0.446 | 0.535 | 0.195 | 63 | 90 |
| `keyword` | 0.362 | 0.413 | 0.454 | 0.303 | 99 | 67 |
| `graph` | 0.301 | 0.332 | 0.422 | 0.181 | 57 | 76 |

Precision@5, off-target@10 and the last two columns use the new grades. The last two count the results in the first 10 of all points that the judge flagged, of 370 (graph returned 318).

![Results the judge flagged in the first 10: keyword has the most on a wrong disease or population, the fusion the most on a wrong phase or setting.](approach-comparison/figures/flags.svg)

| Difference in nDCG@10 (p, corrected for the ten comparisons) | New grades for all | Votes of the jury first |
|---|---:|---:|
| `ai_summary-qwen` − `ai_summary-bge` | +0.085 (0.012) | +0.100 (0.004) |
| `ai_summary-qwen` − `graph_keyword` | +0.189 (0.004) | +0.162 (0.004) |
| `ai_summary-bge` − `graph_keyword` | +0.103 (0.021) | +0.061 (0.095) |
| `ai_summary-bge` − `keyword` | +0.138 (0.004) | +0.095 (0.026) |
| `ai_summary-bge` − `graph` | +0.199 (0.004) | +0.175 (0.006) |

- **Qwen is the better encoder** in both readings, on both sets of journeys, and with fewer off-target results than BGE-M3.
- **BGE-M3 beats keyword and graph** in both readings. Whether it beats the fusion is open: it is ahead by 0.103 with the new grades, and by 0.061 with the votes of the jury first, which is not beyond chance.
- **The two encoders find different sources:** their first 10 overlap by 27 %, and BGE-M3 is ahead of Qwen in two of the nine disease areas, heart and autoimmune.
- **The flags fit the failure modes below:** keyword has the most results on a wrong disease or population, the fusion and graph the most on a wrong phase or setting.
- **One judge is less than a jury, so this is provisional.** The [method](benchmarking-metrics.md#the-metric-we-use) asks that a lead of an AI-based variant holds for each judge, and BGE-M3 has one. The scores of this table are not comparable with the jury's.

**The lists of BGE-M3** come from its vectors in the full database, restricted to the 10,000 documents of the snapshot, as the snapshot database has no BGE-M3 index. For Qwen this gives the lists of the snapshot at all 37 points. One document of the snapshot reads differently in the full database today; it is in no result.

## Response time

The round trip of `match_journey` over MCP in one process, with the statement timeout of the server (10 s) and without its answer cache: one pass over the 37 points that is not timed, then five timed ones, 185 calls per variant. The VM was otherwise quiet: the daily index job and the transcription service were running, no crawl. No call reached the timeout, and a first run an hour earlier differed by at most 10 %. The numbers are in [`latency-benchmark_v1.json`](approach-comparison/latency-benchmark_v1.json) and [`latency-patient_journey_matcher.json`](approach-comparison/latency-patient_journey_matcher.json).

![Median response time on the snapshot and on the full database, on a logarithmic scale: keyword, graph and the fusion stay under 0.3 s, the AI summary approach goes from 79 ms to 3.0 s.](approach-comparison/figures/response-time.svg)

| Variant | Snapshot, 10,000 documents: median | 95 % under | Full database, 765,693 documents: median | 95 % under |
|---|---:|---:|---:|---:|
| `keyword` | 85 ms | 109 ms | 131 ms | 193 ms |
| `graph` | 29 ms | 79 ms | 249 ms | 915 ms |
| `graph_keyword` | 115 ms | 154 ms | 268 ms | 957 ms |
| `ai_summary-qwen` | 79 ms | 96 ms | 3,024 ms | 3,230 ms |

- **Keyword** hardly slows down with 77 times the documents: its BM25 indexes do the search.
- **Graph** depends on the diagnosis: 5 ms where none is mapped and the list stays empty, about 1 s for lung cancer with COPD, where many papers share the diagnosis.
- **The fusion** asks both parts for 30 results at the same time and takes about as long as the slower one.
- **The AI summary approach** has no vector index, so every query is compared with every stored vector. Of its 3.0 s on the full database, the encoder on the GPU VM takes 30 to 70 ms and this search the rest. That is about 0.4 s per 100,000 documents, and the server stops a search after 10 s. AIlixir does not need answers in real time, so 3 s works today; with a growing database it will not.
- **BGE-M3** was timed four hours later, on the full database only, as the snapshot has no BGE-M3 index. Its median is 3,954 ms, and a control run with Qwen in the same session gave 3,452 ms: BGE-M3 takes about 15 % longer than Qwen (10 % in a short repeat of ten calls each). That session was 14 % slower than the one of the table, on a quiet VM, so its times are not in the table and the figure; they are in [`latency-bge-session.json`](approach-comparison/latency-bge-session.json).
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

- **Strong** where it knows the diagnosis and the drug: `pulmonary-fibrosis-e06` (0.836, eight of ten results of grade 3) and `afib-diabetes-kidney-e04` (0.690) are the best lists of all variants there. It is the best single approach for prostate cancer.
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

- **Strong** in every disease area (0.45 to 0.72) and the best variant at 24 of 37 points. 176 of its 370 results have grade 3 (keyword 107, graph 64). It matches German journeys to English abstracts without term lists or a mapped diagnosis, and it is the only variant that returned podcast episodes.
- **Weak:** its response time grows with the number of documents ([response time](#response-time)), it needs the encoder for every query, and it is the only approach whose results carry neither matched terms nor an explanation.
- **The right drug in the wrong disease.** At `wilson-disease-e11` the patient switches from D-penicillamine to trientine. Five of ten results are about cystinuria, which is treated with the same drug, and one is about rheumatoid arthritis (score 0.030). At `depression-recurrent-e05`, the switch to mirtazapine, three results are about mirtazapine for post-traumatic stress disorder.
- **The wrong patient group.** At `type-one-diabetes-pump-e07` the patient is 24 years old; four of ten results are about children, adolescents or teens (grade 0).
- **A treatment that has ended.** At `multiple-sclerosis-revised-e11` the patient moves on from dimethyl fumarate to ocrelizumab; five of ten results are still about dimethyl fumarate.
- **A rare disease gets look-alikes.** The list always has ten results, however few fit. For Wilson disease the snapshot holds few sources, and both points score 0.2 or less, as for every other variant.

One point, `pneumonia-sepsis-e09`, has no fitting source in the snapshot, so every variant scores below 0.08 there.

## Controlled pairs

A journey and a copy with one fact changed must get results that differ in a known way: when a finding on metastases is denied instead of stated, or a mutation or castration resistance is taken out, fewer titles in the first 10 must name it ([rules](benchmarking-metrics/without-expert-grades.md#signal-2-controlled-pairs)). The check needs no grades, so it does not depend on the LLM judges. Its rules cover the 20 prostate cancer journeys `Patient-1` to `Patient-20` only: 18 pairs and 368 events, here on the full database ([`controlled-pairs.json`](approach-comparison/controlled-pairs.json)).

![Titles that name a fact when the journey has it and when the journey denies it: graph keeps 1, the fusion 6, keyword 15 and the AI summary approach 27.](approach-comparison/figures/controlled-pairs.svg)

| | `keyword` | `graph` | `graph_keyword` | `ai_summary-qwen` |
|---|---:|---:|---:|---:|
| Pairs passed, of 18 | 17 | 18 | 17 | 18 |
| Titles that name the fact when the journey has it | 97 | 136 | 123 | 102 |
| Titles that name the fact when the journey denies it or does not have it | 15 | 1 | 6 | 27 |
| Events with the same first 10 for another patient ID, of 368 | 368 | 368 | 368 | 368 |
| Events with the same first 10 for the events in reverse order, of 368 | 361 | 364 | 362 | 344 |

- **Every variant reacts to the fact:** with the fact in the journey, 4 to 136 times as many titles name it as without.
- **The AI summary approach passes and reacts least.** It passes all 18 pairs, like graph. But 27 of its 180 results still name a fact the journey denies or does not have, against 15 for keyword, 6 for the fusion and 1 for graph. The check measures the reaction to a single fact, not how well the results fit, so it neither confirms nor refutes the lead in nDCG@10.
- **The order of the events matters where two share a day.** Three journeys have such events. The listing order then decides which of the two is the focus and how the history reads, and the AI summary approach returns a different first 10 at 24 events, the others at 4 to 7.

## What follows

Our reading of the results, not a measurement.

- **Keyword stays useful as the fallback.** It answers every journey within about 0.2 s and needs nothing but the database.
- **Fusing all three with equal weights would not raise nDCG@10.** Fused offline from the first 30 results of each approach (`pool` with the limit 30), the way [`fusion.ts`](../matcher/core/src/fusion.ts) fuses graph and keyword, the lists score between 0.517 and 0.566, depending on the 26 of their 370 results that have no grade. That is at best what the AI summary approach reaches alone. The same computation reproduces the lists of `graph_keyword` at all 37 points. The fused lists are not in the repository.
- **Each failure mode names a next step:** no lab values and units as keyword terms, diagnoses beyond cancer and revised diagnoses for graph, and a check of the disease for the results of the AI summary approach.

## Limitations

- **LLM grades, no clinician.** The scores say which variant three LLM judges prefer. The lead of the AI summary approach holds for each of them, but a shared preference for AI-based results cannot be ruled out without grades from people.
- **19 journeys.** The order of keyword, graph and their fusion is not settled; a difference under 0.07 does not show.
- **Wrong results are grade 0 for the jury.** Its flags for a wrong disease or phase are not kept in `benchmark.json` ([open steps](benchmarking-metrics.md#next-steps)); the flags above are those of one judge.
- **Timeline input only.** The benchmark journeys have no patient graph, so the graph input of `match_journey` is not compared.
- **The indexes of the full database were behind.** On the day of the measurement its keyword index lacked 11,333 of the 765,693 documents, its graph index 72,274 PubMed papers and its AI index 4,010 documents: the daily index job had been reading full texts since 2026-11-30. This touches the response times and the controlled pairs on the full database, not the ranking quality, which uses the snapshot.
- **The second encoder has one judge.** BGE-M3 is graded by Claude Opus 5.5 alone, not by the jury. Its response time is measured against Qwen only, in a later session ([response time](#response-time)), and the controlled pairs were not run for it.
- **Title and abstract.** Grades and matching use the abstract; podcasts with vague show notes score low whatever the episode says.

## Add a variant

A variant is one folder of ranked lists in [`approach-comparison/runs/`](approach-comparison/runs/): a new encoder, a changed matcher or a new approach. Keep the folders that are there, so the earlier variants stay in every later table.

1. **Index.** Build the index of the variant on the snapshot database ([build it](benchmark-dataset.md#corpus-snapshot)). A new encoder is an entry in [`models.json`](../matcher/algorithms/ai-summary/models.json) and one run of `make index-ai` with `SEMANTIC_MODEL` and `SEMANTIC_MODELS` set to its name.
2. **Rank.** `pool` writes one folder per matcher; the AI summary approach gets the folder `ai_summary-<model>`. Name the matchers to run after the limit, or leave them out for all. Rename the folder of a changed matcher, for example to `keyword-proximity`, so that it does not replace the earlier one.

   ```sh
   DATABASE_URL=<snapshot database> SEMANTIC_MODEL=<model> node scripts/benchmark-v1.mjs pool research/approach-comparison/runs 10 ai_summary
   ```

3. **Score.** `compare` prints the tables of this page as Markdown for the named folders in that order, or for all, and writes every number to a file. Name the variants the jury graded:

   ```sh
   cd matcher
   pnpm --filter @matcher/evaluation compare ../research/approach-comparison/runs ai_summary-qwen graph_keyword keyword graph --json ../research/approach-comparison/comparison.json
   ```

4. **Grade what is new.** The grades cover what the variants so far returned. A source without a grade counts as 0, so a new variant looks worse than it is until `Judged@10` is 1. Either the jury grades its new sources by the rule of the benchmark ([grades](benchmark-dataset.md#grades)), or one judge of the jury does, as for BGE-M3 ([one judge](benchmark-dataset.md#one-judge-for-later-variants)). Then score again. With `--votes` the grades of one judge count, for every variant it graded, and `--jury-first` gives the second reading. Write both files:

   ```sh
   pnpm --filter @matcher/evaluation compare ../research/approach-comparison/runs ai_summary-qwen ai_summary-bge graph_keyword keyword graph --votes evaluation/benchmark/v1/votes-claude-opus-5-5.json --json ../research/approach-comparison/comparison-claude-opus-5-5.json
   pnpm --filter @matcher/evaluation compare ../research/approach-comparison/runs ai_summary-qwen ai_summary-bge graph_keyword keyword graph --votes evaluation/benchmark/v1/votes-claude-opus-5-5.json --jury-first --json ../research/approach-comparison/comparison-claude-opus-5-5-jury-first.json
   ```

5. **Time.** `latency` measures the response time of every matcher, or of the named ones, on the database it is given: run it on the snapshot and on the full database, on the same machine as the other variants. It writes `latency-<database>.json`; a variant measured earlier stays in that file, with its date and the number of documents. Time one earlier variant again in the same session, into another folder, and add the new variant only if that control is within 10 % of its stored time: on 2026-12-04 the same call took 14 % longer in the evening than in the afternoon ([response time](#response-time)).

   ```sh
   DATABASE_URL=<database> SEMANTIC_MODEL=<model> node scripts/benchmark-v1.mjs latency research/approach-comparison
   ```

6. **Write it down.** Add the row of the variant to the tables above, with the date and the commit if they differ from the setup. `node scripts/comparison-figures.mjs` draws the figures again from the files of [`approach-comparison/`](approach-comparison/). Their alt texts on this page name variants and numbers: correct them by hand, and the table of the [summary](approach-comparison-summary.md) with them.
