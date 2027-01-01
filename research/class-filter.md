# Class filter

For #148: with `CLASS_FILTER=1` the matcher searches only the documents that share a [disease class](document-classes.md) with the patient ([how it works](../Documentation/design/storage.md#document-classes)). It improves the keyword approach and makes the AI summary search faster, but a wrong or missing class hides documents, so it is off by default. Measured on 2026-12-30.

## Quality

[Benchmark v1](benchmark-dataset.md), 37 points, nDCG@10 and test as in the [approach comparison](approach-comparison.md); a result without a grade counts as 0.

| Approach | Off | On | Journeys higher / lower | p | Grade 0 in the first 10 | Without a grade |
|---|---:|---:|---:|---:|---:|---:|
| `keyword` | 0.381 | 0.421 | 9 / 1 | 0.004 | 103 → 72 | 30 → 41 |
| `graph` | 0.239 | 0.236 | 1 / 3 | 0.375 | 55 → 53 | 79 → 82 |
| `graph_keyword` | 0.385 | 0.389 | 7 / 7 | 0.642 | 72 → 63 | 40 → 43 |
| `graph_keyword_rerank` | 0.533 | 0.544 | 4 / 4 | 0.633 | 51 → 42 | 37 → 41 |
| `ai_summary` | 0.563 | 0.573 | 4 / 2 | 0.188 | 66 → 55 | 0 → 4 |
| `ai_summary_rerank` | 0.697 | 0.701 | 2 / 2 | 0.750 | 39 → 36 | 0 → 2 |

- Only the gain of keyword is beyond chance (p 0.023 corrected for the six approaches).
- At the 35 points with a class, the filter keeps 437 of the 442 sources of grade 3 and leaves on average 619 of the 10,000 documents.
- Adding general fields such as "Cardiology in general" undoes the gain (keyword 0.385), so they are not used.

## Speed

Median time of the search on a MacBook, with finding the classes but without encoder and reranker; keyword at all 37 points, AI summary at 8:

| Search | Documents | Off | On |
|---|---:|---:|---:|
| `keyword`, metadata only | 744,252 | 50 ms | 47 ms |
| `ai_summary` | 186,135 | 397 ms | 53 ms |

The classes were approximated from MeSH subjects and the vectors are those of the snapshot, repeated. Graph and full texts were not measured.

## Recommendation

Keep it off by default. Turn it on where the AI summary search is too slow, or for keyword, after repeating both measurements on the matcher VM. The setting applies to all approaches of a server.

## Limitations

- **Rebuilt snapshot:** no full texts, and a graph index from MeSH terms only, as PubTator3 did not answer. Compare keyword, graph and their fusions only within this page; AI summary gives the same sources in the same order as the approach comparison at 37 of 37 points.
- **Unclassified documents** are not found when the patient has a class.
- **Diseases without a class,** such as Wilson disease, are searched without the filter, but not if the patient also has a disease with a class.
- **Diagnoses are read with mistakes,** also those ruled out or of relatives: "Keine Allergien, kein Asthma" can still give a class, and a code without a MeSH disease in our terminology stays when a later event rules it out in text only.
- **The ICD-10 codes** in [`class-diagnoses.json`](../matcher/approaches/data/class-diagnoses.json) were written with an AI model and not reviewed by a clinician.

## Reproduce

On a snapshot database with `document_classes`, once without `CLASS_FILTER` and once with it; then score the lists as in the [approach comparison](approach-comparison.md). The lists and scripts of this measurement are not in the repository.

```sh
CLASS_FILTER=1 DATABASE_URL=<snapshot database> SEMANTIC_MODELS=qwen RERANK_MODEL=qwen-4b node scripts/benchmark-v1.mjs pool <folder> 10
```
