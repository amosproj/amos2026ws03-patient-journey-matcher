# Multi-condition matching

Why should a search about a change in medication dose find papers about diabetes? In the synthetic journey [Bench-AFib-Diabetes-Kidney](../../patientdata/Bench-AFib-Diabetes-Kidney/timeline.json), the first event records type 2 diabetes and chronic kidney disease. Months later, the focus event mentions a dose change without repeating those diagnoses.

## From the journey to the search

1. **Collect and index papers.** The crawler stores titles, abstracts, subject labels and links in PostgreSQL. The [keyword indexer](keyword-matching.md#how-it-works) builds separate indexes for metadata and keywords from available English full texts. Both searches below use the same indexes.
2. **Choose the focus.** Set the date to 7 May 2027. Event `e10` records lower doses of rivaroxaban and metformin after kidney function declined. Earlier events form the context. Later events play no part.
3. **Build the query.** The matcher repeats medical terms from the focus twelve times. The difference between the two searches is how it selects and weights terms from the context.

### Which terms reach the query?

The original search picked up to ten terms by the number of earlier events that mentioned them. More recent mentions broke ties. Blood pressure readings often included `mmHg` (millimeters of mercury). The unit made the list, while diabetes and chronic kidney disease fell outside it.

Two settings control how the matcher uses earlier diagnoses and medicines.

- **`conditionTerms` sets the maximum number of extra diseases and medicines to select.** The default is 5. Setting it to 0 restores the original search.
- **`conditionWeight` sets how many times each selected term appears in the query.** The default is 3. Setting it to 1 keeps the selection without adding repetitions.

For example, if only diabetes and bisoprolol qualify, the default settings select two terms and include each three times. That gives six medical term occurrences alongside up to ten general history terms. Medical terms from the focus still appear twelve times each.

For the patient at `e10`, the matcher fills all five places. It gives coded diagnoses priority and groups synonyms under one MeSH heading. The ICD-10 code `E11` adds `diabetes mellitus type 2` to the search.

The numbers below count **copies in the search query**. A zero means the search omitted the term even though it appeared in the journey.

| Term in this journey | Original search | Default search |
|---|---:|---:|
| Rivaroxaban and metformin | 12 each | 12 each |
| Type 2 diabetes, chronic kidney disease and bisoprolol | 0 each | 3 each |
| Albuminuria and atrial fibrillation | 1 each | 3 each |
| `mmhg` and `min` | 1 each | 1 each |

For example, the matcher now includes `diabetes mellitus type 2` three times. Albuminuria and atrial fibrillation move out of the ten general places into the five medical places. The matcher fills the two vacancies with the next two terms from the history.

### How the ranking changes

BM25 scores the papers in each index against the query. Repetition gives a term more influence without guaranteeing a threefold score increase. The matcher uses [reciprocal rank fusion](../../matcher/core/src/fusion.ts) to combine positions because the two indexes score texts of different lengths. With the default weights, a paper ranked second in metadata and fifth in full text contributes `1/(60 + 2) + 1/(60 + 5)` to its combined score.

The [database test](../../matcher/algorithms/keyword/src/keyword.test.ts) uses two sample titles. Both match rivaroxaban. Only the second also matches the words `diabetes mellitus` in the new query.

| Sample title | Original rank | Default rank |
|---|---:|---:|
| Rivaroxaban dosing in venous thrombosis | 1 | 2 |
| Rivaroxaban dosing in diabetes mellitus | 2 | 1 |

## Implementation

For a fresh keyword search, [`match.ts`](../../matcher/mcp-server/src/match.ts) coordinates the request and [`journey.ts`](../../matcher/mcp-server/src/journey.ts) determines the focus. The two steps marked `[#132]` change the query before either index runs.

```text
match.ts       Select the keyword matcher and call journeyState()
    ↓
journey.ts     Split the journey into focus and earlier events
    ↓
matcher.ts     Order earlier terms by frequency and recency
    ↓
matcher.ts     Select distinct diseases and medicines via terms.ts  [#132]
    ↓
evidence.ts    Repeat the selected terms in the query               [#132]
    ↓
PostgreSQL     Search metadata and full-text keywords with BM25
    ↓
matcher.ts     Combine the two rankings with reciprocal rank fusion
    ↓
match.ts       Attach document details and return the results
```

### Select terms before applying the limits

In [`matcher.ts`](../../matcher/algorithms/keyword/src/matcher.ts), `createKeywordMatcher` builds both lists from the full history available at the focus date. Applying the ten-term limit first would lose the diabetes code before the matcher could recognize it.

1. `weightiestTerms` counts each term once per event. It skips generic terms and exact matches with medical focus terms. It visits newer events first, so a stable sort by frequency preserves recency for ties.
2. `conditionTerms` moves coded diagnoses ahead of free-text names, preserving the order within each group. It skips headings already in the focus and keeps the first term for each remaining heading.
3. The matcher takes the first `conditionTerms` entries (default 5). It removes all names for those headings from the original list, then takes up to `contextTerms` other entries (default 10). Setting `conditionTerms` to zero restores the original selection.

### Choose the words to search

In [`terms.ts`](../../matcher/algorithms/keyword/src/terms.ts), `conditionTerm` first tries `codedDisease`, which maps an ICD-10 code to a MeSH disease. Otherwise it looks up the term in a map of normalized MeSH disease and chemical names and aliases. If a name has several headings, the first wins. Diseases come before chemicals.

The heading identifies duplicates. For a code, the matcher searches the disease name. For free text, it keeps the selected wording so BM25 can match it directly. For example, `prostate cancer` and `prostatic neoplasms` share a heading. If `prostate cancer` comes first, the query keeps that phrase.

### Apply the weight and explain the match

The `terms` trace records the selected medical terms in `conditions` and includes them once at the start of `context`. In [`evidence.ts`](../../matcher/algorithms/keyword/src/evidence.ts), `keywordQueryTerms` adds `conditionWeight - 1` more copies. With the default weight of 3, two extra copies bring the total to three.

For example, the [weighting test](../../matcher/algorithms/keyword/src/keyword.test.ts) sets the focus weight to 1 and allows one medical term and two general terms. Its trace contains these fields.

```json
{
  "context": ["docetaxel", "psa", "bisoprolol"],
  "conditions": ["docetaxel"],
  "conditionWeight": 3,
  "query": "olaparib docetaxel psa bisoprolol docetaxel docetaxel"
}
```

Both BM25 indexes receive the same query. The [match explanation](../../matcher/mcp-server/src/keyword-explain.ts) uses the same query builder. For each distinct term, `keywordTermEvidence` removes all copies and scores the selected source again. The change in each index's score shows how much that term contributed.

## Try the comparison

1. Open **Matcher** in the [debug UI](../../debug/README.md). Choose **Keyword** and **Bench-AFib-Diabetes-Kidney**. Leave **Example client** and **Through the MCP server** off.
2. Click **Match**, set **As of** to **2027-05-07** and check that the focus is `e10`.
3. Under **Ranking constants**, set `conditionTerms` to `0` and click **Match**. Check **Search terms → Context** and the first few results.
4. Set `conditionTerms` to `5` and `conditionWeight` to `3`. Click **Match** again. Find the five medical terms at the start of the context. Open a result to see **Why this source matched**. The papers depend on your local index.
5. To isolate the effect of repetition, keep all five places and change only `conditionWeight` to `1`. Run the match again, then choose **Reset to defaults**.

## What the example shows

The example shows how an earlier diagnosis can change the order of two papers. It cannot establish whether every earlier condition or treatment is still active. Ruled-out diagnoses, lab findings and ambiguous names can also receive extra weight.

The [benchmark comparison](../../research/approach-comparison.md#older-health-problems-and-medicines-132) measures ranking quality in the first ten results and the share of relevant papers in the first five. The six multi-condition development cases improved on average. The two held-out cases from one other journey stayed unchanged. See [benchmarking metrics](../../research/benchmarking-metrics.md) for how the scores are calculated.
