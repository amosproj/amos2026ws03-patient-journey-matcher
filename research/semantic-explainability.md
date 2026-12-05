# Explainability for semantic matching

## Architecture

The [model catalog](../matcher/algorithms/ai-summary/models.json) pins Qwen3-Embedding-0.6B and BGE-M3. The [local encoder](../scripts/semantic.py) uses the matching Hugging Face tokenizer and Transformer weights. It keeps at most 512 tokens, pools the last non-padding token for Qwen or the first token for BGE, and L2-normalizes the 1,024-dimensional vector. Qwen's query template inserts the retrieval instruction. BGE takes the query text directly. The same worker and settings encode explanation variants. [Qwen model card](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B) · [BGE-M3 model card](https://huggingface.co/BAAI/bge-m3)

The [journey state](../matcher/mcp-server/src/journey.ts) uses the latest event on or before the selected date, taking the last listed event on a tie. The [query builder](../matcher/algorithms/ai-summary/src/encoder.ts) writes the focus under “Current situation” and the rest under “Medical history,” newest first. Each event supplies its date, type, label and sorted parameters. The API accepts a graph and derives a journey first. The semantic encoder gives the focus priority through position and truncation. It has no explicit per-event weights.

The [indexer](../matcher/algorithms/ai-summary/src/approach.ts) uses [one metadata string](../matcher/db/src/documents.ts) per resource. It joins the title, stored abstract or description, and subject labels in that order. The index embeds that string once. Full text and the generated summary shown in the UI are separate from this index. The encoder client also caps sent text at 20,000 UTF-16 code units.

The [shared search](../matcher/algorithms/ai-summary/src/search.ts) compares the query against current, eligible indexed vectors using pgvector cosine distance. It keeps positive cosine scores, sorts by increasing distance and document ID, and takes the top K. The displayed score is the resource's cosine divided by the best cosine in that search, clipped to [0, 1]. Rank ties use document ID. A focus change can change the best hit and every relative score. Neither cosine nor relative score is a probability or a clinical judgement.

### Implementation plan and boundaries

Keep the raw cosine in the existing debug trace, then compute the rest through a local request for a selected result. Share the encoder, query builder, metadata builder, eligibility filters and ranking code with normal matching. Use separate functions for controlled input perturbations, passage alignment, projection and evaluation. Use request-local embedding batches and discard them with the request. The normal MCP tool contract and semantic index are unchanged. The debug endpoint returns evidence and coordinates, with no vectors or patient data written to storage.

The selected-result analysis reruns the original query against the current index. The UI shows the original trace and calls out a changed rank, relative score or cosine. Edits and deletions in the interactive counterfactual use standard journey focus selection and a fresh top-K search. Controlled occlusion, by comparison, keeps the event slots and position in the query builder fixed. The model still re-tokenizes and later text can enter its window. For diagrammatic evidence, the passage heatmap uses separate embeddings, and PCA uses a small sample of query, event, top-K and near-miss vectors.

## Methods and compatibility

The text-embedding survey distinguishes explanations of an embedding from explanations of a text pair's score. The IR survey also distinguishes explaining one result from explaining a ranking or why other candidates were selected. We use both score-level and ranking-level tests. [Moeller et al., EMNLP 2025](https://aclanthology.org/2025.emnlp-main.1135/) · [Anand et al., Explainable Information Retrieval survey](https://arxiv.org/abs/2211.02405)

| Method | Use with this architecture | Limitation |
| --- | --- | --- |
| Event occlusion | Encode the original query and queries with one event omitted. Subtract the changed cosine against the same indexed resource. Also omit focus, history, and groups by recorded event type. The edit controls let a reviewer test an individual condition, symptom, medication or phrase in place. | Sensitivity to the selected deletion, including any token window shift. Event deltas overlap. Event types are existing labels and provide no new medical entity recognition. |
| Event × passage heatmap | Encode events with the same query layout and passages with the document encoder. Display pairwise cosine and the source text of each cell. | A separately encoded passage can look relevant even if it is outside the original token window. The matrix is supplementary alignment evidence. |
| Counterfactual reranking | Compare the original and modified top-K lists under the same encoder and filter. Show both scores, ranks and entrants or exits. | A changed query can shift focus or the best result. A resource outside top K has no top-K rank or normalized result score. |
| Document deletion | Split the original metadata into a title, up to five abstract sentences and subjects. Delete one passage from the original metadata string and compare re-encoded scores. Require tokenizer offsets to verify full inclusion, and first check that the re-encoded baseline agrees with the indexed vector. | Offsets reveal the input window, not semantic importance. Removing a passage can pull more text into the window. Only available indexed fields are investigated. |
| Cooperative-game Shapley | Experiment with the focus and up to three recent events. Evaluate every included/omitted subset in the standard query layout. The baseline omits the tested events and keeps the remaining history. The waterfall reconstructs the difference from baseline to full query. | Exact over the chosen game, which depends on the baseline and feature grouping. Cost grows as 2^n. Deletion masks can be off distribution. For more events, compare seeded permutation estimates and report error against the exact small game. |
| LIME | A local linear surrogate could regress cosine on event presence using the existing endpoint. The [reference implementation](https://github.com/marcotcr/lime) has a BSD-2-Clause license. [Ribeiro et al., KDD 2016](https://arxiv.org/abs/1602.04938) | For four features, exact Shapley is practical and avoids choosing a locality kernel or presenting a potentially poor linear fit. |
| Integrated Gradients and Integrated Jacobians | IG can hold the document fixed and attribute cosine through a differentiable query encoder. Integrated Jacobians extend this to feature pairs. [Sundararajan et al., ICML 2017](https://proceedings.mlr.press/v70/sundararajan17a.html) · [Moeller et al., EMNLP 2023](https://aclanthology.org/2023.emnlp-main.980/) · [XS-BERT code and notebooks](https://github.com/lucasmllr/xsbert) · [Off-the-shelf extension, EACL 2024](https://aclanthology.org/2024.eacl-long.125/) | The running worker exposes normalized vectors from inference mode. A separate gradient experiment would need token masks, references, pooling and normalization matched to the pinned encoders. Completeness is relative to reference scores and cannot be inferred from attention weights. |
| BiLRP | Relevance propagation through two branches provides token-pair evidence for Transformer similarities. [Vasileiou and Eberle, NAACL 2024](https://aclanthology.org/2024.naacl-long.435/) · [Eberle et al., original BiLRP](https://arxiv.org/abs/2003.05431) · [MIT-licensed BiLRP research code](https://github.com/alevas/xai_similarity_transformers) | Requires access to both computational graphs and verified layer-specific propagation through attention, pooling and normalization for each encoder. The reference implementation documents BERT, multilingual BERT, SBERT and GPT-Neo. The pinned Qwen and BGE builds would require separate validation. |
| XPLAINSIM | The paper and Python toolkit provide token attribution, embedding-space shaping and symbolic comparison. The attribution method is relevant to an isolated research prototype. [Opitz et al., EACL 2026](https://aclanthology.org/2026.eacl-demo.16/) · [Toolkit](https://github.com/flipz357/XPLAINSIM) · [Published package license](https://pypi.org/project/xplainsim/) | GPL-3.0-only package. The project is MIT, so we did not copy or bundle the toolkit. Attribution requires model internals, and space shaping changes the embeddings. Compatibility with the exact production pipeline was not validated. |
| Two-sided deletion interactions | The available graph uses event × indexed-passage double deletion. The interaction equals the passage's deletion delta in the full query minus its deletion delta with the event omitted. | Edges are signed perturbation interactions between events and passages. Interpret each edge individually. |
| PCA, UMAP, t-SNE | Use deterministic two-component PCA on the displayed sample. It uses no new dependency and reports the share of variance shown. UMAP and t-SNE are candidates for larger exploratory samples. [McInnes et al., UMAP](https://arxiv.org/abs/1802.03426) · [van der Maaten and Hinton, t-SNE](https://www.jmlr.org/papers/v9/vandermaaten08a.html) | The sampled points affect PCA. Nonlinear methods also depend on neighborhood or perplexity settings and seed. Projected distances are never used in ranking or attribution. |

[Lundberg and Lee, NeurIPS 2017](https://arxiv.org/abs/1705.07874) motivates the Shapley experiment. The [MIT-licensed SHAP library](https://github.com/shap/shap) is not required for enumerating 16 subsets. The implementation uses the repository's existing Node, PostgreSQL and encoder dependencies. The existing Qwen and BGE model cards list Apache-2.0 and MIT respectively. The dashboard uses the local inference worker and browser APIs.

## Reproducible evaluation

The [evaluation script](../scripts/benchmark-semantic-explanations.mjs) uses four focus points from [benchmark v1](benchmark-dataset.md) with an eight-resource synthetic corpus. The corpus deliberately mixes atrial fibrillation, renal impairment and diabetes with a competing anticoagulant indication. The asthma case explicitly excludes COPD, while its COPD distractor shares asthma treatment vocabulary. Two prostate focus dates distinguish active surveillance from postoperative follow-up. A hand-authored alternate focus label uses synonyms or equivalent medical phrasing. Reference events are chosen before the model runs.

Use a running local encoder and set `TEST_DATABASE_URL` to a PostgreSQL test server with pgvector. The script creates an isolated database and drops it when done.

```sh
node scripts/benchmark-semantic-explanations.mjs
```

The script reports agreement with the reference events, cosine changes under reference-event removal and retention, score and attribution drift under paraphrase, deletion AUC for most-first and least-first orders, and four seeded random-order controls. Deletion curves reselect focus after each removal. A fully empty journey is used only as a score baseline. Rank sensitivity uses a real search after the first deletion whenever a valid journey remains, including top-K overlap. The independent evidence labels and paraphrases supplement the deletion probes, which still use input perturbations. [DeYoung et al., ERASER](https://aclanthology.org/2020.acl-main.408/) · [Samek et al., perturbation-based evaluation](https://arxiv.org/abs/1509.06321)

The corpus gives a reproducible sanity check, not a statistically powered clinical evaluation. It has no clinician adjudication or independent patient population. A high overlap on a one-event case is trivial. Process RSS delta measures the benchmark Node process, excluding the separately running model worker, and can be affected by garbage collection. Use worker peak RSS and repeated runs on the target hardware before setting production latency or memory targets.

### Measured results

Local CPU run on Apple Silicon with Node 26.10.0, both pinned models, eight synthetic metadata resources, and top K = 3. Lower deletion AUC means earlier removal reduced cosine faster. Random AUC averages four seeded orders.

| Encoder | Focus / target | Original rank | Cosine | Reference removal Δ | Sufficiency gap | Occlusion AUC most / least | Shapley AUC most / least | Random AUC |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- | ---: |
| qwen | AF × CKD | 1 | 0.615 | 0.256 | -0.039 | 0.410 / 0.613 | 0.401 / 0.607 | 0.449 |
| qwen | Asthma × excluded COPD | 2 | 0.702 | 0.381 | 0.000 | 0.511 / 0.511 | 0.511 / 0.511 | 0.511 |
| qwen | Prostate surveillance upgrade | 1 | 0.595 | -0.017 | 0.000 | 0.586 / 0.644 | 0.586 / 0.644 | 0.632 |
| qwen | Postoperative prostate follow-up | 1 | 0.663 | 0.068 | -0.019 | 0.572 / 0.646 | 0.559 / 0.647 | 0.583 |
| bge | AF × CKD | 1 | 0.647 | 0.130 | 0.008 | 0.535 / 0.601 | 0.526 / 0.600 | 0.541 |
| bge | Asthma × excluded COPD | 2 | 0.718 | 0.331 | -0.000 | 0.552 / 0.552 | 0.552 / 0.552 | 0.552 |
| bge | Prostate surveillance upgrade | 1 | 0.670 | 0.092 | -0.001 | 0.612 / 0.662 | 0.607 / 0.661 | 0.662 |
| bge | Postoperative prostate follow-up | 1 | 0.652 | 0.041 | 0.017 | 0.601 / 0.645 | 0.601 / 0.645 | 0.612 |

Both encoders retrieved the COPD distractor in second place with cosine 0.702 and 0.718. Removing the only clinical event reduces its similarity, despite the event ruling COPD out. That is a useful failure to investigate with the heatmap and counterfactual editor. In the Qwen surveillance case, omitting the focus increased cosine by 0.069. The reference-event sufficiency gap was close to zero. Retaining those events preserved the score, while deleting the focus made the text closer to this synthetic resource.

On all six multi-event model-case pairs, the most-first deletion AUC was lower than the least-first AUC for both methods. Shapley lowered the most-first AUC relative to occlusion on five pairs and tied on one. On the first most-first deletion the intended resource stayed at rank one for both methods on these six pairs. The cosine moved earlier than rank in this small corpus. Mean absolute attribution drift under paraphrase ranged from 0.001 to 0.019 for occlusion and 0.001 to 0.015 for Shapley. Reference-event overlap was mixed across cases and encoders. These observations favor showing both methods when investigating a result and do not establish clinical reliability.

The one-event controls took 1.3–1.7 seconds each. Multi-event evaluations took 16.7–28.7 seconds each, including paraphrase and deletion searches. The Node process RSS changed by −8.2 to +2.5 MiB across cases, which includes garbage-collection variation. The full eight-run output is regenerated by the command above.

For a separate cost run on the AF / CKD focus, we timed four single-event edits against all sixteen Shapley subsets. The occlusion phase reused the original vector. Shapley used a fresh embedding cache for its subsets. The peak columns are the sampled increase in Node RSS during each phase.

| Encoder | Occlusion time | Shapley time | Occlusion Node peak increase | Shapley Node peak increase |
| --- | ---: | ---: | ---: | ---: |
| Qwen | 3.27 s | 9.76 s | 3.59 MiB | 0.14 MiB |
| BGE | 3.68 s | 6.46 s | 0.17 MiB | 1.86 MiB |

Reproduce the cost slice with `SEMANTIC_BENCHMARK_POINT=bench-afib-diabetes-kidney-e04 node scripts/benchmark-semantic-explanations.mjs`. For routine debugging, start with the event sensitivities and the ranking comparison. The Shapley panel is useful when the apparent effect of one event changes across different combinations of history.
