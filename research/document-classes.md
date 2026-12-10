# Document classes (#133)

Can a decision model sort every stored document into the disease areas we crawl, so that a later step can search only the documents of a patient's diseases? We compared Jev with the open Kev models and two other models on 300 PubMed papers and 100 documents from the other sources (9 December 2026), on the GPU VM and through the APIs.

**Result: yes, with Kev-9B on our GPU and several classes per document.** Jev, Kev-9B, Kev-27B, Gemini Decision 1 and Qwen4-35B-A3B all name the right class first for 95 to 98% of the papers. The models differ in two things: how often they also find the second disease of a paper, and what a pass over the whole table costs. Jev, Gemini and Qwen4 put almost all probability on one class. Kev spreads it, so a threshold can keep the second disease. With the rule we chose, Kev-9B keeps 93% of the right classes with about 5 classes per paper. With a short list of class names, Kev-9B classifies 11.6 documents per second: about 18.5 hours for the 770,346 documents, then minutes per night. It costs nothing and no document leaves our VMs. Jev would cost about $92 for the whole table, Gemini about $116. No document is dropped: a class that says "no disease" is stored like the others.

## Question and success criteria

The classes are the topic files in `crawler/topics/`: 116 diseases and 18 fields such as "Cardiology in general". A document gets every class it is about; it is not removed. The classes are meant to narrow the matcher's search to the documents of a patient's diseases, in a follow-up issue.

We judged the models against these bars:

| Bar | Condition |
|---|---|
| Accuracy | The first class is right for at least 95% of the papers |
| Routing safety | The stored classes contain at least 90% of a paper's right classes, so that the narrowed search loses few papers |
| Filtering safety | A document is dropped only under the bar of [#117](document-prefilter.md#question-and-success-criteria): at most 1 wrong in 100 drops |
| Speed and cost | The whole table once on the GPU VM within a day or two, new documents every night in minutes; no paid API for the whole table |

## Method

1. **Samples.**
   - **PubMed:** the 300 papers of #117 ([`sample-ids.txt`](document-classes/sample-ids.txt)).
   - **Other sources:** 100 random documents from the other sources of the table, 25 each from arXiv, YouTube, podcasts and Zenodo (seed 133). They are 17% of the table: Zenodo 45,000, arXiv 37,000, YouTube 26,000, podcasts 22,000.
2. **Right classes.**
   - **PubMed:** from the paper's major MeSH topics. Every class gets the MeSH diseases whose name or synonym equals its label or one of its terms, with everything below them in the MeSH tree ([`map_topics.py`](document-classes/map_topics.py)). The 18 fields get a MeSH branch each, and five diseases a corrected root ([`topic-mesh-overrides.json`](document-classes/topic-mesh-overrides.json)). A paper's right classes are the diseases among its classes, or the fields if it has no disease ([`reference.py`](document-classes/reference.py)). 296 papers get a disease, 4 only a field. 87 papers have two or more right classes, 413 in all.
   - **Other sources:** labeled by hand ([`nonpubmed-labels.json`](document-classes/nonpubmed-labels.json)): 82 about a disease, with the classes that count as right; 9 that only touch one, such as a paper on public COVID-19 messages; 9 about no disease, such as a statistics paper or a study of deer. Four labels were changed after we saw the model answers, each only where the document names the model's class. Three of them made a model answer right: a tension-type headache is a primary headache, one podcast covers GERD, and a case of chylous ascites was caused by tuberculosis. One imaging paper whose patients have multiple sclerosis moved from "no disease" to "touches". No person other than the labeler has checked the labels.
3. **Question.** One choice question per document ([`classify.py`](document-classes/classify.py)): "Which disease topic is this document mainly about? Choose the most specific topic that fits. Use a topic ending in 'in general' only when no specific topic fits." The model reads the title, source, content type, publication types and the first 4,000 characters of the summary, and returns a probability for every class. Three forms were tested:
   - **full list:** every class with its first four terms; about 4,000 to 5,600 tokens per document, most of them the list.
   - **short list:** the class names only; about 1,500 to 2,800 tokens.
   - **two steps:** first one of the 18 fields, which list their diseases ([`topic-areas.json`](document-classes/topic-areas.json)); then the classes of the most likely fields, until they hold 90% of the probability, at most 3.
4. **Models.**
   - [Jev 1.14](https://docs.typesafe.ai/models.md) and Gemini Decision 1 through their APIs ($0.042 and $0.10 per million input tokens).
   - [Kev](https://github.com/jaredpalmer/kev) 0.8B, 4B, 9B and 27B (Apache-2.0) on the GPU VM's RTX PRO 6000 with Kev's own server, which answers like Jev.
   - [Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B-FP8) (Apache-2.0) on the same GPU with vLLM: every class gets a two-letter code, and one forward pass gives the probability of each code ([`qwen4_topics.py`](document-classes/qwen4_topics.py)).
   - All GPU runs were watched by the guard of #117, which stops a run when the production models leave the GPU or less than 8 GB of its memory is free. It never had to.
5. **Measures** ([`analyze.py`](document-classes/analyze.py), [`analyze_nonpubmed.py`](document-classes/analyze_nonpubmed.py)): the share of papers whose first class is right; for the 87 papers with two or more right classes, the share where at least two of them are among the first 2 or 3 classes; the share of all right classes that a threshold keeps, and how many classes it keeps; documents per second after 10 warm-up documents. Results: [`results-pubmed.json`](document-classes/results-pubmed.json), [`results-nonpubmed.json`](document-classes/results-nonpubmed.json).

## Results

**PubMed, full list.** One point is 3 of the 300 papers.

| Model | First class right | Two diseases among first 2 / 3 | Documents per second | Whole table |
|---|---|---|---|---|
| Jev 1.14 | 97.0% | 41% / 49% | 35.9 | about 6 hours, about $182 |
| Gemini Decision 1 | 96.3% | 57% / 74% | 22.3 | about 10 hours, about $289 |
| Qwen4-35B-A3B | 95.3% | 21% / 30% | 24.1 | about 9 hours |
| Kev-27B | 96.7% | 53% / 62% | 0.9 | about 10 days |
| Kev-9B | 96.7% | 45% / 67% | 2.6 | about 3.4 days |
| Kev-4B | 93.3% | 22% / 53% | 3.3 | about 2.7 days |
| Kev-0.8B | 83.0% | 21% / 32% | 7.7 | about 1.2 days |

Most wrong first classes are cases where MeSH and the class list disagree, such as a paper on GLP-1 drugs in obesity that MeSH files under diabetes, or a choice between a disease and its field. API speeds depend on how many requests run at once (8 here); their costs are the firmer number.

**Kev's own kernels.** Kev ran on PyTorch's reference code at first. With the kernels Kev pins (flash-linear-attention 0.5.2, causal-conv1d 1.7.0, Triton 3.7.1) Kev-9B gives the same answers at 4.8 documents per second. 16 and 48 requests at once gave the same speed with the GPU at 100%.

**Shorter questions.** The short list halves the tokens without losing accuracy:

| Model, short list | First class right | Two diseases among first 2 / 3 | Documents per second | Whole table |
|---|---|---|---|---|
| Jev 1.14 | 97.3% | 43% / 48% | 42.1 | about 5 hours, about $92 |
| Gemini Decision 1 | 96.3% | 60% / 72% | 26.3 | about 8 hours, about $116 |
| Qwen4-35B-A3B | 94.3% | 11% / 17% | 55.7 | about 4 hours |
| Kev-9B | 97.7% | 45% / 61% | 11.6 | about 18.5 hours |

Two steps never paid off. They need two requests, more tokens than the short list, and are not more accurate. They also lose classes when the first step picks a field that cuts across others: a paper on brain tumors in children went to Pediatrics, whose list has no brain tumor.

**Other sources.** On the 82 disease documents, the first class is right for 100% with Jev, Gemini, Kev-9B on the short list and Qwen4 on the full list, 97.6% with Qwen4 on the short list. Before the four label changes these were 95 to 99%. arXiv, YouTube, podcasts and Zenodo are no harder than PubMed.

**Documents about no disease** still get a class, often a confident one: Jev's median probability for them is 0.6 to 0.9, Qwen4's 0.99. A threshold cannot separate them. An extra option, "No disease topic: the document is not about any disease or health condition", catches them in part. Only 9 such documents were in the sample, so this is a first look:

| Model, short list | No-disease documents caught | Disease documents sent there | PubMed papers sent there |
|---|---|---|---|
| Qwen4-35B-A3B | 9 of 9 | 1 of 82, and 3 of 9 that touch a disease | 0 of 300 |
| Jev 1.14 | 6 of 9 | 0, but 1 of 9 that touch a disease | 0 |
| Gemini Decision 1 | 6 of 9 | 0 | 0 |
| Kev-9B | 3 of 9 | 1 of 82 | 0 |

The option does not change the PubMed results of any model by more than a point.

## Chosen model and thresholds

- **Model:** Kev-9B with its own kernels, the short list and the "No disease topic" option, on the GPU VM next to the production models (about 27 GB of the GPU's 96 GB). It is the most accurate on the first class, second only to Gemini on the second disease, needs no paid API, and keeps every document on our VMs.
- **Classes per document:** every class with at least 1% of the probability of the most likely class, at most 8. On the PubMed sample this keeps 93% of the right classes with 4.8 classes per paper on average, and the right class of every disease document from the other sources. A document the model is unsure about gets more classes: the threshold is relative, so uncertainty widens the set instead of losing a class. Stricter rules keep fewer classes and lose more: 1 in 50 of the top probability with at most 8 classes keeps 90% with 3.5 classes; the top class alone keeps 71%. The same rule on Jev or Gemini keeps 83 to 86%, below the bar, because they give the other classes almost no probability.
- **No disease:** stored as the class `none` with its probability, like any other class. Nothing is dropped. Kev-9B sent one disease document of 82 there, so dropping on it would miss the safety bar of #117 by far. Dropping needs a new random sample of 300 such documents, checked by a person.
- **Changing the model or the rule** means classifying the documents again; the stored rows name the classifier.

## Classification job and routing

- **Job:** [`crawler classify`](../crawler/src/crawler/classify.py) (`make classify`) asks the model about every document that has no classes from the current classifier, 16 at a time, and stores the classes it keeps in `document_classes` ([storage](../Documentation/design/storage.md#document-classes)). On the VM a timer runs it every morning at 06:20 UTC after the crawls; Kev-9B runs on the GPU VM as the service `matcher-classifier` ([deployment](../Documentation/build-deploy/deployment.md#the-gpu-vm)). The first run classifies the whole table, about 19 to 20 hours.
- **Routing:** a document belongs to the scope of every class it keeps, so a paper on diabetes and kidney disease is in both. `SELECT document_id FROM document_classes WHERE class = 'lung_cancer'` gives the documents of a class. The classes of a patient's diagnoses and the narrowing of the matcher's search to their documents are a follow-up; the matcher does not read the classes yet.
- **No disease:** `none` is kept like any other class. It often comes as a low class next to diseases: on 77 of the 300 PubMed papers, none of them with `none` first. A document is about no disease only when `none` is its most likely class.
- **Same question as the study:** the job builds the same request as [`classify.py`](document-classes/classify.py) for all 400 documents of both samples, byte for byte. Run end to end on them, with the 400 documents in a database and Kev installed as `deploy/gpu-setup.sh` installs it, it gives the numbers above again: 97.7% first class right, 93.2% of the right classes kept with 4.84 classes per paper, and a right class for every disease document from the other sources, at 10.9 documents per second.

## Limitations

- The right classes of the PubMed sample come from MeSH, not from a person. Where MeSH files a paper under another disease, a right answer counts as wrong, and a minor MeSH topic can count as a second disease that the paper hardly touches.
- The 1% threshold rule was chosen by trying rules on the same 300 PubMed papers, so 93% (385 of 413 right classes; about 90% to 95% by chance alone) is optimistic, and 29 of the 134 classes never appear as a right class in either sample. After the first full run, `reference.py` can score every stored PubMed paper from its MeSH terms to measure the true share.
- The labels of the other sources are from one person, and four were changed after seeing the answers. 100 documents, and only 9 about no disease, are too few for a safety claim.
- The classes are the crawl topics. A disease without a topic, such as measles, can only get its field.
- Documents are classified once. If a source changes a title or summary later, the class is not updated. A new topic file reaches the documents stored before it only when `QUESTION` in the job is changed, which classifies every document again.
- Times for the whole table assume the sample's document length.

## Files

In [`document-classes/`](document-classes/): the scripts named above, the MeSH mapping (`topic-mesh.json`), the right classes of the PubMed sample (`reference.json`) and the results (`results-pubmed.json` and `results-nonpubmed.json` are copies of `runs/summary.json` and `runs/summary-nonpubmed.json` written by `analyze.py` and `analyze_nonpubmed.py`). The documents themselves are not stored here, and the per-document answers go to `runs/`, which is not committed. Export `sample.jsonl` (IDs from `sample-ids.txt`) and `nonpubmed.jsonl` (keys of `nonpubmed-labels.json`) from the `documents` table as one JSON object per line with the columns `id, source, content_type, publication_types, title, summary, subjects`, for example:

```sql
SELECT row_to_json(t) FROM (
  SELECT id, source, content_type, publication_types, title, summary, subjects
  FROM documents
  WHERE id = ANY(ARRAY[...])
) t;
```
