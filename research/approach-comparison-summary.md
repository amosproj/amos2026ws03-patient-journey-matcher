# Comparison of the matching approaches: summary

**The AI summary approach with a reranker finds the best sources for a patient journey.** It is clearly ahead of the next two, the AI summary approach alone and graph plus keyword with a reranker, which score alike and clearly ahead of keyword, graph and their plain fusion. All three need the GPU VM. The term proximity bonus for keyword brings no measurable gain. Measured from 2026-12-04 to 2026-12-14 for #70, #116, #130 and #134. The method, all numbers and the weak points of every approach are in the [full comparison](approach-comparison.md).

![Ranking quality by approach: the AI summary approach with the reranker scores highest, then graph plus keyword with the reranker and the AI summary approach with Qwen, which cannot be told apart, ahead of the AI summary approach with BGE-M3, graph plus keyword, keyword with and without the term proximity bonus, and graph, for the jury and for each judge alone.](approach-comparison/figures/quality.svg)

## What we did

- **Four approaches got the same requests:** keyword (the words a source shares with the journey), graph (the medical concepts that papers are annotated with, such as diagnoses and drugs), the fusion of the two, and the AI summary approach, where the model Qwen compares the meaning of the journey with each abstract. Each answered 37 points in time of 19 synthetic patient journeys from nine disease areas, on the same 10,000 documents.
- **Three additions were measured the same way:** a reranker, a second model that reads the journey with each of the first 20 results of graph plus keyword and puts them in a new order, the same reranker on the first 20 of the AI summary approach, and a bonus for keyword when two medical terms of the latest event stand close together in a title or abstract.
- **Three LLM judges graded the results, no clinician did.** Every source in a first 10 has a grade from 0, a wrong disease or situation, to 3, a fit for the latest event of the journey. The 21 sources that only the reranked AI summary approach returned have the grades of two judges so far; the third will grade them later.
- **The response time** was measured on the matcher VM, also on the full database of 790,029 documents.

## Results

| Approach | Ranking quality (10,000 documents) | Results on a wrong disease or situation (10,000 documents) | Response time (790,029 documents) |
|---|---:|---:|---:|
| AI summary (Qwen) + reranker | 0.694 | 11 % | 4.1 s |
| Graph + keyword + reranker | 0.582 | 14 % | 1.2 s |
| AI summary (Qwen) | 0.563 | 18 % | 3.1 s |
| Graph + keyword | 0.411 | 26 % | 0.32 s |
| Keyword + term proximity | 0.394 | 36 % | 0.38 s |
| Keyword | 0.381 | 36 % | 0.15 s |
| Graph | 0.309 | 22 % | 0.30 s |

Ranking quality is the score nDCG@10 of the first 10 results: 1 would mean ten sources of grade 3. The second column is the share of the first 10 with grade 0, the third the median.

- **The reranker lifts the AI summary approach from 0.563 to 0.694,** ahead of every other approach beyond chance, for the jury and for each judge alone. It returns the fewest results on a wrong disease or situation, 11 % of its first 10.
- **The reranker lifts graph plus keyword from 0.411 to 0.582,** level with the AI summary approach alone. Both leads over keyword, graph and their plain fusion are beyond chance, and each of the three judges alone puts the approaches in the same order.
- **The term proximity bonus adds 0.013 to keyword, which is within chance.** It mostly reorders the same results and costs about 0.2 s per request.
- **The other three are close.** Only the fusion is ahead of graph beyond chance; the rest of their order is not settled.
- **Keyword returns the most results on a wrong disease or situation,** with or without the bonus; the reranked AI summary approach returns the fewest.
- **The AI summary approach has two weak points.** It has no vector index, so its response time grows with the database. And it reacts least when a fact changes: in 18 pairs of a journey and its copy with one fact denied or taken out, 30 of its titles still name the fact, 34 with the reranker, against 1 for graph.
- **The reranker needs the GPU VM for every request,** about 0.9 s on top of either approach. On graph plus keyword it keeps the reaction to a changed fact: 7 of its titles name a fact the journey denies or does not have, against 6 without it. With the AI summary approach it fails 3 of the 18 pairs, each by a single title ([why](approach-comparison.md#controlled-pairs)).
- **A second model for the AI summary approach, BGE-M3, reaches 0.469:** Qwen stays the better one, for each judge. Whether BGE-M3 beats the approaches without a model is not settled. It is as slow as Qwen and fails 9 of the 18 pairs with one fact changed.

![Median response time on the snapshot and on the full database: only the AI summary approach slows down markedly on the full database, with both of its models; the reranker adds about a second on both.](approach-comparison/figures/response-time.svg)

## What we recommend

Our reading of the results, not a measurement.

- **Keep keyword as the fallback.** It answers every journey within about 0.2 s and needs nothing but the database.

## Limits

- **LLM grades, no clinician.** A preference for AI-based results that all three judges share cannot be ruled out without grades from people.
- **19 synthetic journeys.** Small differences do not show, which is why the order of the other three approaches is open, and whether the term proximity bonus helps.
