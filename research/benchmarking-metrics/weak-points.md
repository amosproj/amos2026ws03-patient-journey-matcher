# Weak points of the current evaluation

What is weak in the way we evaluate the approaches today, measured on our data, each with a proposal. The summary is in [benchmarking metrics and method](../benchmarking-metrics.md).

## 1. The LLM judge is not fixed

697 point–source pairs have a grade in both [`keyword-llm-judgments.json`](../../matcher/evaluation/keyword-llm-judgments.json) and [`graph-llm-judgments.json`](../../matcher/evaluation/graph-llm-judgments.json), from two grading rounds. Compared on 2026-11-28:

| | |
|---|---|
| Same grade | 66 % |
| Within one grade | 97 % |
| Agreement corrected for chance (quadratic weighted kappa, 1 is full agreement) | 0.69. [Keyword tuning](../keyword-tuning.md#method) reports 0.89 between its two LLM judges |
| Mean grade | 2.49 in the keyword round, 2.16 in the graph round |
| Grade 3 in the keyword round | 455, of which the graph round gave 143 a 2 and 21 a 1 or 0 |
| Same side of "grade 2 or more" | 88 % |
| Grade 0 in either round | 19, of which 13 in both |

The 697 pairs are sources that the rankings of both rounds returned, so high grades are overrepresented. The runner uses the first grade it finds for a pair, so the order in which the judgment files are passed decides which round counts.

- The graph round is stricter by a third of a grade. A score from one round is not comparable to a score from the other, and the graph results change by about 0.01 with the order of the files.
- Most disagreement is between grade 3 and 2. nDCG@10 gives a 3 more than twice the gain of a 2, so it weighs the boundary the judges agree on least. Grade 0 is more stable, on few pairs.
- LLM judges prefer the results of LLM-based rankers and tell close systems apart poorly ([Balog et al.](https://arxiv.org/abs/2503.19092)). Among 30 to 50 systems they place LLM re-rankers 9 to 17 positions too high, and Claude models give grade 3 too often, the smaller Haiku most ([Fröbe et al.](https://doi.org/10.1145/3726302.3730218)). That matters once AI-based matching is compared with keyword and graph, so such a comparison gets a second judge of another model family ([the metric we use](../benchmarking-metrics.md#the-metric-we-use)).

On the lists of 2026-11-29 (9,968 documents, timeline as input) the round decides more than the approach:

| Grade that counts for the 697 pairs | Keyword | Graph | Both fused |
|---|---:|---:|---:|
| Graph round | 0.557 | 0.544 | 0.598 |
| Keyword round | 0.621 | 0.555 | 0.635 |

Keyword is ahead of graph by 0.013 or by 0.065, depending only on which round's grade counts for a pair that has two.

A third round on the same day: Sonnet graded 60 of the 697 pairs again with the prompt of the keyword round, half of them pairs on which the two rounds disagree. It gave the grade of the keyword round in 63 %, that of the graph round in 67 %, and stayed within one grade in 98 %.

Benchmark v1 (PR #102) grades with three judges of three vendors. All three give the same grade for 64 % of 966 pairs, and a second grading of 702 pairs gave 62 % against 61 %. Their mean grades differ: Claude Opus 5.5 1.63, GPT-6.1 Sol 1.52, Gemini 4 Neon 1.38, in line with Claude models giving high grades most often. The median of three votes, with a fourth judge for the rest, depends less on one model than the grade of a single judge.

**Proposal.** One fixed judge per comparison, named in the judgment file: for benchmark v1 its three judges, their prompts and the rule. The judge never sees the approach or the rank, regrades some pairs of earlier rounds without seeing their grades, as the graph round did, and is not a model the matcher uses. A coarser metric does not replace this: every candidate we tried moves as much with the judge ([the metric we use](../benchmarking-metrics.md#the-metric-we-use)).

## 2. The points of one patient are not independent

The 129 points come from 10 journeys, and the bootstrap of the keyword tuning, which redraws points at random to estimate the uncertainty, treats them as 129 separate cases. Measured on the lists of 2026-11-29 (timeline as input; 4 to 12 % of the first 10 have no grade):

| Difference in nDCG@10 | Mean | 95 % interval over points | Over patients | Sign-flip test over patients |
|---|---:|---|---|---:|
| Fused − keyword | +0.046 | +0.018 to +0.074 | +0.008 to +0.088 | p = 0.06 |
| Fused − graph | +0.049 | +0.026 to +0.071 | +0.020 to +0.082 | p = 0.01 |
| Graph − keyword | −0.002 | −0.043 to +0.039 | −0.064 to +0.053 | p = 0.95 |

- The interval over patients is about 1.4 times as wide, so the 129 points count for about 65.
- It can change the verdict: fused against keyword is beyond chance over points, but not in the test over patients (p = 0.06).
- The scores of one patient's points hardly resemble each other (intraclass correlation 0.01 to 0.06, where 1 means identical). The difference between two approaches clusters more (0.08 to 0.11): graph minus keyword is −0.21 for one patient and +0.14 for another.

Both sets of patients were used to check changes, and Patient-11 to Patient-20 have no grades, so no untouched test set is left among them. Benchmark v1 (PR #102) adds one: its `holdout`, 9 journeys that no matcher was tuned on.

**Proposal.** The patient is the unit of every test: the sign-flip test over patients ([how it works](../benchmarking-metrics.md#the-metric-we-use)), as in the graph comparison, in the runner. A bootstrap that resamples patients would do as well; both are among the tests that [Smucker, Allan and Carterette](https://doi.org/10.1145/1321440.1321528) found to agree. For the benchmark dataset of #90, more patients count more than more points per patient (test collections usually have [50 to 100 topics](https://doi.org/10.1007/s10791-015-9273-z); [how large a difference must be](../benchmarking-metrics.md#does-the-method-hold)), and the `holdout` of benchmark v1 stays locked.

## 3. The runner's nDCG@10 depends on what was graded

The runner divides by the score of the best order of the graded sources of a point, so its nDCG@10 depends on how many good sources are known. With all four judgment files read together, the graph round first:

| | Points | Graded sources per point (median) | Of grade 3 (median) | Points with fewer than ten of grade 3 |
|---|---:|---:|---:|---:|
| Prostate cancer | 129 | 103 | 35 | 2 |
| Other diseases | 49 | 20 | 2 | 49, of which 8 with none |

For prostate cancer the best order is ten sources of grade 3 at nearly every point. For the other diseases it is built from two, and a list that holds those two scores high: the 0.82 of keyword on Crohn disease and the 0.63 of graph on prostate cancer (both with a timeline as input) are not on the same scale. Benchmark v1 has the same problem: 25 of its 37 points have fewer than ten sources of grade 3 (median 8), two have none, and one has no fitting source at all.

**Proposal.** Divide by the score of ten sources of grade 3 at every point instead of by the best graded order ([the divisor is fixed](../benchmarking-metrics.md#the-metric-we-use)). The score then needs only the grades of the sources an approach returns, and the 0.82 and 0.63 above come onto one scale. A point with fewer than ten fitting sources cannot reach 1, so means are still reported per disease group: the database holds very different numbers of fitting sources per disease. Compare two approaches only when every source in their first 10 has a grade.

**Does the divisor change which matcher wins?** For the [published cross-disease comparison](../graph-based-matching.md#4-results), the ordering survives in all ten comparisons. The table gives bounds on the mean fixed-divisor score of graph minus keyword. Positive values favour graph. Each of the four non-prostate rows covers three cutoffs of a single synthetic patient.

| Disease | Patient graph input | Timeline input |
|---|---:|---:|
| Prostate cancer (129 cutoffs) | +0.028 to +0.034 | +0.077 to +0.083 |
| Breast cancer | +0.236 to +0.388 | +0.135 to +0.340 |
| Lung cancer | +0.176 to +0.358 | +0.071 to +0.290 |
| Rheumatoid arthritis | +0.126 to +0.264 | +0.157 to +0.292 |
| Crohn disease | −0.267 to −0.199 | −0.315 to −0.256 |

At one cutoff, switching divisors multiplies both scores by the same factor: the ideal DCG of the graded pool divided by the DCG of ten grade-3 sources. The ordering can change across cutoffs because those factors differ. The saved table contains rounded group means. To bound each new mean, we allow each original cutoff score to range from 0 to 1 while preserving the published mean within rounding. Allocating the score to the smallest factors first gives a lower bound, and allocating it to the largest first gives an upper bound. Even the widest allowed differences keep the original sign. These are arithmetic bounds for these runs, not confidence intervals over patients.

Run `python3 scripts/ndcg-sensitivity.py` from the repository root to reproduce the bounds from the table and judgment files at commit `b43891f`. An exact rescore on benchmark v1 needs each matcher's ranked lists and the corresponding grades.

## 4. The approaches were not measured the same way

The AI-based results come from 120 synthetic resources with draft labels, so its ranking quality of 84.7 says nothing against graph's nDCG@10 of 0.63. Response time was measured as local `match_journey` round trips for graph and keyword, and as warm requests in a separate experiment for the AI-based approaches. With 15 calls each, the p95 of the first four new diseases is close to their slowest call.

**Proposal for #70.** Every approach runs through `match_journey` on the same documents and points, and one judge grades the pooled first 10. Benchmark v1 (PR #102) does this for the ranking: `pool` runs every matcher on its snapshot, and its jury grades the pooled first 10. Response time is the round trip on one named machine and document count, after a warm-up, as p50 and p95 over all points; for an approach that loads a model, the loading time and the time to build its index separately.

## 5. No expert has checked the grades

All grades come from LLMs. The research on LLM judges is split, and both sides ask for grades from people:

- On the TREC 2024 RAG track, LLM grades put 77 runs in nearly the same order as people did ([Upadhyay et al.](https://arxiv.org/abs/2411.08275), Kendall's τ 0.89, where 1 is the same order). Among the 15 best runs the agreement fell to 0.56, and a run built to please the judge scored too high ([Clarke and Dietz](https://arxiv.org/abs/2412.17156)). So an LLM judge tells a good approach from a bad one, and is unreliable between approaches that are close.
- [Thomas et al.](https://arxiv.org/abs/2309.10621) at Bing choose the judge's prompt on feedback from real searchers. [Soboroff](https://arxiv.org/abs/2409.15133) at NIST advises against LLM grades for TREC-style test collections.

We cannot grade as experts, and we do not expect an expert to grade for us: AIlixir may have a domain expert, and PR #102 names a sample for that expert as its next step, but we expect an interview at most, which gives no grades. So [evaluating without expert grades](without-expert-grades.md) takes the reference from elsewhere.

Should an expert grade after all, about 150 point–source pairs, graded without seeing the LLM grade, the approach or the rank, would be enough to check the LLM grades: the pooled first 10 of all approaches at 6 points of different patients, and 20 pairs the LLM graded 0. The same grades could also correct the LLM grades. [LARA](https://arxiv.org/abs/2411.06877) picks the pairs for people by the LLM's confidence, learns from their grades how far off the LLM is, and corrects the LLM grades of all other pairs. On four TREC collections, one of them on COVID-19 papers, it beat the alternatives at almost any number of human grades. Our judge gives no confidence; the pairs on which our two prompts or two models disagree would stand in for it.

## Not measured

None of these is worth building before AIlixir says it matters.

- **Understandable.** Our grade says if a source fits the patient's situation, not if a patient can read it. CLEF eHealth grades this separately. A cheap version is a second label per source, "a layperson can follow it", and its share in the first 5.
- **Varied.** nDCG@10 is as high for ten papers on the same question as for ten on different ones. A count of the source types and data sources in the first 10 shows it without new grades.
- **Evidence level.** PubMed records carry publication types assigned by NLM (review, randomized controlled trial, practice guideline), stored in `publication_types`. Their share in the first 10 needs no grades and no expert. The graph approach ranks by them, so it describes the results and does not score them.
- **Stable.** The app asks again when a new report arrives. How much the lists of two events in a row overlap ([rank-biased overlap](https://doi.org/10.1145/1852102.1852106)) shows how much the section changes, without grades.
