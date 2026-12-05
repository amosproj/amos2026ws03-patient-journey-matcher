# Comparison of the matching approaches: summary

**The AI summary approach finds the best sources for a patient journey.** It leads in eight of nine disease areas, in six with Qwen and in two with its second model BGE-M3, and it is the only approach that is slow on the full database. Measured on 2026-12-04 and 2026-12-05 for #70. The method, all numbers and the weak points of every approach are in the [full comparison](approach-comparison.md).

![Ranking quality by approach: the AI summary approach with Qwen is ahead of the same approach with its second model BGE-M3, of the fusion of graph and keyword, of keyword and of graph, for the jury and for each judge alone.](approach-comparison/figures/quality.svg)

## What we did

- **Four approaches got the same requests:** keyword (the words a source shares with the journey), graph (the medical concepts that papers are annotated with, such as diagnoses and drugs), the fusion of the two, and the AI summary approach, where the model Qwen compares the meaning of the journey with each abstract. Each answered 37 points in time of 19 synthetic patient journeys from nine disease areas, on the same 10,000 documents.
- **Three LLM judges graded the results, no clinician did.** Every source in a first 10 has a grade from 0, a wrong disease or situation, to 3, a fit for the latest event of the journey.
- **The response time** was measured on the matcher VM, also on the full database of 769,141 documents.

## Results

| Approach | Ranking quality (10,000 documents) | Results on a wrong disease or situation (10,000 documents) | Response time (769,141 documents) |
|---|---:|---:|---:|
| AI summary (Qwen) | 0.563 | 18 % | 3.8 s |
| Graph + keyword | 0.411 | 26 % | 0.28 s |
| Keyword | 0.381 | 36 % | 0.17 s |
| Graph | 0.309 | 22 % | 0.27 s |

Ranking quality is the score nDCG@10 of the first 10 results: 1 would mean ten sources of grade 3. The second column is the share of the first 10 with grade 0, the third the median.

- **The lead of the AI summary approach is beyond chance,** and each of the three judges alone puts the four approaches in the same order.
- **The other three are close.** Only the fusion is ahead of graph beyond chance; the rest of their order is not settled.
- **Keyword returns the most results on a wrong disease or situation.**
- **The AI summary approach has two weak points.** It has no vector index, so its response time grows with the database. And it reacts least when a fact changes: in 18 pairs of a journey and its copy with one fact denied or taken out, 27 of its titles still name the fact, against 1 for graph.
- **A second model for it, BGE-M3, reaches 0.469:** Qwen stays the better one, for each judge. Whether BGE-M3 beats the other three approaches is not settled. It is as slow as Qwen and fails 8 of the 18 pairs with one fact changed.

![Median response time on the snapshot and on the full database: only the AI summary approach slows down markedly on the full database, with both of its models.](approach-comparison/figures/response-time.svg)

## What we recommend

Our reading of the results, not a measurement.

- **Keep keyword as the fallback.** It answers every journey within about 0.2 s and needs nothing but the database.

## Limits

- **LLM grades, no clinician.** A preference for AI-based results that all three judges share cannot be ruled out without grades from people.
- **19 synthetic journeys.** Small differences do not show, which is why the order of the other three approaches is open.
