# Additional matching approaches 


## 1. Combination of existing matching approaches

### Variant 1: Graph and keyword search with local AI reranking

**Flow:** Keyword and graph search in parallel → merge their rankings → rerank the top 20 against the patient journey with a local open-weight model → return the top 10

- **What exists:**[`graph_keyword`](../matcher/approaches/src/registry.ts) already combines the two rankings
- **What do we need in addition:** A local model that reads the current event and relevant history alongside each candidate's title and abstract
- **Implementation and cost:** Connect a local reranker after fusion. It scores one patient-source pair per candidate and needs no additional document index.
- **Example:** After a patient's PSA rises following surgery, both screening and recurrence papers may rank highly. Model should move recurrence papers up and reduce off-target hits

TODO: investigation of possible open-weight models for reranking

### Variant 2: Rank fusion across all three matchers

**Flow:** Keyword, graph and semantic search in parallel → take up to 30 hits from each → merge all three lists by rank → return the top 10

- **How fusion works:** Each document appears once. Every list that found it contributes according to its rank in that list; a source found by one algorithm alone can enter the final ranking depending on the other hits
- **Implementation and cost:** Register a three-way fusion that includes `ai_summary` and expose it as a matcher option. The [existing fusion function](../matcher/core/src/fusion.ts) already accepts multiple lists.
- **Example why useful:** A German journey may describe a rising PSA after surgery, while an English paper calls it *biochemical recurrence*. If keyword misses the wording and the paper lacks the diagnosis annotation needed by graph search, semantic search may still retrieve it.

## 2. Other matching approaches 