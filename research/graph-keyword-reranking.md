# Reranking the fusion of graph and keyword

For #116: `graph_keyword_rerank` takes the first 20 of `graph_keyword`, has a local reranker score each of them against the journey and returns the best 10. Compared with `graph_keyword` on [benchmark v1](benchmark-dataset.md) by the method of the [approach comparison](approach-comparison.md), and checked for a bias towards prostate cancer. Measured on 2026-12-06 on a MacBook Pro (M1 Pro, 16 GB) with a copy of the snapshot database. The lists are in [`approach-comparison/runs/`](approach-comparison/runs/), every number in [`comparison.json`](graph-keyword-reranking/comparison.json).

## Result

- **The reranker raises nDCG@10 from 0.411 to 0.567** with Qwen3-Reranker-4B, here in an 8-bit build. The lead is beyond chance (corrected p 0.003, 15 of 19 journeys higher), holds with the votes of each judge alone (0.004 to 0.010) and on `dev` (+0.155) and `holdout` (+0.157) alike. Precision@5 rises from 0.503 to 0.719, off-target@10 falls from 0.257 to 0.141.
- **It reaches the AI summary approach** (0.563, difference +0.004, p 0.80), and its results keep the matched terms and explanations of graph and keyword.
- **Qwen3-Reranker-0.6B helps less:** 0.502, ahead of `graph_keyword` beyond chance (+0.091, corrected p 0.013) but behind the 4B model (−0.065, corrected p 0.022; for two of the three judges alone).
- **No preference for prostate cancer.** The 4B model gains in all nine disease areas, in prostate cancer less than the median area (+0.098 against +0.134). Of what the best order of the 20 candidates would gain, it reaches 57 % in prostate cancer and 25 to 78 % elsewhere. What favours prostate cancer are the candidates: `graph_keyword` brings 12 fitting sources among its 20 there, 6 to 9 elsewhere ([bias](#is-the-reranker-biased)).
- **It needs a GPU.** On the MacBook a request takes 27 s with the 8-bit build, against 81 ms for `graph_keyword`. On the GPU VM the [earlier study](ai-model-candidates.md#response-time) took 2.9 s for 50 candidates with the same model in bf16; 20 candidates have not been timed there.
- **Not settled:** 14 of its 370 results have no grade yet, the 8-bit build stands in for the bf16 model of the GPU VM, and the controlled pairs have not run ([limitations](#limitations)).

## Graded results

All 37 points, with the grades of the jury and the later grades of its three judges.

| Variant | nDCG@10 | `dev` (20 points) | `holdout` (17 points) | Precision@5 | Off-target@10 | Judged@10 |
|---|---:|---:|---:|---:|---:|---:|
| `graph_keyword_rerank-qwen4b-q8` | 0.567 | 0.564 | 0.571 | 0.719 | 0.141 | 0.962 |
| `graph_keyword_rerank-qwen06b` | 0.502 | 0.505 | 0.499 | 0.562 | 0.181 | 0.965 |
| `ai_summary-qwen` | 0.563 | 0.540 | 0.590 | 0.611 | 0.178 | 1.000 |
| `graph_keyword` | 0.411 | 0.408 | 0.413 | 0.503 | 0.257 | 1.000 |

| Difference in nDCG@10 | All points | Journeys higher / lower | p, corrected | With each judge alone |
|---|---:|---:|---:|---|
| 4B − `graph_keyword` | +0.156 | 15 / 4 | 0.003 | Holds: 0.004 to 0.010 |
| 0.6B − `graph_keyword` | +0.091 | 14 / 5 | 0.013 | Holds: 0.021 to 0.042 |
| 4B − 0.6B | +0.065 | 13 / 6 | 0.022 | For two of three: 0.021, 0.050, 0.083 |
| 4B − `ai_summary-qwen` | +0.004 | 11 / 8 | 0.801 | Not beyond chance |

The p-values are corrected for the 15 comparisons between these four variants, keyword and graph. Against `graph_keyword`, the 4B model's precision@5 rises by 0.216 (corrected p 0.050) and its off-target@10 falls by 0.116 (0.005).

**Missing grades.** A result without a grade counts as 0. If all 14 were of grade 3, the 4B model would score 0.601. Scored on the graded candidates alone, the order of `graph_keyword` and the reranked order of the same 20 sources give 0.411 and 0.579 (15 of 19 journeys higher, p &lt; 0.001), so the lead does not come from the missing grades.

## Is the reranker biased?

The reranker has no part of its own for a disease: every request gets the same instruction, the first 512 tokens of the journey and the first 512 tokens of each title, abstract and subject list. A bias can enter in two ways: through the candidates, which come from graph and keyword, both built and tuned on prostate cancer journeys, and through the model, whose knowledge of rare diseases is thinner, as for language models in general ([Fact or Guesswork](https://arxiv.org/abs/2502.14275)).

| Area (points) | `graph_keyword` | 4B | 0.6B | Best order of the 20 | 4B: share of the possible gain | Fitting sources among the 20 |
|---|---:|---:|---:|---:|---:|---:|
| Prostate cancer (4) | 0.634 | 0.732 | 0.579 | 0.806 | 57 % | 12.0 |
| Other cancers (4) | 0.466 | 0.663 | 0.619 | 0.721 | 78 % | 8.8 |
| Heart (4) | 0.365 | 0.447 | 0.499 | 0.694 | 25 % | 7.3 |
| Diabetes and metabolism (6) | 0.298 | 0.431 | 0.428 | 0.590 | 46 % | 5.7 |
| Neurology (4) | 0.447 | 0.592 | 0.560 | 0.729 | 51 % | 8.0 |
| Mental health (4) | 0.313 | 0.557 | 0.402 | 0.643 | 74 % | 6.0 |
| Lung (3) | 0.510 | 0.551 | 0.576 | 0.677 | 25 % | 8.7 |
| Autoimmune (4) | 0.360 | 0.675 | 0.454 | 0.763 | 78 % | 8.8 |
| Infections (4) | 0.384 | 0.518 | 0.455 | 0.684 | 45 % | 7.8 |

Three to six points per area describe and cannot carry a test.

- **Every area gains with the 4B model, prostate cancer less than most.** The largest gains are in autoimmune diseases (+0.315), mental health (+0.244) and other cancers (+0.197). The 0.6B model even loses in prostate cancer (−0.055).
- **The candidates set the ceiling.** In prostate cancer the first 20 of `graph_keyword` hold 12 sources of grade 2 or 3, elsewhere 5.7 to 8.8. That is why prostate cancer stays the best area after reranking (0.732), not because the reranker prefers it.
- **No pull towards prostate cancer papers.** In benchmark v1 the candidates of other journeys hold almost none (0.3 % of their first 20), and none reaches a reranked first 10. On the [local database](#a-second-check-on-the-local-database), where they make up a large share, the reranker lowers their share in the first 10 of other journeys from 8.6 % to 5.7 % (4B) and 3.9 % (0.6B).
- **No preference for the most common source.** The reranked first 10 hold 360 PubMed papers, 8 Zenodo records, an arXiv preprint and a podcast episode, against 367 PubMed papers and 3 Zenodo records for `graph_keyword`; graph returns PubMed papers only.
- **Rare diseases:** the two points with a rare disease (Wilson disease) rise from 0.182 to 0.237; one of them loses 0.053. Too few to tell whether the model's thinner knowledge shows.

### A second check on the local database

The local database (9,968 documents, a large share on prostate cancer) with the older grades of the graph and cross-disease evaluations: 67 points of 5 prostate cancer journeys and the 49 graded points of 18 other diseases. Outside prostate cancer only about half of the first 10 have a grade, so the last column compares the two orders on the graded candidates alone.

| Group (points, journeys) | `graph_keyword` | 4B | 0.6B | Graded share of the first 10 | Graded candidates: `graph_keyword` → 4B |
|---|---:|---:|---:|---:|---|
| Prostate cancer (67, 5) | 0.618 | 0.635 | 0.630 | 96 % | 0.640 → 0.654 (p 0.25) |
| Other cancers (31, 10) | 0.183 | 0.232 | 0.210 | 47 % | 0.271 → 0.334 (p 0.002) |
| Other diseases (18, 8) | 0.323 | 0.285 | 0.288 | 78 % | 0.363 → 0.382 (p 0.39) |

The gains here are small, smaller than on benchmark v1, whose grades follow an intent written for each point. They point the same way: the reranker helps outside prostate cancer at least as much as in it.

## Failure modes

Read from the points where the 4B model lowers nDCG@10 the most:

- **The history outweighs the focus.** At `anthracycline-cardiomyopathy-e18` the focus is the decision for a defibrillator after a heart failure. The reranker moves heart failure drugs and the breast cancer treatment of the history to the top, three of them grade 0 (0.604 → 0.346).
- **The right drug in the wrong patient group.** At `stroke-carotid-e11` two papers on ramipril and amlodipine in other patients, grade 0, move into the first 5 (0.490 → 0.380).
- **No candidate fits.** At `asthma-biologic-e01`, a journey of one event that starts dupilumab, none of the 20 candidates is about dupilumab or another biologic; most are about tiotropium. The reranker can only reorder them (0.339 → 0.154; four of its first 10 have no grade).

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

## Limitations

- **14 results without a grade.** The three judges of the jury have to grade them; GPT-6.1 Sol needs the Codex CLI, which this machine did not have.
- **8 bits for bf16.** The GPU VM runs the bf16 weights. The two agree closely (above), but the lists of the GPU VM still have to be scored.
- **LLM judges and an LLM reranker.** The lead holds for each judge alone, but a preference for such results that all three share would not show there.
- **No controlled pairs.** The check without grades has 368 events, about three hours on the MacBook with the 8-bit build.
- **Nothing was tuned on the benchmark.** The depth of 20, the prompt and the two models were fixed before the runs, so the result on `holdout` is not fitted to it.

## Open steps

1. The jury grades the 14 results.
2. `RERANK_MODEL=qwen-4b` on the GPU VM and the matcher VM: the response time of `match_journey` with the bf16 model, and its lists on the snapshot against the 8-bit ones.
3. The controlled pairs with `graph_keyword_rerank`.

## Reproduce

With the worker serving the reranker, for the lists above its 8-bit build (`RERANK_MODEL=qwen-4b-q8`); the 0.6B model needs its entry in [`models.json`](../matcher/algorithms/ai-summary/models.json) back, with the revision above. `pool` writes the folder `graph_keyword_rerank` for every reranker: move it to [`approach-comparison/runs/`](approach-comparison/runs/) under the name of its model, such as `graph_keyword_rerank-qwen4b-q8`, before `compare` reads it.

```sh
DATABASE_URL=<snapshot database> RERANK_MODEL=qwen-4b-q8 node scripts/benchmark-v1.mjs pool <folder> 10 graph_keyword_rerank
cd matcher
pnpm --filter @matcher/evaluation compare ../research/approach-comparison/runs graph_keyword_rerank-qwen4b-q8 graph_keyword_rerank-qwen06b ai_summary-qwen graph_keyword keyword graph --votes evaluation/benchmark/v1/votes-claude-opus-5-5.json --votes evaluation/benchmark/v1/votes-gpt-6.1-sol.json --votes evaluation/benchmark/v1/votes-gemini-4-neon.json --rulings evaluation/benchmark/v1/rulings.json --json ../research/graph-keyword-reranking/comparison.json
```

The local stand-in for the 8-bit build and the scripts of the local check are not in the repository.
