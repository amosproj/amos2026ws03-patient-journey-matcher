# Candidates for the AI summary approach

A reranker and bigger encoders for the AI summary approach, tested on [benchmark v1](benchmark-dataset.md) once the GPU VM was there, on 2026-12-05. The result is not a change yet: the [open steps](#open-steps) are the task list of a follow-up issue. The variants without a model and BGE-M3 are in the [approach comparison](approach-comparison.md).

![nDCG@10 of today's AI summary approach and three candidates: with the 4B reranker 0.712, with the 8B reranker 0.711, with the 8B encoder 0.623, today 0.563. Each judge alone puts both rerankers ahead of today.](ai-model-candidates/figures/quality.svg)

## Result

- **A reranker after the encoder ranks clearly better.** Qwen3-Reranker-4B, which reorders the first 50 sources of today's encoder, raises nDCG@10 from 0.563 to 0.712. The lead is beyond chance (corrected p < 0.001), holds with the votes of each judge alone and on both sets of journeys, the locked `holdout` included (+0.162).
- **The 4B reranker is as good as the 8B one** (0.712 against 0.711) and takes 2.9 s per query instead of 4.2 s.
- **It guards better too:** precision@5 rises from 0.611 to 0.789, and the share of results with grade 0 in the first 10 falls from 18 % to 8 %.
- **A bigger encoder alone helps less:** Qwen3-Embedding-8B scores 0.623, not beyond chance (corrected p 0.086, for GPT-6.1 Sol alone 0.205).
- **Today's encoder reads only the start of a journey,** but reading all of it made its lists worse: they drift from the focus to the history ([screen](#the-screen-before-the-grades)).
- **Not settled:** the controlled pairs have not run, and the lists were made outside the matcher ([limitations](#limitations)).

## Graded results

All 37 points, with the grades of the jury and the later grades of its three judges for the sources it never saw ([grading round](#grading-round)). The lists are in [`approach-comparison/runs/`](approach-comparison/runs/), every number in [`comparison.json`](ai-model-candidates/comparison.json).

| Variant | nDCG@10 | `dev` (20 points) | `holdout` (17 points) | Precision@5 | Off-target@10 |
|---|---:|---:|---:|---:|---:|
| `ai_summary-qwen` (today) | 0.563 | 0.540 | 0.590 | 0.611 | 0.178 |
| `ai_summary-qwen-rerank4b` | 0.712 | 0.677 | 0.752 | 0.789 | 0.076 |
| `ai_summary-qwen-rerank8b` | 0.711 | 0.690 | 0.735 | 0.805 | 0.073 |
| `ai_summary-qwen8b` | 0.623 | 0.606 | 0.643 | 0.665 | 0.178 |

| Difference in nDCG@10 against today | All points | `dev` | `holdout` | Journeys where the variant is higher / lower | p, corrected | With each judge alone |
|---|---:|---:|---:|---:|---:|---|
| `ai_summary-qwen-rerank4b` | +0.149 | +0.138 | +0.162 | 17 / 2 | <0.001 | Holds: <0.001 for each |
| `ai_summary-qwen-rerank8b` | +0.148 | +0.151 | +0.145 | 15 / 4 | <0.001 | Holds: <0.001 for each |
| `ai_summary-qwen8b` | +0.060 | +0.066 | +0.052 | 13 / 6 | 0.086 | Not beyond chance: 0.039, 0.046, 0.205 |

The p-values are corrected for the six comparisons between the four variants.

- **The guards.** For both rerankers precision@5 rises beyond chance (corrected p 0.003 or less) and off-target@10 falls (0.002 or less); for the 8B encoder neither moves beyond chance.
- **The two rerankers** do not differ beyond chance (+0.001 for the 4B one, p 0.847).
- **By disease area** the 4B reranker is ahead of today in all nine areas, the 8B one in eight, not in infections.
- **The `holdout` journeys alone** (9 journeys, not corrected): the 4B reranker is ahead in all 9 (p 0.004), the 8B one in 7 (p 0.020), the 8B encoder in 6 (p 0.25).

![The first 10 of all points by grade: with the 4B reranker 224 results of grade 3 and 28 of grade 0, today 176 and 66.](ai-model-candidates/figures/grades.svg)

## How the candidates ran

- **Offline, on the snapshot.** The 10,000 documents were read from the snapshot database (every metadata hash equal to `corpus.tsv`) and encoded on the GPU VM (NVIDIA RTX PRO 6000, 96 GB) in a process of its own. The texts came from the functions the matcher uses: `metadataText` for a document (title, abstract, subject labels), `journeyState` and `queryText` for a query.
- **Control.** Today's encoder, run this way, gives the first 10 of `ai_summary-qwen` at 37 of 37 points and the vectors of the snapshot's index (cosine 0.9999999 or more). So the offline lists stand in for `pool`.
- **Reranker.** Qwen/Qwen3-Reranker-4B (revision `22e68366`) and -8B (`77d193c7`), in bf16. Each reorders the first 50 of today's encoder. The prompt is that of the model card with the encoder's instruction ("Given a patient's current medical situation and history, retrieve resources relevant to the current situation."), and the score is the probability of "yes". The query is what the encoder reads of it, its first 512 tokens; the document is its text as indexed. In bf16 scores often tie; a tie keeps the encoder's order.
- **Bigger encoder.** Qwen/Qwen3-Embedding-8B (revision `1d8ad4ca`), in bf16, with today's template, instruction and 512 tokens. Its vectors are cut to 1,024 dimensions and normalized again, so the index keeps the size of today's; a tie goes by document ID.
- **Model cards.** Each model first ran the example of its model card and gave the numbers printed there.

## Grading round

217 sources in the first 10 of the three candidates had no grade. To save the judges' time, only these were graded, not the whole pool as for [later variants](approach-comparison.md#later-variants):

- **Batches.** The 217 new pairs and 222 graded pairs for calibration, 6 per point from the candidates' first 10, chosen by a hash: 439 pairs in 37 batches, built as `blind` builds them (the same code rebuilds the first round's batches byte for byte). The [prompt of the jury](../matcher/evaluation/benchmark/v1/judge-prompt.md) word for word, one call per point.
- **Judges.** GPT-6.1 Sol through the Codex CLI, reasoning effort xhigh in the command; Gemini 4 Neon through the Antigravity CLI at High; Claude Opus 5.5 as one fresh subagent of Claude Code per point. Every point was answered at the first try.

| Judge | Same grade as before | Within one grade | Weighted kappa | Change of the mean grade |
|---|---:|---:|---:|---:|
| Claude Opus 5.5 | 83 % | 100 % | 0.912 | +0.02 |
| GPT-6.1 Sol | 92 % | 98 % | 0.946 | +0.03 |
| Gemini 4 Neon | 87 % | 99.5 % | 0.944 | −0.01 |

On the 222 calibration pairs, against each judge's vote of the first later round. All three pass the bar of 0.88, and none grades more leniently than before, so the smaller batches did not lift the grades.

- **The rule of the jury** gave 202 of the new pairs a grade. 15 went to the fourth judge, five to each model, with the [adjudicator prompt](../matcher/evaluation/benchmark/v1/adjudicator-prompt.md). Their rulings are in [`rulings.json`](../matcher/evaluation/benchmark/v1/rulings.json), next to the six of the first round, which stay.
- **One reading only.** A source the jury graded keeps its grade. Without the whole pool graded again, the second reading of the [later variants](approach-comparison.md#later-variants), with new grades for all sources, is missing.

## The screen before the grades

Before any new grade, 14 variants were screened on the 20 `dev` points with the grades that existed: today's encoder with longer queries and documents, Qwen3-Embedding-4B and -8B at full width and at 1,024 dimensions, and the two Qwen rerankers and bge-reranker-v2-m3, each with the whole journey or with the encoder's 512 tokens. A quarter to a half of their first 10 had no grade, so the screen ranked variants and did not measure them: its estimates for the rerankers were about 0.08 too low.

- **Today's encoder reads a median 28 % of a query.** All 37 queries are longer than its 512 tokens (median 1,839, at most 4,849), and 4,977 of the 10,000 documents are too. Yet with the whole journey its lists got worse (estimated 0.49 against 0.54 on `dev`). They moved from the focus to the history: from a bariatric operation to semaglutide, from belimumab to hydroxychloroquine.
- **The rerankers win by reading query and document together,** not by reading more: with the whole journey they scored about as with the encoder's 512 tokens, in about twice the time.
- **bge-reranker-v2-m3 did not help** at any input length (estimated 0.46 to 0.49).
- **Qwen3-Embedding-4B and -8B** scored alike, at full width and at 1,024 dimensions.

## Response time

On the GPU VM while it was otherwise idle: the model service held 10.7 GB, no transcription ran.

| Model | Per query | Documents per second when indexing |
|---|---:|---:|
| Today's encoder, Qwen3-Embedding-0.6B in fp32 | 24 ms | 77 |
| Qwen3-Embedding-8B in bf16 | 37 ms | 41 |
| Qwen3-Reranker-4B, 50 candidates | 2.9 s | |
| Qwen3-Reranker-8B, 50 candidates | 4.2 s | |

The reranker comes on top of the encoder and the search, which take about 4 s per call on the full database today ([response time](approach-comparison.md#response-time)). Indexing the full database with the 8B encoder would take about 5 hours on an idle GPU.

## Limitations

- **Picked on `dev`.** Three candidates were picked from 14 on `dev`, and the variants with the encoder's 512 tokens were added after a first look at it. `holdout` confirms them and is now spent: a further change, such as fewer candidates, has no clean check left.
- **No controlled pairs.** The reranker is not in the matcher yet, so the check that needs no LLM judges did not run.
- **LLM judges and LLM-based rerankers.** Both Qwen rerankers are built on a language model. A preference for such rerankers that all three LLM judges share would not show in the check per judge.
- **Offline lists.** The lists were made outside the matcher. The control reproduces today's encoder, but the matcher's own reranker stage still has to give the same lists.
- **One reading,** see the [grading round](#grading-round).
- **An earlier result.** In November a 0.6B reranker on a keyword or hybrid shortlist did not beat the encoder alone ([AI matching results](ai-matching-results/performance-report.md)). Here a bigger one reorders the encoder's own first 50.

## Open steps

The task list of the follow-up issue:

1. A reranker stage in the AI summary approach: Qwen3-Reranker-4B in the model service on the GPU VM, reordering the encoder's first 50 with the query the encoder reads.
2. Acceptance: on the snapshot database, `pool` gives the lists of `ai_summary-qwen-rerank4b` in [`approach-comparison/runs/`](approach-comparison/runs/), allowing swaps at near-ties.
3. The [controlled pairs](approach-comparison.md#controlled-pairs) with the reranker.
4. The response time of `match_journey` with the reranker, on the full database of the matcher VM.
5. A new check before any tuning, such as new journeys or a new split, as `holdout` is spent.

## Reproduce

```sh
cd matcher
pnpm --filter @matcher/evaluation compare ../research/approach-comparison/runs ai_summary-qwen ai_summary-qwen-rerank4b ai_summary-qwen-rerank8b ai_summary-qwen8b --votes evaluation/benchmark/v1/votes-claude-opus-5-5.json --votes evaluation/benchmark/v1/votes-gpt-6.1-sol.json --votes evaluation/benchmark/v1/votes-gemini-4-neon.json --rulings evaluation/benchmark/v1/rulings.json --json ../research/ai-model-candidates/comparison.json
cd ..
node scripts/comparison-figures.mjs research/ai-model-candidates quality grades
```

The offline scripts that made the lists, the screen and the grading batches are not in the repository.
