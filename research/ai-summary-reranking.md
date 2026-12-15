# Reranking the AI summary approach

For #134: `ai_summary_rerank` takes the first 20 results of `ai_summary`, lets the reranker of [`graph_keyword_rerank`](graph-keyword-reranking.md) score each one against the journey, and returns the best 10. The [offline study](ai-model-candidates.md) reranked the first 50. We chose 20 after a test on 10 of the 37 points of [benchmark v1](benchmark-dataset.md), run on 2026-12-10 on a MacBook Pro (M1 Pro, 16 GB) with a copy of the frozen snapshot and the 8-bit build of Qwen3-Reranker-4B. The [VM run](#the-vm-run) of 2026-12-14 then measured all 37 points with the bf16 model, as `match_journey` serves it; two of the three judges have graded its new sources so far. The lists are in [`ai-summary-reranking/runs/`](ai-summary-reranking/runs/), the numbers of the local test in [`comparison.json`](ai-summary-reranking/comparison.json).

## Why 20 candidates

We kept 20 candidates, the depth `graph_keyword_rerank` already uses. On these 10 points they rank as well as 50 (0.783 against 0.765, a difference within chance): the sources that 50 candidates bring in from the encoder's ranks 21 to 50 change the first 10 but do not make it better. And 20 candidates take half the reranking time, on the MacBook and on the GPU VM ([result](#result)). The small lead of 20 played no part in the choice. Benchmark v1 cannot confirm the choice on its own ([limitations](#limitations)).

## Result

- **20 candidates rank as well as 50, in half the time.** nDCG@10 is 0.783 with 20 and 0.765 with 50, a difference within chance: each depth is ahead in 5 of the 10 journeys (p 0.52), and for each judge alone the two differ by 0.003 or less. Even if every ungraded result had grade 3, 50 would not come out ahead (0.833 against 0.839). A request took 31 s with 20 candidates and 68 s with 50 on the MacBook. On the GPU VM the reranker needs about 0.9 s for 20 candidates ([response time](approach-comparison.md#response-time)) and 2.9 s for 50 ([candidates](ai-model-candidates.md#response-time)).
- **50 candidates change the list without improving it.** The two first 10 share 6.8 sources on average (5 to 9). With 50, 1 to 5 of the first 10 come from the encoder's ranks 21 to 50. With 50, 1 of 100 results has grade 0; with 20, 4 (corrected p 0.30).
- **Both depths lift the AI summary approach.** On these points it scores 0.649 alone, 0.783 with 20 candidates and 0.765 with 50 (corrected p 0.041 for both gains). With 20, precision@5 rises from 0.680 to 0.920 and off-target@10 falls from 0.130 to 0.040. The offline study found the same kind of gain on all 37 points.
- **The 8-bit lists score below the offline study's bf16 lists.** Those rerank the first 50 and score 0.841 on these points, fully graded. The 8-bit lists with 50 candidates share 8.1 of their first 10 with them and score 0.765, or 0.833 if their 9 ungraded results had grade 3. The [VM run](#the-vm-run) shows that the build does not explain it.

## Graded results

The grades are the jury's, plus the later grades of its three judges. A result without a grade counts as 0; the column "Ungraded at 3" counts it as 3 instead. All four variants use the encoder Qwen3-Embedding-0.6B; `-q8` marks the reranker's 8-bit build. Only the two `-q8` rows are runs of this test. The other two reuse the stored lists of the [offline study](ai-model-candidates.md) and the [approach comparison](approach-comparison.md) for the same 10 points, with their grades.

| Variant | Candidates | nDCG@10 | Ungraded at 3 | `dev` (5 points) | `holdout` (5 points) | Precision@5 | Off-target@10 | Judged@10 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `ai_summary_rerank20-q8` | 20 | 0.783 | 0.839 | 0.670 | 0.896 | 0.920 | 0.040 | 0.920 |
| `ai_summary_rerank50-q8` | 50 | 0.765 | 0.833 | 0.674 | 0.855 | 0.900 | 0.010 | 0.910 |
| `ai_summary-qwen-rerank4b`: offline study, bf16 | 50 | 0.841 | 0.841 | 0.759 | 0.923 | 0.880 | 0.010 | 1.000 |
| `ai_summary-qwen`: approach comparison | | 0.649 | 0.649 | 0.529 | 0.770 | 0.680 | 0.130 | 1.000 |

| Difference in nDCG@10 | 10 points | Journeys higher / lower | p, corrected | p, corrected, for each judge alone |
|---|---:|---:|---:|---|
| 20 − 50 | +0.018 | 5 / 5 | 0.521 | 0.918 to 0.971 |
| 20 − `ai_summary-qwen` | +0.134 | 7 / 3 | 0.041 | 0.045 to 0.054 |
| 50 − `ai_summary-qwen` | +0.116 | 8 / 2 | 0.041 | 0.044 to 0.053 |
| 50 − `ai_summary-qwen-rerank4b` | −0.076 | 0 / 10 | 0.012 | 0.008 to 0.035 |

The p-values are corrected for the six comparisons between the four variants.

| Point | Area, set | 20 | 50 | Offline study, bf16, 50 | `ai_summary-qwen` | First 10 of 50 from ranks 21 to 50 |
|---|---|---:|---:|---:|---:|---:|
| `prostate-surveillance-upgrade-e10` | Prostate cancer, `dev` | 0.655 | 0.697 | 0.708 | 0.521 | 5 |
| `colon-cancer-adjuvant-e08` | Other cancers, `holdout` | 0.788 | 0.830 | 0.901 | 0.826 | 3 |
| `afib-diabetes-kidney-e04` | Heart, `dev` | 0.734 | 0.677 | 0.709 | 0.577 | 3 |
| `obesity-fatty-liver-e05` | Diabetes and metabolism, `dev` | 0.484 | 0.631 | 0.801 | 0.514 | 4 |
| `multiple-sclerosis-revised-e06` | Neurology, `holdout` | 0.931 | 0.934 | 0.962 | 1.000 | 1 |
| `anxiety-disorder-e04` | Mental health, `holdout` | 0.958 | 0.901 | 0.915 | 0.508 | 3 |
| `asthma-biologic-e01` | Lung, `holdout` | 0.931 | 0.874 | 0.933 | 0.885 | 3 |
| `pulmonary-fibrosis-e06` | Lung, `dev` | 0.922 | 0.934 | 1.000 | 0.621 | 5 |
| `lupus-nephritis-e07` | Autoimmune, `dev` | 0.557 | 0.432 | 0.578 | 0.411 | 3 |
| `hiv-new-diagnosis-e05` | Infections, `holdout` | 0.871 | 0.738 | 0.905 | 0.629 | 2 |

## How it ran

- **Snapshot.** A copy of the matcher VM's snapshot, restored on the MacBook: the 10,000 documents of [benchmark v1](benchmark-dataset.md#corpus-snapshot), taken from the full corpus of 2026-11-29 and frozen read-only so that the grades stay valid for every variant. At all 10 points the encoder's first 10 match the `ai_summary-qwen` lists that the VM produced for the approach comparison.
- **Points.** A point is a journey cut right after an event that changes something: the matcher sees the timeline up to that date, and the latest event is the focus. Benchmark v1 has 37 points from 19 journeys, one or two per journey. This test used one point from each of 10 journeys, covering all nine disease areas: the three of a first run (`asthma-biologic-e01`, `pulmonary-fibrosis-e06`, `prostate-surveillance-upgrade-e10`), and for each of the other seven areas the first point of its alphabetically first journey. That gives 5 points of `dev` and 5 of `holdout`, not drawn at random. The other 27 points belong to the nine untested journeys (`Bench-Prostate-Metastatic-Hormone-Sensitive`, `Bench-Lung-Cancer-COPD`, `Bench-Anthracycline-Cardiomyopathy`, `Bench-Type-One-Diabetes-Pump`, `Bench-Wilson-Disease`, `Bench-Stroke-Carotid`, `Bench-Depression-Recurrent`, `Bench-Ulcerative-Colitis`, `Bench-Pneumonia-Sepsis`) or are the second point of a tested journey; only `Bench-Asthma-Biologic` has a single point.
- **Reranker.** `qwen-4b-q8` from the [model catalog](../matcher/models/models.json), served by [`semantic.py`](../scripts/semantic.py) on llama.cpp with Metal. It gets the same input as the offline study's reranker: the encoder's instruction, the query as the encoder reads it, and each source's indexed text, all cut to 512 tokens.
- **Lists.** The matcher's own code made them: `createRerankedMatcher` around the `ai_summary` matcher, as the [registry](../matcher/approaches/src/registry.ts) builds it, with 50 candidates. The reranker scores each source on its own, so the list for 20 comes from the scores of the encoder's first 20. At the three points of the first run, a separate run with 20 candidates gave the same scores.

## The local test and the VM run

The VM run measured this variant the same way the approach comparison measured every other one. Its numbers replace the preliminary ones in the approach comparison.

| | Local test, preliminary | VM run |
|---|---|---|
| Documents | A copy of the frozen snapshot: 10,000 | The frozen snapshot: 10,000; the full database for the response time and the controlled pairs |
| Journeys, points | 10, 10 | 19, 37: all of benchmark v1, no new journeys |
| Reranker | 8-bit build on the MacBook (llama.cpp, Metal) | bf16 on the GPU VM, as `match_journey` serves it |
| Request | The matcher's code, called directly | `match_journey` over MCP, as for every variant |
| Results without a grade | 8 and 9, counted as 0 | 21, graded by two of the three judges so far |
| Response time | On the MacBook only | All variants in one session, on the snapshot and on the full database |
| Controlled pairs | Not run | On the full database: 15 of 18 pairs passed |

## Limitations

- **The depth has no clean check.** The offline study picked its candidates on `dev` and used up `holdout` to confirm them; this test used points of both. The VM run describes `ai_summary_rerank` on all 37 points, but it cannot confirm the depth: they include the 10 that chose it. Check the depth on new data, such as new journeys or a new split, before any further tuning; the higher off-target@10 of 20 candidates is a reason to test 50 there.
- **10 journeys can only show large differences.** The 0.018 between the depths is far too small to show.

## The VM run

On 2026-12-14 on the matcher VM at `fa74217`, with `RERANK_MODEL=qwen-4b`: the reranker in bf16 on the GPU VM, as `match_journey` serves it. `pool` ranked the 37 points on the frozen snapshot, and `check` then gave the stored lists of every earlier variant and of this one unchanged. The lists are in [`approach-comparison/runs/ai_summary_rerank-qwen/`](approach-comparison/runs/ai_summary_rerank-qwen/), those of the 10 points of the local test also in [`runs/`](ai-summary-reranking/runs/). Its place among all variants, response time and controlled pairs are in the [approach comparison](approach-comparison.md).

21 of its 370 results were new to the benchmark. Claude Opus 5.5 and Gemini 4 Neon have graded them, GPT-6.1 Sol not yet; their grade counts as the jury's ([grades](#grades-of-the-vm-run)).

| Variant | Candidates | nDCG@10 | `dev` (20 points) | `holdout` (17 points) | Precision@5 | Off-target@10 |
|---|---:|---:|---:|---:|---:|---:|
| `ai_summary_rerank-qwen`: VM run, bf16 | 20 | 0.694 | 0.653 | 0.743 | 0.795 | 0.108 |
| `ai_summary-qwen-rerank4b`: offline study, bf16 | 50 | 0.712 | 0.677 | 0.752 | 0.789 | 0.076 |
| `graph_keyword_rerank` | 20 | 0.582 | 0.582 | 0.583 | 0.730 | 0.141 |
| `ai_summary-qwen` | | 0.563 | 0.540 | 0.590 | 0.611 | 0.178 |

| Difference in nDCG@10 | 37 points | Journeys higher / lower | p, corrected | Claude Opus 5.5 alone | Gemini 4 Neon alone |
|---|---:|---:|---:|---:|---:|
| VM run − `ai_summary-qwen` | +0.131 | 16 / 3 | <0.001 | +0.131 (<0.001) | +0.129 (<0.001) |
| VM run − `graph_keyword_rerank` | +0.112 | 14 / 5 | 0.009 | +0.127 (<0.001) | +0.126 (0.002) |
| VM run − `ai_summary-qwen-rerank4b` | −0.018 | 6 / 13 | 0.311 | −0.019 (0.244) | −0.019 (0.146) |

The p-values are corrected for the six comparisons between the four variants.

- **The reranker lifts the AI summary approach on all 37 points,** from 0.563 to 0.694, higher in 16 of 19 journeys. Precision@5 rises from 0.611 to 0.795, off-target@10 falls from 0.178 to 0.108.
- **It ranks best of the variants that `match_journey` serves,** ahead of the reranked fusion beyond chance, also for each judge alone.
- **20 candidates rank as well as the offline study's 50, but let more wrong results through.** The difference in nDCG@10 is within chance. Off-target@10 is higher by 0.032, in 10 of 11 journeys where the two differ (corrected p 0.016): 40 of the 370 results have grade 0, against 28 with 50 candidates. The first 10 of the two share 6.6 sources on average (3 to 10).
- **The 8-bit build ranks like bf16.** At the 10 points of the local test, the bf16 lists and the 8-bit lists of 20 candidates have the same ten sources at 8 points and share 9.7 of 10 on average. Now that their new sources are graded, they score 0.813 and 0.821 (corrected p 0.352 for the five variants of [reproduce](#reproduce)). The gap of the local test to the offline study's 0.841 therefore comes from the depth and the sources of the encoder's ranks 21 to 50, not from the build.
- **The reranker reorders the encoder's first 20.** On average 3.9 of the first 10 come from the encoder's ranks 11 to 20 (2 to 6).
- **It fails 3 of the 18 [controlled pairs](approach-comparison.md#controlled-pairs), the AI summary approach alone none.** Each is a tie decided by one paper on a later phase of the disease, which the reranker drops.

## Grades of the VM run

The 21 new sources were graded as in the [cheaper round](ai-model-candidates.md#grading-round), with 222 graded pairs for calibration: 243 pairs in 37 batches, which `blind` builds from [`grading/pool/`](ai-summary-reranking/grading/pool/), with the prompt of the jury and one call per point. Claude Opus 5.5 ran as a fresh subagent of Claude Code per point, Gemini 4 Neon through the Antigravity CLI at High (`gemini-4-neon-high`). GPT-6.1 Sol has not graded yet: the Codex CLI was not available.

| Judge | Same grade as before | Within one grade | Weighted kappa | Change of the mean grade |
|---|---:|---:|---:|---:|
| Claude Opus 5.5 | 85 % | 100 % | 0.915 | +0.02 |
| Gemini 4 Neon | 86 % | 100 % | 0.941 | +0.01 |

On the 222 calibration pairs, against each judge's earlier vote: both pass the bar of 0.88 and grade no more leniently than before. Their answers are in [`grading/`](ai-summary-reranking/grading/); `alone` added their votes for the 21 sources to `votes-<judge>.json` of [benchmark v1](../matcher/evaluation/benchmark/v1/). `compare` needs the votes of all three judges, so `votes-gpt-6.1-sol.json` holds a stand-in for each of the 21, marked in its evidence: the lower grade of the other two, with the flags both set. The two differ by one grade on 3 sources; with the higher grade the VM run scores 0.695.

The 21 sources, still to be graded by GPT-6.1 Sol:

| Point | Source | Claude Opus 5.5 | Gemini 4 Neon |
|---|---|---:|---:|
| `afib-diabetes-kidney-e04` | `pubmed:31307056` | 3 | 3 |
| `anthracycline-cardiomyopathy-e15` | `pubmed:30741494` | 3 | 3 |
| `colon-cancer-adjuvant-e08` | `pubmed:25582667` | 3 | 3 |
| `multiple-sclerosis-revised-e06` | `pubmed:25800129` | 3 | 3 |
| `multiple-sclerosis-revised-e11` | `pubmed:28900067` | 2 | 1 |
| `multiple-sclerosis-revised-e11` | `pubmed:33091427` | 1 | 1 |
| `obesity-fatty-liver-e05` | `pubmed:38782182` | 2 | 2 |
| `obesity-fatty-liver-e05` | `zenodo:24431879` | 2 | 2 |
| `obesity-fatty-liver-e05` | `zenodo:24581467` | 2 | 2 |
| `pneumonia-sepsis-e09` | `pubmed:36517046` | 1 | 1 |
| `prostate-surveillance-upgrade-e10` | `pubmed:1700156` | 1 | 1 |
| `pulmonary-fibrosis-e06` | `pubmed:24782550` | 3 | 3 |
| `stroke-carotid-e11` | `pubmed:11390702` | 1 | 0 |
| `stroke-carotid-e11` | `pubmed:19846849` | 0 | 0 |
| `stroke-carotid-e11` | `pubmed:21091270` | 2 | 1 |
| `ulcerative-colitis-e07` | `pubmed:28333288` | 3 | 3 |
| `ulcerative-colitis-e07` | `pubmed:30835029` | 3 | 3 |
| `wilson-disease-e11` | `pubmed:24014569` | 0 | 0 |
| `wilson-disease-e11` | `pubmed:26712500` | 0 | 0 |
| `wilson-disease-e11` | `pubmed:39980455` | 0 | 0 |
| `wilson-disease-e11` | `pubmed:8488818` | 0 | 0 |

**To add the votes of GPT-6.1 Sol:**

1. Delete the 21 stand-ins from `votes-gpt-6.1-sol.json`: the votes whose evidence starts with `stand-in`.
2. Copy `ai-summary-reranking/grading/` to a folder outside the repository, `OUT`. `DATABASE_URL=<snapshot database> node scripts/benchmark-jury.mjs blind OUT` writes the same 243 pairs into `OUT/pairs.json`, and `OUT/keys.json`.
3. GPT-6.1 Sol grades each point of `pairs.json` with the [prompt of the jury](../matcher/evaluation/benchmark/v1/judge-prompt.md), one call per point through the Codex CLI with reasoning effort xhigh. Its answers go into `OUT/judge-gpt-6.1-sol.json` in the format of the two judge files; commit it next to them.
4. `node scripts/benchmark-jury.mjs alone OUT OUT/judge-gpt-6.1-sol.json` checks it on the calibration pairs and adds its votes for the 21 sources.
5. `disputed OUT` and `rulings OUT ANSWER.json...` settle what the three dispute ([steps](benchmark-dataset.md#grades-for-later-variants)).
6. Run the `compare` commands and the figures of [add a variant](approach-comparison.md#add-a-variant) again and correct the numbers here and in the approach comparison.

## Reproduce

`runs/` also holds copies of the `ai_summary-qwen` and `ai_summary-qwen-rerank4b` lists for the 10 points. `compare` needs a list for every point of its benchmark, so [`benchmark-10.json`](ai-summary-reranking/benchmark-10.json) is benchmark v1 cut down to these 10 points:

```sh
cd matcher
pnpm --filter @matcher/evaluation compare ../research/ai-summary-reranking/runs ai_summary_rerank20-q8 ai_summary_rerank50-q8 ai_summary-qwen-rerank4b ai_summary-qwen --votes evaluation/benchmark/v1/votes-claude-opus-5-5.json --votes evaluation/benchmark/v1/votes-gpt-6.1-sol.json --votes evaluation/benchmark/v1/votes-gemini-4-neon.json --rulings evaluation/benchmark/v1/rulings.json --benchmark ../research/ai-summary-reranking/benchmark-10.json --json ../research/ai-summary-reranking/comparison.json
```

The scripts that made the lists and the column "Ungraded at 3" are not in the repository. The command gives the tables above at `c813fbf`. Since then the round of the VM run has graded the 8 ungraded results of `ai_summary_rerank20-q8`, which now scores 0.821; add `ai_summary_rerank-qwen` to it to compare the VM run at these 10 points.
