# Document pre-filter (#92, #117)

Can cheap rules or a small classifier drop documents that help no patient, before they are indexed? We tested both on the VM's `documents` table (612,527 documents, 28 November 2026). #117 then tested larger local models on the GPU VM ([GPU models](#gpu-models-117)).

**Result: no.** No approach meets both bars at once. The only safe rule drops 0.04% of the table. Every rule that drops 2% or more also drops many documents that could help a patient. The classifier finds no safe cut-off at all, and a small local LLM, as we ran it, is far too slow for the whole table. Open decision models such as Kev are fast enough, but on a first sample they are not safe either. On the GPU (#117), speed is no longer the problem: the whole table takes about 1.5 hours. But in the best setup, 10% of the dropped documents should have been kept, ten times the bar. Three newer models, Qwen4-35B-A3B, Gemini Decision 1 and Jev 1.14, bring that to about 5% as further votes, still five times the bar. A second LLM check confirms only 13 of the 30 wrong drops, so a person has to settle the labels before any number here is final. A stricter rule, which asks two decision models three narrower questions, comes close to the safety bar: in a new sample of 300 of its drops, one LLM check finds no wrong drop and the other finds 2 in 205, both videos. But it drops only 0.6% of the table, far below the usefulness bar, and no person has checked it. So we recommend dropping nothing automatically. The `erratum` rule and the stricter rule are the only candidates.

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

#117 repeated the question on [the GPU VM](../Documentation/build-deploy/deployment.md#the-gpu-vm) (NVIDIA RTX PRO 6000 Blackwell, 96 GB) on 6 December 2026, next to the production models (10.7 GB), which stayed on the GPU throughout. The table had grown to 770,346 documents. The bars are those of [#92](#question-and-success-criteria); speed is judged on the GPU.

**Labels and models.** The 1,317 labels of #92 (847 keep, 470 unhelpful) were proposed by LLMs (Claude Opus 5.5 and Codex); a person checked 2. BiomedBERT, a 110M encoder pre-trained on PubMed, is fine-tuned on them, so it learns to label like them; its scores come from 5 folds, each scored by a model that did not see it. The Qwen3 models are not trained: they read the guide as a prompt and give the probability of DROP against KEEP in one pass, without generating text. That readout is what makes [decision models](#open-decision-models) such as Jev fast. So every number on the labels measures agreement with LLM labels, not with a person. Kev and the other open decision models were not run again: #92 found them not safe, and Kev's model card warns about medical text.

### Models on the labels

A model drops a document when it rates it unhelpful with probability 0.5 or more; the combination drops only when both models pass their own cut-off. AUC is the chance that a random unhelpful document scores above a random keep one (0.5 is guessing, 1 is perfect). Precision, the safety side, is the share of drops that are unhelpful. Recall, the usefulness side, is the share of the 470 unhelpful documents that are dropped. Always answering keep is 64% accurate.

| Model | Kind | AUC | Accuracy | Precision | Recall | Keep dropped | Documents per second |
|---|---|---|---|---|---|---|---|
| Qwen3-4B | zero-shot | 0.82 | 72% | 86% | 27% | 20 of 145 | 139 |
| Qwen3-8B | zero-shot | 0.89 | 67% | 97% | 8% | 1 of 39 | 79 |
| Qwen3-30B-A3B-Instruct-2507, FP8 | zero-shot, mixture of experts | 0.92 | 81% | 84% | 59% | 54 of 333 | 198 |
| BiomedBERT | fine-tuned on the labels | 0.94 | 87% | 82% | 82% | 84 of 468 | 1,415 |
| BiomedBERT and Qwen3-30B-A3B | both must agree | | 73% | 99% | 25% | 1 of 116 | 198 |

- The Qwen3 rows use a second prompt, which states the guide's exception in the definition: lab work about a drug patients take is keep. With the first prompt the models dropped exactly those studies (Qwen3-30B-A3B: AUC 0.905 instead of 0.918).
- No single model passes the cut-off rule of #92 (at least 100 drops, at most 1% keep): each reaches its 2nd labeled keep within its 53 surest drops. Only the combination passes, and optimistically, since the prompt, the model pair and the cut-off were all chosen on these labels.

### Whole table

| | Qwen3-30B-A3B | BiomedBERT |
|---|---|---|
| Time for 770,346 documents | 88 minutes (147 per second) | 11 minutes (1,197 per second) |
| GPU memory | about 58 GB | 4.7 GB |

Together about 1.5 hours, so a nightly pass, or one per crawl over new documents, fits easily. The combination drops 18,712 documents (2.4%), which meets the usefulness bar: 12,415 from PubMed (1.9% of PubMed), 5,293 from arXiv (14.4%), 791 from Zenodo, 132 from YouTube and 81 podcast episodes; 2,942 have no summary.

### Check of 300 drops

300 random drops, excluding every labeled document, were labeled blind (without the scores) by Claude Opus 5.5 agents with the guide, as in #92. **No person checked them.** They are in [`prefilter/labels.json`](prefilter/labels.json) as set `drops-gpu-combined`.

| | Checked | Labeled keep |
|---|---|---|
| All drops | 300 | **30 (10%; 95% upper bound 13%)** |
| PubMed | 203 | 27 |
| arXiv | 83 | 1 |
| Zenodo and YouTube | 14 | 2 |
| Without summary | 49 | 13 |

**Not safe: 10% wrong drops against a bar of about 1%.** Precision on the table is 90%, not the 99% measured on the labels. A stricter cut-off does not help: even the 25 surest drops hold 2 keep. The wrong drops are the cases #92 found hard: editorials with a usable topic, and lab or animal work about a disease or drug patients have. arXiv looks better (1 keep in 83), but 83 checked documents cannot show the bar.

### Three newer models

Three models that came out after the Qwen3 family ran on the same test sets, on 6 December 2026:

- **[Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B-FP8)** (Apache-2.0, released 3 December 2026) follows Qwen3-30B-A3B. It ran on the GPU VM like the Qwen3 models: the second prompt, and the probability of DROP against KEEP in one pass.
- **[Gemini Decision 1](https://ai.google.dev/api/decisions)** (released 11 November 2026) is Google's decision model. It returns a probability for each answer and generates no text. It is closed: every document goes to an API. It got the definition, the exception and the examples of the second prompt as instructions for one yes-or-no question, and the same document fields as input.
- **[Jev 1.14](https://docs.typesafe.ai/models.md)** (TypeSafe, released 14 October 2026) is the decision model the partner asked about. It is closed too. It got the same question as Gemini Decision 1, word for word.

**On the labels.** The columns are those of [the table above](#models-on-the-labels).

| Model | Kind | AUC | Accuracy | Precision | Recall | Keep dropped | Documents per second |
|---|---|---|---|---|---|---|---|
| Qwen4-35B-A3B, FP8 | zero-shot, mixture of experts | 0.94 | 84% | 88% | 64% | 40 of 341 | 48 |
| Gemini Decision 1 | decision model, API | 0.92 | 73% | 57% | 96% | 336 of 787 | 35, with 8 requests at once |
| Jev 1.14 | decision model, API | 0.92 | 87% | 84% | 77% | 71 of 434 | 43, with 8 requests at once |

- Qwen4-35B-A3B beats Qwen3-30B-A3B in every column but speed.
- Gemini Decision 1 ranks the documents as well as Qwen3-30B-A3B, but its probability is not set to our bar: at 0.5 it drops 787 of the 1,317 documents, 336 of them labeled keep. It needs a much higher cut-off.
- Jev 1.14 ranks them as well as Gemini Decision 1, and its probability fits our labels: at 0.5 it is as accurate as the fine-tuned BiomedBERT (87%) without any training on them.
- All three pass the cut-off rule of #92 on their own, which no model did before: the 106 surest drops of Qwen4-35B-A3B, the 110 surest of Gemini Decision 1 and the 105 surest of Jev 1.14 each hold 1 labeled keep. This is on the labels, so it is as optimistic as the combination was.
- With Qwen4-35B-A3B in place of Qwen3-30B-A3B, the combination with BiomedBERT drops 133 labeled documents instead of 116, again with 1 labeled keep.

**As further votes on the 300 checked drops.** The 300 are a random sample of the 18,712 drops. So the ones a further model also rates unhelpful are a random sample of what a stricter combination would drop, and their labels can be reused. Qwen4-35B-A3B scored all 18,712 drops; the two decision models scored only the 300, so their drops in the table are estimated from the sample. Jev 1.14 gives lower probabilities than the other two (only 36 of the 300 reach 0.95), so the same cut-off is stricter for it.

| A further model must also say unhelpful | Still dropped | Labeled keep | Share (95% upper bound) | Drops in the table |
|---|---|---|---|---|
| none (the combination) | 300 | 30 | 10% (13%) | 18,712 (2.4%) |
| Qwen4-35B-A3B, 0.5 or more | 280 | 22 | 7.9% (11%) | 17,413 (2.3%) |
| Qwen4-35B-A3B, 0.95 or more | 250 | 13 | 5.2% (8.1%) | 15,833 (2.1%) |
| Gemini Decision 1, 0.5 or more | 299 | 30 | 10% (13%) | about 18,650 (2.4%) |
| Gemini Decision 1, 0.95 or more | 254 | 13 | 5.1% (8.0%) | about 15,800 (2.1%) |
| both, 0.95 or more | 230 | 11 | **4.8% (7.8%)** | about 14,300 (1.9%) |
| Jev 1.14, 0.5 or more | 287 | 20 | 7.0% (10%) | about 17,900 (2.3%) |
| Jev 1.14, 0.9 or more | 122 | 5 | 4.1% (8.4%) | about 7,600 (1.0%) |
| Jev 1.14, 0.95 or more | 36 | 0 | 0% (8.0%) | about 2,200 (0.3%) |
| all three: 0.95, 0.95 and Jev 0.9 or more | 115 | 5 | 4.3% (8.9%) | about 7,200 (0.9%) |

**Still not safe.** More votes halve the wrong drops, from 10% to 4 to 5%, and stricter cut-offs do not get lower: at 0.99, Qwen4-35B-A3B still leaves 12 keep in 232. Only Jev 1.14 at 0.95 or more leaves none, but in 36 documents: that cannot show the bar (upper bound 8%), and it would drop only about 0.3% of the table, far below the usefulness bar. The cut-offs were picked after seeing these numbers, so the shares are optimistic too. No model separates the 30 wrong drops from the 270 right ones well (AUC 0.76 for Qwen4-35B-A3B and Gemini Decision 1, 0.79 for Jev 1.14).

**Speed and cost.** Qwen4-35B-A3B scored 46 to 48 documents per second, so the whole table takes about 4.7 hours, three times as long as Qwen3-30B-A3B. It used the same share of GPU memory (about 58 GB, 69 GB with the production models). The run was not tuned for speed. Gemini Decision 1 answered 1,915 requests in 54 seconds. It costs 0.10 dollars per million input tokens, and a document takes about 790 tokens with the question, so this test cost about 0.15 dollars and the whole table would cost about 60 dollars. Jev 1.14 answered the same requests in 45 seconds. It costs 0.042 dollars per million input tokens and counts about 1,000 tokens per document, so this test cost about 0.08 dollars and the whole table would cost about 32 dollars.

### Second check of 60 drops

The 30 drops labeled keep decide the result, and no person has seen them. As a second opinion, Gemini 4 Neon (highest reasoning effort) labeled 60 of the 300 again, blind and with the same guide: the 30 labeled keep and 30 random ones of the 270 labeled unhelpful. This is still no person.

| First check | Second check: keep | Second check: unhelpful |
|---|---|---|
| 30 labeled keep | 13 | 17 |
| 30 of the 270 labeled unhelpful | 0 | 30 |

- **The two checks disagree on 17 of the 30 wrong drops.** 13 of the 17 are lab or animal studies of a disease: the first check kept them for their link to patients with that disease or to a treatment, the second dropped them as basic research (group 1). The others are 3 comments and 1 mathematical model.
- **Both checks agree on 13 wrong drops (4.3% of the 300).** 10 of the 13 have no summary: 9 editorials, letters or comments whose title names a clinical topic, and 1 conference video.
- **So the share of wrong drops lies between 4% and 10%**, depending on how strictly the exception for lab work is read. A person has to settle that, best together with the product owners. The 270 labeled unhelpful rest on the first check, apart from the 30 checked twice.

**What this means for a filter.** Most wrong drops that both checks agree on are documents without a summary. If only documents with a summary could be dropped:

| Rule on top of the combination | Still dropped | Keep, first check | Keep, both checks | Drops in the table |
|---|---|---|---|---|
| none | 300 | 30 (10%) | 13 (4.3%) | 18,712 (2.4%) |
| has a summary | 251 | 17 (6.8%) | 3 (1.2%) | about 15,700 (2.0%) |
| has a summary, and Qwen4-35B-A3B 0.95 or more | 226 | 12 (5.3%) | 2 (0.9%) | about 14,100 (1.8%) |
| Jev 1.14 0.9 or more | 122 | 5 (4.1%) | 0 | about 7,600 (1.0%) |

On the stricter reading this is close to the safety bar with about 2% of the table. It is not shown: these rules were found on the same 300 documents, 2 or 3 wrong in about 230 to 250 still allow up to 3%, and the labels are from models. It needs a new random sample of 300 such drops, checked by a person.

### A stricter rule with three narrower questions

The second check showed where the one broad question fails. For lab and animal work, two careful readers disagree on whether a document is unhelpful, so no model can agree with both. On 7 December 2026 we tried narrower questions instead: they ask for the reasons a reader gives when keeping such a document. The aim was a rule that is safe, even if it drops less.

**The rule.** A document is dropped only if all three hold:

1. The combination drops it: BiomedBERT and Qwen3-30B-A3B both pass their cut-off.
2. It has a summary. Without one only the title can be judged, and 10 of the 13 wrong drops that both checks agreed on had none.
3. Jev 1.14 and Gemini Decision 1 both answer no to three questions, each with a probability of yes of at most 0.5:
   - **Treatment studied:** does the document study, test or review a treatment that people take or may soon take? Its effect in animals or cells, its target, resistance to it and its side effects count.
   - **Treatment named:** does the title or the summary name a drug, vaccine, test, diet or other intervention for people?
   - **Cause or risk explained:** does it explain a cause, a risk, a complication or a consequence of a disease that a person with that disease could want to know?

The full wording of the questions is in [`prefilter/stricter-rule-results.json`](prefilter/stricter-rule-results.json).

**How it was found.** Eleven questions were tried on the 251 checked drops that have a summary; 17 of them are labeled keep. Questions about whether a disease is named did not help: nearly every document in the table names one. The three above separated best. The table gives the AUC of each model's keep signal on these 251 documents, for the one broad question of the sections above and for the three narrower ones:

| Model | One broad question | Three narrower questions |
|---|---|---|
| Jev 1.14 | 0.68 | 0.80 |
| Gemini Decision 1 | 0.63 | 0.85 |
| Qwen4-35B-A3B | 0.65 | 0.79 |

On the 300 checked drops the rule still drops 73, none of them labeled keep. The labeled keep closest to being dropped has 0.71 as its highest probability of yes, well above the cut-off of 0.5. This is optimistic, since the questions and the rule were chosen on these documents.

**Whole table.** Both decision models answered the questions for all 15,770 drops of the combination that have a summary. The rule drops 4,509 documents, 0.59% of the table: 3,136 from arXiv, 888 from PubMed, 397 from Zenodo, 62 YouTube videos and 26 podcast episodes. Most are methods and modelling papers, and basic research with no treatment in sight.

**Check of 300 new drops.** 300 random ones of the 4,509 were checked blind. None of them had been used to find the rule: the labeled documents and the 300 checked drops were excluded. Two LLM checkers got the guide of #92 and, per document, the title, source, content type, publication types and summary, without scores. **No person checked them.** The 17 earlier wrong drops with a summary were mixed in as a control.

| Check | Checked | Labeled keep | Share (95% upper bound) |
|---|---|---|---|
| First: Claude Opus 5.5 agents, 25 documents per batch, as in the [check of 300 drops](#check-of-300-drops) | 205 of 300 | 2 | 1.0% (3.0%) |
| Second: Gemini 4 Neon, highest reasoning effort | 300 of 300 | 0 | 0% (1.0%) |
| First check, papers only (PubMed, arXiv, Zenodo) | 200 of 294 | 0 | 0% (1.5%) |
| Second check, papers only | 294 of 294 | 0 | 0% (1.0%) |

- **The first check is incomplete.** 4 of its 13 batches, with 95 of the 300 documents, got no answer: the safety filter of the model's provider refused them, as it sometimes does for biology abstracts. The second check covers these 95; the first does not.
- **The two documents labeled keep are YouTube videos with a one-line description** ("Awareness Week 2024" and an advocacy day). The first check kept them in doubt; the second dropped them as saying nothing usable. No paper was labeled keep by either check. Leaving videos and podcasts out of the rule would cost 88 of the 4,509 drops, but this was seen on the test sample, so it is not shown.
- **The checkers do not repeat their own keep labels.** Of the 17 earlier wrong drops, the first check reached 12 and labeled 7 of them keep again; the second labeled 6 of 17 keep, 3 of them differently than the day before. Where both checks answered, they agree on 10 of the 12 controls and on 203 of the 205 new documents. So the rule is checked against labels that are stable for clear documents and unstable at the edge, where lab work touches a treatment.

**Against the bars.** Safety: the second check meets the bar of at most 1 wrong in 300 drops; the first check is at 1.0% on the 205 documents it reached and at 0% for papers. Usefulness: 0.59% of the table is far below the bar of 2 to 3%. So this is a safe candidate for a small share of the table, not a pre-filter that meets both bars.

**The first stage is needed.** The questions alone are not safe. On the 920 labels with a summary and without the first stage, they would drop 33 documents, 15 of them labeled keep: mostly patient videos and podcasts, which name no treatment. A looser first stage does not raise the share safely either: with both of its cut-offs lowered to 0.8, the rule drops 8 labeled documents and 1 of them is labeled keep.

**Without an API.** Qwen4-35B-A3B answered the same three questions on the GPU VM, as the probability of YES against NO in one pass per question. On the 300 checked drops it alone drops 81 of the 251 with a summary, none of them labeled keep (the closest keep is at 0.75), and 62 of the 81 are also dropped by the rule. On the table it drops 5,053 documents (0.66%), 3,767 of them also dropped by the rule. Only that overlap is covered by the check of 300 new drops: 254 of the 300 are in it, with the same 2 videos labeled keep in the first check and none in the second. The 1,286 documents that only Qwen4-35B-A3B drops are unchecked. It answered the four questions for 17 documents per second, so the 15,770 documents took 15 minutes, with 68 GB of GPU memory in use, the production models included. So the result comes from the questions more than from the two closed models, but a rule without an API still needs its own checked sample.

**Speed and cost.** Only the combination's drops are sent to the two APIs, about 2% of the table. The 15,770 requests took about 6 minutes per model with 8 requests at once. They cost about 0.80 dollars for Jev 1.14 (18.9 million input tokens) and about 1.70 dollars for Gemini Decision 1 (17.2 million). Gemini Decision 1 gives the same answer every time. Jev 1.14 does not: between two identical runs over 1,617 documents, 9 to 27 answers per question crossed 0.5 (largest change 0.11), and the rule then dropped 74 instead of 73 of the 300 checked drops.

### Disease areas, for next sprint

Each model was asked for the ICD-10 chapter of the same 300 PubMed papers.

| Model | Right chapter first | Right chapter in its top three | Documents per second |
|---|---|---|---|
| Qwen3-30B-A3B | 74% | 83% | 146 |
| Qwen4-35B-A3B | 89% | 93% | 61 |
| Gemini Decision 1 | 92% | 99% | 35, with 8 requests at once |
| Jev 1.14 | 88% | 99% | 43, with 8 requests at once |

The reference is the chapter of each paper's major MeSH disease terms, through the matcher's ICD-10 to MeSH map; 134 of the 300 are about neoplasms. The three newer models are far better at this than at dropping. On the first chapter they are within the noise of 300 papers (about 3 points each way); within the top three, the two decision models are clearly ahead. For the whole table, Qwen4-35B-A3B would take about 3.5 hours on the GPU VM, Gemini Decision 1 would cost about 50 dollars (about 630 tokens per document) and Jev 1.14 about 30 dollars (about 925 tokens per document).

### Recommendation

- **Drop nothing automatically.** Speed and cost no longer stand in the way, but nothing meets both bars. The combination is not safe, also not with the three newer models as further votes. The [stricter rule](#a-stricter-rule-with-three-narrower-questions) looks safe in two LLM checks but drops only 0.6% of the table.
- **If a small filter is wanted, the stricter rule is the candidate,** for papers only: about 4,400 documents (0.57%), mostly arXiv methods papers and basic research. A person should first check its sample of 300 drops, at least the 95 the first check did not reach; they are listed in the results file.
- **A filter, if wanted, needs a person:** the combination proposes and a person decides, as in the [reviewed drop list](#proposal-not-adopted-a-reviewed-drop-list). About 90% of its 18,712 proposals are unhelpful.
- **Tag disease areas instead.** That is what the diagnosis-based repositories need, and it works: Qwen4-35B-A3B names the right chapter for 89% of the papers at no cost, with nothing leaving the VM. Jev 1.14 (88%) and Gemini Decision 1 (92%) are not clearly better on the first chapter, cost 30 to 50 dollars for the table and send every document to an outside API. They are the better choice only if a paper should carry several chapters with a probability each.
- **Next:** a person checks the sample of the stricter rule, which covers most arXiv drops, and the disease-area tags for the diagnosis-based repositories. More volume needs a new idea, not looser cut-offs (see [the stricter rule](#a-stricter-rule-with-three-narrower-questions)).

### Limitations of #117

- **The 300 drops were checked by an LLM**, the same kind that made the training labels, so blind spots they share stay unseen. A person would have to overturn 29 of the 30 keep labels to reach the bar.
- **The labels come from the older table** of 612,527 documents.
- **The three newer models were judged on the same LLM labels**, and their further votes on the same 300 drops. No new documents were labeled for them.
- **The stricter rule was checked by LLMs only.** The first check reached 205 of the 300 new drops. Both checkers repeat only about half of the earlier keep labels, so a document near the edge can get either label. The questions and the cut-off were chosen on the 300 checked drops; only the new sample tests them.
- **Gemini Decision 1 and Jev 1.14 are closed models.** Their answers can change when the provider updates them (Gemini Decision 1 is in beta; Jev was pinned to `jev-1.14.0`). Their wording of the question differs from the Qwen prompt, since their APIs take instructions and criteria, not one prompt.
- **The chapter reference is not checked by a person.** It comes from MeSH terms, and a paper about two disease areas counts as right for either.
- **One document exceeded the 3,072-token context** of the Qwen run, which stopped the whole-table pass; it was resumed with shortened summaries for such documents. The labeled runs had none.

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

Qwen4-35B-A3B-FP8 ran at revision `4d35041` on a nightly build of vLLM (`0.35.0rc1.dev358+gb338d2085`), since vLLM 0.34.0 does not know the model. It used the tokenizer in the model's `tokenizer-compat` folder, thinking switched off, and at most 512 documents at once. Gemini Decision 1 was called as `gemini-decision-1` at `POST /v1beta/decisions`, one request per document, 8 at once: a `noul` question for unhelpful and a `choice` question over the 20 chapter names. Jev 1.14 was called as `jev-1.14.0` at `POST https://api.typesafe.ai/v1/systemone` with the same two questions. The second check ran Gemini 4 Neon with its highest reasoning effort in four batches of 15 documents; each batch got the guide and, per document, the title, source, content type, publication types and summary, without labels or scores. The results, with the 60 decisions and their reasons, are in [`prefilter/newer-models-results.json`](prefilter/newer-models-results.json).

The stricter rule sent four `noul` questions per document in one request to each decision model, the three of the rule and one about genetic causes that the rule does not use, with the same document fields as before. The new sample of 300 was drawn with a fixed seed from the rule's drops that are in neither the labels nor the 300 checked drops. The first check ran 13 batches of up to 25 documents, the second 7 batches of up to 46; both got the guide and no scores. Qwen4-35B-A3B got each question as a prompt that ends in "Answer with one word: YES or NO". The wording of the questions, the counts and both decisions for each of the 300 documents are in [`prefilter/stricter-rule-results.json`](prefilter/stricter-rule-results.json).
