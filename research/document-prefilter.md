# Document pre-filter (#92, #117)

Can cheap rules or a small classifier drop documents that help no patient, before they are indexed? We tested both on the VM's `documents` table (612,527 documents, 28 November 2026). #117 then tested larger local models on the GPU VM ([GPU models](#gpu-models-117)).

**Result: no.** No approach meets both bars at once. The only safe rule drops 0.04% of the table. Every rule that drops 2% or more also drops many documents that could help a patient. The classifier finds no safe cut-off at all, and a small local LLM, as we ran it, is far too slow for the whole table. Open decision models such as Kev are fast enough, but on a first sample they are not safe either. On the GPU, speed is no longer the problem: the whole table takes about 1.5 hours. But the best setup still drops about 10% documents that should be kept, ten times the bar. So we recommend dropping nothing automatically. The `erratum` rule would be the only safe candidate.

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
3. **Labels.** An LLM proposed a label for every document: keep, or unhelpful in group 1 or 2. Its label counts unless a person changes it. A drop of a document labeled keep counts as a wrong drop.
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

A small local LLM is too slow to filter the table, as we ran it. Qwen3-4B took about 4 seconds per document on a Mac GPU, measured on a first run of 3 label proposals. At that speed all 612,527 documents take about 28 days, and the bar is one night on the VM's CPU, about 20 documents per second.

That run was slow by setup as well as by hardware: an Apple M5 with 16 GB, Hugging Face transformers in bf16 with eager attention, one document at a time, and up to 128 generated tokens for a label and a reason. Most of the time went into generating those tokens.

**Measured: two open decision models on the M5** (29 November 2026). We ran [Kev-0.8B](https://huggingface.co/jaredpalmer/kev-0.8b) and [Kev-4B](https://huggingface.co/jaredpalmer/kev-4b) (Apache-2.0, see [below](#open-decision-models)) through Kev's own server, on MLX in bf16. The input was 40 PubMed documents from the labels, 20 labeled keep and 20 unhelpful: title, publication types and summary, about 380 tokens per request with the question. The question was a short version of the guide: "Could this document help a patient with any disease understand their situation or treatment? In doubt, keep", with the options keep and unhelpful. Speed was measured over all 40 after 3 warm-up documents, with the prefix cache off.

| | Kev-0.8B | Kev-4B |
|---|---|---|
| Documents per second, one at a time | 11.9 | 2.5 |
| Documents per second, 8 requests at once | 12.3 | 2.5 |
| Time per document, median and 95th percentile | 84 and 180 ms | 396 and 811 ms |
| Whole table at that speed (estimated) | 14 hours | 2.9 days |
| Agrees with the labels | 26 of 40 | 28 of 40 |
| Unhelpful documents caught | 6 of 20 | 10 of 20 |
| Drops labeled keep | 0 of 6 | 2 of 12 |
| Range of the probability of unhelpful | 0.28 to 0.63 | 0.13 to 0.92 |

Sending 8 requests at once does not help: on MLX, Kev runs them one after another. The whole-table times assume the same document length as the sample; the table has more documents without a summary, so they may be somewhat shorter. 40 documents cannot show whether a model meets the safety bar of 1 wrong in 100 drops.

**Everything else in the table below is an estimate, not a measurement.** Besides the rules, the logistic regression, Qwen3-4B and the two Kev models, no model was run, and no 24 GB GPU was used. The estimates come from compute per document (about 2 × parameters × 500 prompt tokens), assuming about 3 to 8 TFLOPS usable on the M5 and about 100 on a 24 GB RTX 4090. They may be off by a factor of 2 either way. A 3090 is about half as fast as a 4090.

| Model and setup | M5, documents per second | M5, whole table | 4090, documents per second | 4090, whole table |
|---|---|---|---|---|
| Qwen3-4B, generates label and reason (as run) | **0.25, measured** | **28 days, measured** | estimated: 2 one at a time, 15 batched (vLLM) | estimated: 3.5 days, 11 hours |
| Qwen3-4B, reads the label from the logits | estimated: 1 to 2 | estimated: 4 to 7 days | estimated: 20 to 35 | estimated: 5 to 8 hours |
| Kev-4B | **2.5, measured** | **2.9 days, from the measured speed** | estimated: 20 to 35 | estimated: 5 to 8 hours |
| JevK5-4B | estimated: 1 to 2 | estimated: 4 to 7 days | estimated: 20 to 35 | estimated: 5 to 8 hours |
| Kev-9B or JevK5-9B | estimated: 0.4 to 0.9 (4-bit) | estimated: 8 to 18 days | estimated: 10 to 15 | estimated: 11 to 17 hours |
| Kev-0.8B | **11.9, measured** | **14 hours, from the measured speed** | estimated: 100 to 200 | estimated: 1 to 2 hours |
| NanoJev-0.6B | estimated: 5 to 13 | estimated: 13 to 34 hours | estimated: 100 to 200 | estimated: 1 to 2 hours |
| Laya (421M encoder) | estimated: 7 to 19 | estimated: 9 to 24 hours | estimated: 150 to 300 | estimated: 0.5 to 1 hour |

Both Kev measurements fall inside or just above the estimates. So speed alone does not rule out a decision model: Kev-0.8B fits into one night on the M5, and a 4B model would on a 24 GB GPU (estimated). On the VM's CPU, the bar of the study, only models under 1B would likely be fast enough; this was not measured. #117 measured Qwen3-4B with the logits readout on the GPU VM's larger GPU, with batching: 139 documents per second, well above these estimates ([GPU models](#gpu-models-117)).

### Open decision models

Jev (TypeSafe) is a closed decision model: it reads the question once and returns a probability for every option, without generating text. That is why it is fast. Open models of the same kind exist, all of them new and mostly preprints or GitHub projects. We ran only Kev-0.8B and Kev-4B ([measured above](#speed-and-cost)); what follows about the others comes from their papers and model cards:

- **Kev** (0.8B, 4B, 9B, on Qwen3.5) and **JevK5** (Qwen3.5-4B or 9B, Apache-2.0): an open LLM with a small head or readout that scores each option.
- **NanoJev** (0.6B) and **Laya** (421M encoder): small models built only for scoring options.
- **Reading the option from the logits** of any open LLM, for example Qwen3-4B, without training. [Releasing the Inner Jev](https://arxiv.org/pdf/2610.17205) reports results close to Jev.

The Kev measurements fix the speed, not the [safety](#question-and-success-criteria). Kev-0.8B is never sure: its probability of unhelpful stays between 0.28 and 0.63, and it catches 6 of 20 unhelpful documents. Its model card warns that it is markedly less accurate outside the tasks it was trained on, and medical literature is outside them. Kev-4B separates better but dropped 2 documents labeled keep among its 12 drops. Fine-tuning on our labels might help; that was not tried. The classifier failed because useful and unhelpful documents look alike without a patient, and a decision model has to judge from the same title and summary. Its probabilities also need calibrating before they can set a drop cut-off: of the pairs Jev scored above 0.9 on TREC DL21, only 66% were relevant ([Beyond Ranking](https://arxiv.org/abs/2611.11480)). The 1,317 labels in [`prefilter/labels.json`](prefilter/labels.json) are a ready test set for both questions. Overviews: [awesome-jev-family](https://github.com/notsointresting/awesome-jev-family), [JevK5](https://github.com/allebee/jevk5), [Jev alternatives](https://systemonemodels.org/examples/alternatives/).

Redundant documents fit a decision model better, since "are these two documents the same work?" needs no patient. It cannot compare all pairs, so it would only judge the unclear pairs left after exact IDs (DOI, PMID, PMCID) and title or embedding similarity. Records from different sources are not grouped yet ([identity and duplicates](../Documentation/design/sources.md#identity-and-duplicates)).

## GPU models (#117)

#117 asked whether the GPU VM makes a safe pre-filter possible. It ran on 6 December 2026 on [the GPU VM](../Documentation/build-deploy/deployment.md#the-gpu-vm): an NVIDIA RTX PRO 6000 Blackwell with 96 GB, next to the production models, which use 10.7 GB and stayed on the GPU throughout. The `documents` table had grown to 770,346 documents. The bars are those of [#92](#question-and-success-criteria), except that speed is now judged on the GPU.

### Who labels and who learns

- **The labels** are the 1,317 of #92 (847 keep, 470 unhelpful), proposed by LLMs (Claude Opus 5.5 and Codex) under the guide. A person checked 2 of them.
- **BiomedBERT**, a 110M encoder pre-trained on PubMed, is **trained on these labels**: it learns to label like them. Its scores on the labels come from 5 folds, each scored by a model that did not see it.
- **The Qwen3 models are not trained.** Each reads the guide as a prompt and gives the probability of unhelpful from the probabilities of its two possible answers, KEEP and DROP, in one pass and without generating text. This is the readout that makes [decision models](#open-decision-models) such as Jev fast. We compare their scores with the labels.

So every number on the labels measures agreement with LLM labels, not with a person.

The open decision models themselves (Kev and others) were not run again: #92 had already found them not safe, and Kev's model card warns about medical text. Their results are [above](#open-decision-models); Kev was measured only on 40 documents, on a Mac.

### Models on the labels

| Model | Kind | AUC | Labeled drops before the 2nd labeled keep | Documents per second |
|---|---|---|---|---|
| Qwen3-4B | zero-shot | 0.82 | 42 | 139 |
| Qwen3-8B | zero-shot | 0.89 | 51 | 79 |
| Qwen3-30B-A3B-Instruct-2507, FP8 | zero-shot, mixture of experts | 0.92 | 27 | 198 |
| BiomedBERT | fine-tuned on the labels | 0.94 | 53 | 1,415 |
| BiomedBERT and Qwen3-30B-A3B, both must agree | combination | | 116 (1 keep, 0.9%) | 198 (the slower model) |

The zero-shot rows use a second version of the prompt. The first version left the guide's exception for lab work about a drug patients take to one example row, and the models dropped exactly those studies; stating it in the definition raised every model's AUC a little (Qwen3-30B-A3B: 0.905 to 0.918). No single model has a safe cut-off: each reaches its 2nd labeled keep within its 53 surest drops, so none gets to 100 drops at 1%. Only the combination passes the cut-off rule of #92 on the labels. That pass is optimistic: the prompt, the pair of models and the cut-off were all chosen on these same labels.

**How accurate they are.** AUC is the chance that a model scores a random unhelpful document above a random keep document: 0.5 is guessing, 1 is perfect. The table below counts what each model gets right when it drops every document it rates more likely unhelpful than not (probability 0.5 or more); the combination uses its own cut-off. Precision is the safety side: of the dropped documents, the share that are unhelpful. Recall is the usefulness side: of the 470 unhelpful documents, the share that are dropped. Always answering keep is right for 64% of the labels.

| Model | Accuracy | Precision | Recall | Labeled keep dropped |
|---|---|---|---|---|
| Qwen3-4B | 72% | 86% | 27% | 20 of 145 drops |
| Qwen3-8B | 67% | 97% | 8% | 1 of 39 drops |
| Qwen3-30B-A3B | 81% | 84% | 59% | 54 of 333 drops |
| BiomedBERT | 87% | 82% | 82% | 84 of 468 drops |
| Combination | 73% | 99% | 25% | 1 of 116 drops |

BiomedBERT is the most accurate, but on its own it drops 84 keep documents. The combination trades recall for precision: it catches only a quarter of the unhelpful documents but drops almost no keep on the labels. On the whole table its precision is lower: 90% (270 of 300 checked drops, [below](#check-of-300-drops)).

### Whole table

| | Qwen3-30B-A3B | BiomedBERT |
|---|---|---|
| Time for 770,346 documents | about 88 minutes (147 per second) | 11 minutes (1,197 per second) |
| GPU memory | about 58 GB (capped share; 68 GB on the GPU with the production models) | 4.7 GB |

Both together take about 1.5 hours, so a nightly pass, or one pass per crawl over new documents only, fits easily.

At the combination's cut-off, 18,712 documents are dropped (2.4% of the table): 12,415 from PubMed (1.9% of PubMed), 5,293 from arXiv (14.4%), 791 from Zenodo, 132 from YouTube and 81 podcast episodes. 2,942 of them have no summary. The share meets the usefulness bar.

### Check of 300 drops

300 random drops, excluding every labeled document, were labeled blind: without the models' scores, by Claude Opus 5.5 agents with the guide, as in #92. **No person has checked them.** They are in [`prefilter/labels.json`](prefilter/labels.json) as set `drops-gpu-combined`.

| | Checked | Labeled keep |
|---|---|---|
| All drops | 300 | **30 (10%; 95% upper bound 13%)** |
| PubMed | 203 | 27 |
| arXiv | 83 | 1 |
| Zenodo | 13 | 1 |
| YouTube | 1 | 1 |
| Without summary | 49 | 13 |

**The combination is not safe: 10% wrong drops against a bar of about 1%.** A stricter cut-off does not help; even the 25 drops both models are surest of hold 2 keep. The wrong drops are the cases #92 found hard: editorials with a usable topic, and lab or animal work about a disease or drug that patients have. The models see the topic, not whether a patient could use it.

arXiv is the exception: 1 keep in 83 drops. That is too few checked documents to show the 1% bar, which needs 300.

### Disease areas, for next sprint

The same Qwen3-30B-A3B can tag a document with a disease area. Asked for the ICD-10 chapter of 300 PubMed papers, its first answer was right for 74% and the right chapter was among its top three for 83%, at 146 documents per second. The reference is the chapter of each paper's major MeSH disease terms, through the matcher's ICD-10 to MeSH map, so it covers only papers with one of those terms. 134 of the 300 are about neoplasms.

### Recommendation

- **Do not drop documents automatically.** On the GPU, speed and cost no longer stand in the way, but no model or combination is safe.
- **If the team wants a filter anyway**, the [reviewed drop list](#proposal-not-adopted-a-reviewed-drop-list) is the way: the combination proposes, a person decides. The proposals hold about 90% unhelpful documents, so review would be quick, but about 18,700 documents is still a lot to review.
- **Worth a next look:** arXiv alone, with a person-checked sample of 300 arXiv drops, and the disease-area tags for the diagnosis-based repositories.

### Limitations of #117

- **The check of the drops is an LLM check.** The same kind of LLM made the training labels, so BiomedBERT may share its blind spots, and wrong drops that both miss stay unseen. A person check would hardly change the result: it would have to overturn 29 of the 30 keep labels to reach the bar (at most 1 in 300).
- **The table grew** from 612,527 to 770,346 documents since #92; the labels were drawn from the older table.
- **One document was too long** for the 3,072-token context of the Qwen run. The whole-table pass stopped there and was resumed with shortened summaries for such documents; the labeled runs had none.

## Limitations

- **The labels are LLM labels.** A person checked 2 of 1,317. The safety numbers are measured against Claude's judgment, not a person's. The finding is robust to this, since the gap to the bar is large (39% wrong versus 1%). No person has checked the drop samples.
- **The definition decides the result.** With "a missing summary is group 2", `no_summary` would pass easily. We chose the patient-friendly definition: "in doubt, keep" and "judge by the title".
- **The classifier sees only half the table.** It needs the stored embeddings, which existed for 309,853 of 609,968 documents when the study began. Even a safe classifier could not judge the rest.

## Proposal not adopted: a reviewed drop list

Since nothing is safe to drop automatically, we also tried a drop list that a person reviews. Rules only propose drops. A person drops or keeps each one, and only a dropped document leaves the indexes and the match results. The document itself stays stored, so a drop can be undone.

It was not adopted. The only safe rule drops 269 documents (0.04%). That does not justify a new table, a review screen and an extra step for every index. This is a research issue, so the study keeps no product code. If a safe rule with a larger share is found, this design is the starting point.

## Reproduce

The study's script, the trained classifier, a screen for reading and changing the labels, and the drop list are in commit [`897f092`](https://github.com/amosproj/amos2026ws03-patient-journey-matcher/tree/897f0928d7509b9c7646c6f4d5c35127a8022b04). The measurements only read the VM's database, through the SSH tunnel. The labels and the results are in [`prefilter/`](prefilter/).

The Kev benchmark script is not in the repository. It used the [Kev runtime](https://github.com/jaredpalmer/kev) at commit `556167b`, Kev-0.8B at revision `bf75a6a` (tag `v1.0`) and Kev-4B at revision `6cfce5c`, and took the 40 documents from PubMed's public API, not from the VM.

The #117 scripts are not in the repository either. They ran with vLLM 0.34.0 and PyTorch 2.14.0 (CUDA 13.0), on Qwen3-4B at revision `1cfa9a7`, Qwen3-8B at `b968826`, Qwen3-30B-A3B-Instruct-2507-FP8 at `5a5a776` and BiomedBERT (`microsoft/BiomedNLP-BiomedBERT-base-uncased-abstract-fulltext`) at `e1354b7`. BiomedBERT was fine-tuned for 4 epochs at learning rate 2e-5 on title, publication types and summary, up to 512 tokens. The table was exported once, read only. The results are in [`prefilter/gpu-results.json`](prefilter/gpu-results.json).
