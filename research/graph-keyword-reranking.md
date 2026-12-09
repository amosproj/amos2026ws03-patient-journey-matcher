# Reranking the fusion of graph and keyword

For #116: `graph_keyword_rerank` takes the first 20 of `graph_keyword`, has a local reranker score each of them against the journey and returns the best 10. Compared with `graph_keyword` on [benchmark v1](benchmark-dataset.md) by the method of the [approach comparison](approach-comparison.md), and checked for a bias towards prostate cancer. Measured on 2026-12-06 on a MacBook Pro (M1 Pro, 16 GB) with a copy of the snapshot database. The lists are in [`approach-comparison/runs/`](approach-comparison/runs/), every number in [`comparison.json`](graph-keyword-reranking/comparison.json).

## Result

- **The reranker raises nDCG@10 from 0.411 to 0.584** with Qwen3-Reranker-4B, here in an 8-bit build. The lead is beyond chance (corrected p < 0.001, 16 of 19 journeys higher), holds with the votes of each judge alone (0.001 or less) and on `dev` (+0.172) and `holdout` (+0.176) alike. Precision@5 rises from 0.503 to 0.741, off-target@10 falls from 0.257 to 0.143.
- **It reaches the AI summary approach** (0.563, difference +0.021, p 0.89), and its results keep the matched terms and explanations of graph and keyword.
- **Qwen3-Reranker-0.6B helps less:** 0.515, ahead of `graph_keyword` beyond chance (+0.105, corrected p 0.003) but behind the 4B model (−0.069, corrected p 0.012; for each judge alone 0.011 to 0.043).
- **No preference for prostate cancer.** The 4B model gains in all nine disease areas, in prostate cancer less than the median area (+0.109 against +0.162). Of what the best order of the 20 candidates would gain, it reaches 64 % in prostate cancer and 25 to 80 % elsewhere. What favours prostate cancer are the candidates: `graph_keyword` brings 13 fitting sources among its 20 there, 6 to 10 elsewhere ([bias](#is-the-reranker-biased)).
- **It needs a GPU.** On the MacBook a request takes 27 s with the 8-bit build, against 81 ms for `graph_keyword`. With the bf16 model on the GPU VM, `match_journey` takes 1.0 s on the snapshot and 1.2 s on the full database ([response time](approach-comparison.md#response-time)).
- **Settled on 2026-12-09** in the [approach comparison](approach-comparison.md#what-the-reranker-adds): the results that had no grade were graded by the three judges of the jury (the numbers here include them), the bf16 model of the GPU VM scores 0.582 with lists close to the 8-bit ones, and its response time and controlled pairs were measured on the VMs (it passes all 18 pairs).

## Graded results

All 37 points, with the grades of the jury and the later grades of its three judges.

| Variant | nDCG@10 | `dev` (20 points) | `holdout` (17 points) | Precision@5 | Off-target@10 | Judged@10 |
|---|---:|---:|---:|---:|---:|---:|
| `graph_keyword_rerank-qwen4b-q8` | 0.584 | 0.580 | 0.590 | 0.741 | 0.143 | 1.000 |
| `graph_keyword_rerank-qwen06b` | 0.515 | 0.518 | 0.512 | 0.573 | 0.184 | 1.000 |
| `ai_summary-qwen` | 0.563 | 0.540 | 0.590 | 0.611 | 0.178 | 1.000 |
| `graph_keyword` | 0.411 | 0.408 | 0.413 | 0.503 | 0.257 | 1.000 |

| Difference in nDCG@10 | All points | Journeys higher / lower | p, corrected | With each judge alone |
|---|---:|---:|---:|---|
| 4B − `graph_keyword` | +0.174 | 16 / 3 | <0.001 | Holds: 0.001 or less |
| 0.6B − `graph_keyword` | +0.105 | 15 / 4 | 0.003 | Holds: 0.006 to 0.010 |
| 4B − 0.6B | +0.069 | 15 / 4 | 0.012 | Holds: 0.011 to 0.043 |
| 4B − `ai_summary-qwen` | +0.021 | 11 / 8 | 0.889 | Not beyond chance |

The p-values are corrected for the 15 comparisons between these four variants, keyword and graph. Against `graph_keyword`, the 4B model's precision@5 rises by 0.238 (corrected p 0.007) and its off-target@10 falls by 0.114 (0.007).

**Grades.** On 2026-12-06, 14 results of the 4B model and 13 of the 0.6B model had no grade and counted as 0: the 4B model then scored 0.567, the 0.6B model 0.502. The three judges of the jury graded them on 2026-12-09 ([grading round](approach-comparison.md#the-term-proximity-bonus-and-the-reranker)).

## Is the reranker biased?

The reranker has no part of its own for a disease: every request gets the same instruction, the first 512 tokens of the journey and the first 512 tokens of each title, abstract and subject list. A bias can enter in two ways: through the candidates, which come from graph and keyword, both built and tuned on prostate cancer journeys, and through the model, whose knowledge of rare diseases is thinner, as for language models in general ([Fact or Guesswork](https://arxiv.org/abs/2502.14275)).

| Area (points) | `graph_keyword` | 4B | 0.6B | Best order of the 20 | 4B: share of the possible gain | Fitting sources among the 20 |
|---|---:|---:|---:|---:|---:|---:|
| Prostate cancer (4) | 0.634 | 0.743 | 0.598 | 0.806 | 64 % | 12.8 |
| Other cancers (4) | 0.466 | 0.670 | 0.627 | 0.721 | 80 % | 9.0 |
| Heart (4) | 0.365 | 0.447 | 0.499 | 0.694 | 25 % | 7.3 |
| Diabetes and metabolism (6) | 0.298 | 0.471 | 0.457 | 0.623 | 53 % | 6.2 |
| Neurology (4) | 0.447 | 0.609 | 0.560 | 0.738 | 56 % | 8.3 |
| Mental health (4) | 0.313 | 0.573 | 0.422 | 0.672 | 72 % | 6.5 |
| Lung (3) | 0.510 | 0.618 | 0.600 | 0.703 | 56 % | 10.0 |
| Autoimmune (4) | 0.360 | 0.675 | 0.454 | 0.763 | 78 % | 8.8 |
| Infections (4) | 0.384 | 0.518 | 0.472 | 0.700 | 42 % | 8.0 |

Three to six points per area describe and cannot carry a test.

- **Every area gains with the 4B model, prostate cancer less than most.** The largest gains are in autoimmune diseases (+0.315), mental health (+0.260) and other cancers (+0.204). The 0.6B model even loses in prostate cancer (−0.036).
- **The candidates set the ceiling.** In prostate cancer the first 20 of `graph_keyword` hold 12.8 sources of grade 2 or 3, elsewhere 6.2 to 10.0. That is why prostate cancer stays the best area after reranking (0.743), not because the reranker prefers it.
- **No pull towards prostate cancer papers.** In benchmark v1 the candidates of other journeys hold almost none (0.3 % of their first 20), and none reaches a reranked first 10. On the [local database](#a-second-check-on-the-local-database), where they make up a large share, the reranker lowers their share in the first 10 of other journeys from 8.6 % to 5.7 % (4B) and 3.9 % (0.6B).
- **No preference for the most common source.** The reranked first 10 hold 360 PubMed papers, 8 Zenodo records, an arXiv preprint and a podcast episode, against 367 PubMed papers and 3 Zenodo records for `graph_keyword`; graph returns PubMed papers only.
- **Rare diseases:** the two points with a rare disease (Wilson disease) rise from 0.182 to 0.242; one of them loses 0.044. Too few to tell whether the model's thinner knowledge shows.

### A second check on the local database

The local database (9,968 documents, a large share on prostate cancer) with the older grades of the graph and cross-disease evaluations: 67 points of 5 prostate cancer journeys and the 49 graded points of 18 other diseases. Outside prostate cancer only about half of the first 10 have a grade, so the last column compares the two orders on the graded candidates alone.

| Group (points, journeys) | `graph_keyword` | 4B | 0.6B | Graded share of the first 10 | Graded candidates: `graph_keyword` → 4B |
|---|---:|---:|---:|---:|---|
| Prostate cancer (67, 5) | 0.618 | 0.635 | 0.630 | 96 % | 0.640 → 0.654 (p 0.25) |
| Other cancers (31, 10) | 0.183 | 0.232 | 0.210 | 47 % | 0.271 → 0.334 (p 0.002) |
| Other diseases (18, 8) | 0.323 | 0.285 | 0.288 | 78 % | 0.363 → 0.382 (p 0.39) |

The gains here are small, smaller than on benchmark v1, whose grades follow an intent written for each point. They point the same way: the reranker helps outside prostate cancer at least as much as in it.

## Failure modes

Read from the points where the 4B model lowers nDCG@10 the most, and one where no candidate fits:

- **The history outweighs the focus.** At `anthracycline-cardiomyopathy-e18` the focus is the decision for a defibrillator after a heart failure. The reranker moves heart failure drugs and the breast cancer treatment of the history to the top, three of them grade 0 (0.604 → 0.346).
- **The right drug in the wrong patient group.** At `stroke-carotid-e11` two papers on ramipril and amlodipine in other patients, grade 0, move into the first 5 (0.490 → 0.380).
- **No candidate fits.** At `asthma-biologic-e01`, a journey of one event that starts dupilumab, none of the 20 candidates is about dupilumab or another biologic; most are about tiotropium. The reranker can only reorder them (0.339 → 0.356).

## How it ran

- **Snapshot.** A dump of the snapshot database of the matcher VM, restored on the MacBook; `check` gives the lists of keyword, graph and `graph_keyword` at 37 of 37 points.
- **4B model, 8 bits.** The bf16 weights need 100 to 190 s per request on the MacBook, so the 8-bit build [`mradermacher/Qwen3-Reranker-4B-GGUF`](https://huggingface.co/mradermacher/Qwen3-Reranker-4B-GGUF) (file `Qwen3-Reranker-4B.Q8_0.gguf`, commit `c88ea171`, sha256 `dbf25082…`) ran on llama.cpp with Metal, through a local stand-in of the worker: prompt, cuts and HTTP contract of [`semantic.py`](../scripts/semantic.py), only the forward pass on llama.cpp. Against the bf16 model on 21 points of the local database: rank correlation 0.995 over the 20 candidates, 9.7 of the first 10 the same. The model card's example gives logit differences of 6.23 and −14.42, against 6.25 and −14.45 in bf16 on the same machine (the card prints 6.44 and −14.38).
- **0.6B model.** `Qwen/Qwen3-Reranker-0.6B` at revision `e61197ed`, in bf16 through the worker.
- **Lists.** The match service with the variant `graph_keyword_rerank`, as `pool` calls it but without the 60 s limit of the MCP client, with the limit 20 to keep the reranked order of all candidates; the first 10 are the run.

## Response time

On the MacBook, median per request: `graph_keyword` and the 8-bit build on the snapshot, the bf16 runs on the local database. The GPU VM was not used.

| Variant | Median |
|---|---:|
| `graph_keyword` | 81 ms |
| With the 4B model, 8 bits (llama.cpp, Metal) | 26.9 s |
| With the 4B model, bf16 (PyTorch, MPS) | 100 to 190 s, the machine swaps |
| With the 0.6B model, bf16 | about 19 s |

With the bf16 model on the GPU VM it takes 1.0 s on the snapshot and 1.2 s on the full database ([approach comparison](approach-comparison.md#response-time)).

## Limitations

- **8 bits for bf16.** The GPU VM runs the bf16 weights. The two agree closely (above), and the lists of the GPU VM score 0.582 against 0.584 for the 8-bit ones ([approach comparison](approach-comparison.md#what-the-reranker-adds)).
- **LLM judges and an LLM reranker.** The lead holds for each judge alone, but a preference for such results that all three share would not show there.
- **Controlled pairs for the bf16 model only.** They ran in the [approach comparison](approach-comparison.md#controlled-pairs), not for these two builds.
- **Nothing was tuned on the benchmark.** The depth of 20, the prompt and the two models were fixed before the runs, so the result on `holdout` is not fitted to it.

## Open steps

Done on 2026-12-09 in the [approach comparison](approach-comparison.md#what-the-reranker-adds): the grades, the lists and the response time of the bf16 model with `RERANK_MODEL=qwen-4b` on the VMs, and the controlled pairs.

## Reproduce

With the worker serving the reranker, for the lists above its 8-bit build (`RERANK_MODEL=qwen-4b-q8`); the 0.6B model needs its entry in [`models.json`](../matcher/algorithms/ai-summary/models.json) back, with the revision above. `pool` writes the folder `graph_keyword_rerank` for every reranker: move it to [`approach-comparison/runs/`](approach-comparison/runs/) under the name of its model, such as `graph_keyword_rerank-qwen4b-q8`, before `compare` reads it. The folder `graph_keyword_rerank` there holds the lists of the bf16 model of the [approach comparison](approach-comparison.md#what-the-reranker-adds).

```sh
DATABASE_URL=<snapshot database> RERANK_MODEL=qwen-4b-q8 node scripts/benchmark-v1.mjs pool <folder> 10 graph_keyword_rerank
cd matcher
pnpm --filter @matcher/evaluation compare ../research/approach-comparison/runs graph_keyword_rerank-qwen4b-q8 graph_keyword_rerank-qwen06b ai_summary-qwen graph_keyword keyword graph --votes evaluation/benchmark/v1/votes-claude-opus-5-5.json --votes evaluation/benchmark/v1/votes-gpt-6.1-sol.json --votes evaluation/benchmark/v1/votes-gemini-4-neon.json --rulings evaluation/benchmark/v1/rulings.json --json ../research/graph-keyword-reranking/comparison.json
```

The local stand-in for the 8-bit build and the scripts of the local check are not in the repository.
