# Temporal bonus

For #77: keyword and graph can favor sources on recent events of the journey ([event recency](../Documentation/design/keyword-matching.md)). `TEMPORAL_WEIGHT` is the bonus for an event on the focus date, 0.2 in this measurement, and it halves every 365 days before that date. On [benchmark v1](benchmark-dataset.md) the bonus showed no gain, so it is off by default. Measured on 2026-12-14 against the frozen snapshot of the matcher VM, with the bonus off and on.

![The first 10 of all points by grade, each variant without and with the temporal bonus: keyword holds 133 results of grade 0 without it and 103 with it, and 107 and 104 of grade 3; the reranked fusion 151 and 144 of grade 3. A result without a grade is not drawn: 33 for keyword with the bonus, 20 for the reranked fusion, 8 for the fusion, 4 for graph.](temporal-bonus/figures/grades.svg)

The figure draws no result without a grade: with the bonus keyword has 33 of them, the reranked fusion 20, the fusion 8 and graph 4. So keyword's shorter red bar is no gain by itself.

## Result

- **No variant is shown to rank better.** With a result without a grade counted as 0, all four score lower with the bonus. Counted as grade 3, all four would score higher. With such results left out, only keyword is higher, by 0.017 and not beyond chance.
- **The reranked fusion, the best of the four, is lower in two of the three readings.** With ungraded results at 0 its nDCG@10 falls from 0.582 to 0.556: lower in 12 journeys, higher in 3, corrected p 0.016, for each judge alone 0.005 to 0.022. With them left out it falls to 0.567, which is not beyond chance (corrected p 0.076); with them at grade 3 it would rise to 0.603. The bonus changes which 20 candidates of graph and keyword the reranker reads: 16 results of grade 3 leave its first 10 and 9 come in, with 20 that have no grade.
- **Keyword swaps results of grade 0 for results without a grade.** 40 results of grade 0 leave its first 10 and 10 come in, with 33 that have no grade; its results of grade 3 stay level (107 and 104). With ungraded results left out, off-target@10 falls from 0.359 to 0.316 (corrected p 0.016). Whether keyword gains depends on those 33 results.
- **Graph hardly changes.** 7 of its 370 results are new, and its score stays within 0.005.
- **The prostate cancer journeys, which run over years, show no gain either.** On their 129 points (`make benchmark-graph`, timeline as input) keyword goes from 0.554 to 0.552, graph from 0.540 to 0.506 and their fusion from 0.582 to 0.569. With ungraded results left out, keyword is at 0.563, a little higher for each of the ten patients; graph goes from 0.570 to 0.563 and the fusion from 0.601 to 0.596.
- **The bonus of semantic search and the rerankers was removed.** The pull request also raised the score of a source whose title or subject labels name an event of the journey word for word. The journeys are German and the titles English, so it acted at 2 of the 37 points, both through escitalopram, and there against the focus: at `anxiety-disorder-e08`, where the patient switches from escitalopram to venlafaxine, four results of grade 3, three of them on venlafaxine, left the first 10 of the reranked AI summary approach. The search of the AI summary approach also took 4.4 s instead of 3.4 s on the full database (one journey, five rounds, while another benchmark ran on the VM).

## Graded results

nDCG@10 with the grades of the jury and the later grades of its three judges. "With the bonus" counts a result without a grade as 0, as `compare` does, and "Ungraded at 3" as grade 3. "Ungraded left out" drops such results from the first 30 of a variant, or from the 20 the reranker read, and scores the first 10 of the rest. Without the bonus every result has a grade. The p-values are corrected for the 28 pairs of the eight lists.

| Variant | Without the bonus | With the bonus | Journeys higher / lower | p, corrected | Ungraded left out | Ungraded at 3 | First 10 changed | Results without a grade |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `graph_keyword_rerank` | 0.582 | 0.556 | 3 / 12 | 0.016 | 0.567 | 0.603 | 27 of 37 points | 20 of 370 |
| `graph_keyword` | 0.411 | 0.401 | 8 / 10 | 0.349 | 0.405 | 0.417 | 32 | 8 |
| `keyword` | 0.381 | 0.379 | 10 / 8 | 0.889 | 0.398 | 0.441 | 31 | 33 |
| `graph` | 0.309 | 0.304 | 4 / 6 | 0.170 | 0.306 | 0.311 | 16 | 4 |

## How it ran

- **Lists.** [`benchmark-v1.mjs pool`](../scripts/benchmark-v1.mjs) ran on a MacBook against the frozen snapshot on the matcher VM, opened read-only: `match_journey` over MCP as for every variant of the [approach comparison](approach-comparison.md), once with the bonus off and once on. Off, the code returned the stored lists of all four variants at 37 of 37 points. The reranker was Qwen3-Reranker-4B in bf16 on the GPU VM.
- **Settings.** A weight of 0.2 and 365 days, the values of the pull request, fixed before any run. No other value was tried.
- **Code.** The pull request before its review fixes (`7340913`). Keyword, graph and their fusion rank as today's code does with `TEMPORAL_WEIGHT=0.2`: both give the same answers at all points of the prostate cancer run. Today's code has not run on the snapshot. The bonus of the reranker, removed since, still acted at the two points of `Bench-Anxiety-Disorder`; on the other 35 points the reranked fusion goes from 0.583 to 0.558.
- **Prostate cancer journeys.** On a copy of 29,720 documents of the VM's database, with the grades of [matching evaluation](matching-evaluation.md).

## Limitations

- **The results without a grade decide.** The two readings bound the score: every variant is lower with them at grade 0 and higher with them at grade 3. A [grading round](benchmark-dataset.md#grades-for-later-variants) for the 45 new pairs would settle it.
- **Benchmark v1 can hardly show what recency is for.** At 26 of its 36 points with context, every older event lies within a year of the focus, so nearly every event gets most of the bonus. The prostate cancer journeys run over years, but keyword and graph were built on them.
- **One weight.** Only 0.2 with 365 days was measured.
- **Off-target@10 skips a result without a grade,** so keyword's fall from 0.359 to 0.278 in `comparison.json` is no gain by itself.

## Reproduce

[`runs/`](temporal-bonus/runs/) holds the lists of the four variants with the bonus as `<variant>-temporal`, and copies of their stored lists without it. To rank with the bonus on the snapshot database:

```sh
TEMPORAL_WEIGHT=0.2 DATABASE_URL=<snapshot database> RERANK_MODEL=qwen-4b node scripts/benchmark-v1.mjs pool <folder> 10 keyword,graph,graph_keyword,graph_keyword_rerank
```

The command writes the lists under the plain variant names, and those of `keyword-proximity` with them. Today's code has not run it: for the reranked fusion it gives other lists at the two points of `Bench-Anxiety-Disorder` ([how it ran](#how-it-ran)).

The scores and the figure:

```sh
cd matcher
pnpm --filter @matcher/evaluation compare ../research/temporal-bonus/runs graph_keyword_rerank graph_keyword_rerank-temporal graph_keyword graph_keyword-temporal keyword keyword-temporal graph graph-temporal --votes evaluation/benchmark/v1/votes-claude-opus-5-5.json --votes evaluation/benchmark/v1/votes-gpt-6.1-sol.json --votes evaluation/benchmark/v1/votes-gemini-4-neon.json --rulings evaluation/benchmark/v1/rulings.json --json ../research/temporal-bonus/comparison.json
cd .. && node scripts/comparison-figures.mjs research/temporal-bonus grades
```

The scripts behind the columns "Ungraded left out" and "Ungraded at 3", the counts of changed results and the prostate cancer run are not in the repository.
