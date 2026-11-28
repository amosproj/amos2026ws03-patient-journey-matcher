# Document pre-filter (#92)

Can cheap rules or a small classifier drop documents that help no patient, before they are indexed? We tested both on the VM's `documents` table (612,527 documents, 28 November 2026).

**Result: no.** No approach meets both bars at once. The only safe rule drops 0.04% of the table. Every rule that drops 2% or more also drops many documents that could help a patient. The classifier finds no safe cut-off at all, and a small local LLM is far too slow for the whole table. So we recommend dropping nothing automatically. The `erratum` rule would be the only safe candidate.

## Question and success criteria

A document is **unhelpful** if it helps no patient with any disease:

- **Group 1, not usable for patients:** pure lab or animal work, pure methods or statistics papers, topics only about clinicians' work.
- **Group 2, little information:** errata, corrections, and letters, comments or editorials that only react to another paper, and documents whose title and summary say nothing usable.

A missing summary alone does not make a document unhelpful: if the title shows a useful paper, it is kept. Lab work about a drug patients take, regional statistics and rare patient subgroups are kept too. In doubt, keep. The full guide is in [`prefilter/labels.json`](prefilter/labels.json).

Redundant documents, such as a preprint and its journal version, are out of scope: finding them means comparing documents with each other, which is deduplication, not filtering.

A pre-filter can only remove part of the matching noise. In the hand judgments of #11, 18 of 58 matches are graded 0 or 1, but only one of them is unhelpful on its own. The other 17 are good papers for the wrong patient or phase, which a pre-filter cannot see.

Fixed before measuring:

| Bar | Condition |
|---|---|
| Safety | At most about 1 in 100 dropped documents should have been kept: at most 1 wrong in a random sample of 300 drops |
| Usefulness | Drops at least 2 to 3% of all documents |
| Speed and cost | VM CPU only, no paid API, a pass over all documents in one night |
| Baseline | Rules first; the classifier must drop clearly more than the rules while staying safe |

## Method

1. **Approaches.**
   - **Rules:** SQL conditions on the document's metadata.
   - **Classifier:** a logistic regression on the Qwen3-Embedding-0.6B vectors that the AI index already stores. It only judges documents the rules keep. Its cut-off is chosen on out-of-fold scores (5 folds) and must drop at least 100 training documents with at most 1% of them labeled keep.
2. **Samples.**
   - **Training:** 700 documents. 500 were enriched for unhelpful candidates (rule hits, documents the LLM grades of #58 never put above 1, lab-like titles, the rest random). 200 more were the documents the first classifier was surest to drop.
   - **Random test:** 300 documents from the whole table.
   - **Drops:** 300 random rule drops, plus 30 per rule where the 300 held fewer.
3. **Labels.** An LLM proposed a label for every document. Its label counts unless a person changes it.
   - Claude Opus 5.5 labeled 938 documents, as parallel agents reading 25 documents per batch.
   - Codex (luna 6, medium effort) labeled 377.
   - Qwen3-4B labeled 123 under an earlier definition; 121 of them were relabeled by Claude, 2 were checked by a person.

   All proposals follow the definition above.
4. **Measure.** Count the drops on the whole table and check them against the labeled drop samples.

## Results

### Rules

| Rule | Drops in the table | Checked drops | Labeled keep |
|---|---|---|---|
| `erratum`: errata notices and "Correction to …" titles | 269 (0.04%) | 30 | 0 |
| `reaction_without_abstract`: editorial, comment or letter with a summary under 200 characters | 15,254 (2.5%) | 291 | 116 |
| **Both (the rule set)** | **15,521 (2.5%)** | **300** | **116 (39%; 95% upper bound 44%)** |
| Variant: `no_summary` | 35,210 (5.7%) | 289 | 114 |
| Variant: `short_summary` (under 200 characters) | 6,720 (1.1%) | 9 | 2 |
| Variant: `no_summary_no_full_text` | 26,310 (4.3%) | 200 | 79 |

Variants are only reported, not part of the rule set.

- **`erratum` is safe but tiny.** 0 wrong in 30 checked; all 269 such documents exist, so no sample of 300 is possible. PubMed also tags the corrected article itself "Published Erratum", for example a gout guideline and a systematic review. The rule therefore only counts a document that is not also a "Journal Article".
- **`reaction_without_abstract` is not safe.** Many letters without an abstract are research letters, case reports or short trial reports. Their titles show a finding a patient could use.
- **Missing or short summaries are not a safe signal.** That follows from the definition: about 40% of these documents have a title that shows a useful paper.

### Classifier

| Training run | Labels used | Unhelpful | Labeled keep among the 100 lowest scores | Safe cut-off |
|---|---|---|---|---|
| 500 enriched | 268 | 42 | not possible (fewer than 100 unhelpful) | none |
| + 200 low-score | 468 | 144 | 29 | none |
| All labels under the final definition | 509 | 153 | 26 | none |

The classifier ranks documents sensibly: the 10 lowest scores hold 1 document labeled keep. But at 100 drops about a quarter are keep, far from 1%. The embedding mostly captures the topic, while the guide splits on whether the topic is usable: a mouse study of a mechanism versus a mouse study of a drug patients take. Of the 700 training documents, 124 (18%) had no embedding and could not be judged at all.

The fallback in the plan, a small local LLM on the classifier's uncertain band, was not built. The band holds as many keep as unhelpful documents, so it is not small, and a local LLM is too slow for that many documents (see [speed and cost](#speed-and-cost)).

### How common unhelpful documents are

In the random sample of 300, 34 documents are unhelpful (11%, 95% interval about 8 to 15%): 23 in group 1 and 11 in group 2. Group 1 needs reading the content, which metadata rules cannot do. Group 2 is about 4% of the table, but most of it looks the same in metadata as short research letters that are kept.

### Speed and cost

All rules over the whole table take 0.4 seconds in Postgres. Scoring with the classifier is one dot product per document. Neither was the problem.

A small local LLM is too slow to filter the table. Qwen3-4B took about 4 seconds per document on a Mac GPU, measured on a first run of 3 label proposals. At that speed all 612,527 documents take about 28 days, and the bar is one night on the VM's CPU, about 20 documents per second.

## Limitations

- **The labels are LLM labels.** A person checked 2 of 1,317. The safety numbers are measured against Claude's judgment, not a person's. The finding is robust to this, since the gap to the bar is large (39% wrong versus 1%). No person has checked the drop samples.
- **The definition decides the result.** With "a missing summary is group 2", `no_summary` would pass easily. We chose the patient-friendly definition: "in doubt, keep" and "judge by the title".
- **The classifier sees only half the table.** It needs the stored embeddings, which existed for 309,853 of 609,968 documents when the study began. Even a safe classifier could not judge the rest.

## Proposal not adopted: a reviewed drop list

Since nothing is safe to drop automatically, we also tried a drop list that a person reviews. Rules only propose drops. A person drops or keeps each one, and only a dropped document leaves the indexes and the match results. The document itself stays stored, so a drop can be undone.

It was not adopted. The only safe rule drops 269 documents (0.04%). That does not justify a new table, a review screen and an extra step for every index. This is a research issue, so the study keeps no product code. If a safe rule with a larger share is found, this design is the starting point.

## Reproduce

The study's script, the trained classifier, a screen for reading and changing the labels, and the drop list are in commit [`897f092`](https://github.com/amosproj/amos2026ws03-patient-journey-matcher/tree/897f0928d7509b9c7646c6f4d5c35127a8022b04). The measurements only read the VM's database, through the SSH tunnel. The labels and the results are in [`prefilter/`](prefilter/).
