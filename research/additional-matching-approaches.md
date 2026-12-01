# Additional matching approaches 


## 1. Combination of existing matching approaches

### Variant 1: Graph and keyword search with local AI reranking

**Flow:** Keyword and graph search in parallel → merge their rankings → rerank the top 20 against the patient journey with a local open-weight model → return the top 10

- **What exists:**[`graph_keyword`](../matcher/approaches/src/registry.ts) already combines the two rankings
- **What do we need in addition:** A local model that reads the current event and relevant history alongside each candidate's title and abstract
- **Implementation and cost:** Keep the reranker loaded and score the shortlisted journey–source pairs in batches. This needs no additional document index. The earlier [Qwen3-4B timing](document-prefilter.md#speed-and-cost) was for document pre-filtering.
- **Example:** After a patient's PSA rises following surgery, both screening and recurrence papers may rank highly. Model should move recurrence papers up and reduce off-target hits



**Local open-weight rerankers**

| Model | Why test it? |
|---|---|
| [Qwen3-Reranker-0.6B](https://huggingface.co/Qwen/Qwen3-Reranker-0.6B) | Start here for comparison with our preliminary study. BM25 plus Qwen reranking of up to 50 candidates took 7.42 s at warm p95 on an Apple M1 with 8 GB. The proposed top-20 graph and keyword pipeline still needs a VM measurement. [Study results](ai-matching-results/performance-report.md) |
| [mMARCO multilingual MiniLM](https://huggingface.co/cross-encoder/mmarco-mMiniLMv2-L12-H384-v1) | Smaller CPU candidate (about 100M parameters). Check whether it preserves the order of relevant English sources for German journeys while reducing latency. |
| [BGE-reranker-v2-m3](https://huggingface.co/BAAI/bge-reranker-v2-m3) | Alternative multilingual pair scorer of roughly the same size as Qwen. It uses a separate checkpoint from the BGE-M3 embedding model in our study. |

### Variant 2: Rank fusion across all three matchers

**Flow:** Keyword, graph and semantic search in parallel → take up to 30 hits from each → merge all three lists by rank → return the top 10

- **How fusion works:** Each document appears once. Every list that found it contributes according to its rank in that list; a source found by one algorithm alone can enter the final ranking depending on the other hits
- **Implementation and cost:** Register a three-way fusion that includes `ai_summary` and expose it as a matcher option. The [existing fusion function](../matcher/core/src/fusion.ts) already accepts multiple lists.
- **Example why useful:** A German journey may describe a rising PSA after surgery, while an English paper calls it *biochemical recurrence*. If keyword misses the wording and the paper lacks the diagnosis annotation needed by graph search, semantic search may still retrieve it.

### Variant 3: Keyword shortlist followed by graph scoring

Keyword search first retrieves a broad set of sources using the diagnosis, synonyms and terms from the current event. Graph scoring then checks the candidates for matching concepts, treatment relationships and disease phase.

```mermaid
flowchart TD
    J[Patient journey] --> K[Keyword search]
    K -->|Candidate document IDs| G[Graph scoring]
    J -->|Patient concepts and relations| G
    G -->|Graph ranking| T[Return top 10]
    G -->|Optional| A[Local AI reranking]
    A --> T
```

- **Implementation and cost:** Adapt [graph retrieval](../matcher/algorithms/graph/src/retrieval.ts) to score a supplied list of document IDs. Both searches run in sequence. 
- **Why:** A shorter list may save graph scoring time. The optional AI step adds inference per candidate.
- **Open question:** Compared with parallel `graph_keyword`, how much time does the cascade save, and how many relevant papers does the initial keyword shortlist miss?

## 2. Other matching approaches 

### Term-proximity matching as a low-cost keyword extension

**Flow:** Run the keyword matcher → check how close selected terms from the current event occur in each shortlisted source → add a proximity bonus to the keyword score.

- **Example:** For a journey with rising PSA after surgery, a description saying “rising PSA after surgery” gets a larger bonus than one mentioning PSA screening at the start and surgery several paragraphs later.
- **Implementation and cost:** Low for a shortlist. Reuse the [keyword matcher's term mappings](../matcher/algorithms/keyword/src/terms.ts) and candidate ranking. Select meaningful pairs from the event, such as *PSA* and *surgery*, and scan each available title and description separately. Start with a small word window. This requires no model, GPU or new corpus index.
- **Advantages:** Cheap to compute and easy to explain by showing the matching phrase. It can reduce high rankings caused by scattered mentions.
- **Limitations:** Both terms must occur in the text being checked. Nearby words can still express a negation, such as “no PSA rise after surgery”.

The proposed approach is a simplified adaptation of the ordered and unordered term-window features in [Metzler and Croft, SIGIR 2005](https://doi.org/10.1145/1076034.1076115).

### Late interaction with token embeddings

The current AI matcher encodes the journey as one vector and each source as one vector. It ranks each source by the cosine similarity between those two vectors.

Late interaction keeps **multiple vectors for the journey and multiple vectors for each source**. Each vector represents one token (a word or part of a word) in its context.

**Flow**

1. At indexing time, store the token vectors for each source. At search time, compute the token vectors for the journey once.
2. For each candidate source, compare each journey token with all tokens in that source. Keep only the highest similarity for each journey token.
3. Add up those best similarities to get one score for the source. Rank the sources by that score.

- **Example:** Two videos describe prostate cancer. One also discusses radiation after surgery. For a journey at that treatment stage, the second description can score higher because it matches the treatment and its timing as well as the diagnosis.
- **Implementation and cost:** Moderate for reranking a fixed shortlist. Reuse the [journey text and BGE-M3 model choice](../matcher/algorithms/ai-summary/src/encoder.ts). The current encoder returns one pooled vector per text. Enable BGE-M3's multi-vector output, store the source token vectors and implement the token comparisons. Searching the full corpus this way would require substantially more storage and indexing work.
- **Advantages:** Individual treatment details can contribute even when two sources have a similar overall topic. Source vectors can be computed once and reused across journeys.
- **Limitations:** Longer texts require more storage and comparisons. The best matches for drug and diagnosis may come from passages about different patient groups. As a shortlist reranker, it can only improve the order of sources already retrieved.

See the original [ColBERT method](https://arxiv.org/abs/2004.12832) and the multilingual [BGE-M3 implementation of multi-vector retrieval](https://arxiv.org/abs/2402.03216).
