# Benchmark dataset

Benchmark v1 (#90) is a fixed test set for comparing the matching approaches: new synthetic journeys, a frozen snapshot of the corpus and graded sources for each evaluation point. It follows the [matching evaluation](matching-evaluation.md): the same evaluation points, grades 0 to 3 and metrics. The approaches are compared on it in the [approach comparison](approach-comparison.md) (#70).

| Part | Where |
|---|---|
| Journeys | `patientdata/Bench-*/timeline.json` |
| Evaluation points and grades | [`matcher/evaluation/benchmark/v1/benchmark.json`](../matcher/evaluation/benchmark/v1/benchmark.json) |
| Corpus snapshot | [`corpus.tsv`](../matcher/evaluation/benchmark/v1/corpus.tsv): the documents, each with a hash of what the matchers read |
| What the judges were asked | [`judge-prompt.md`](../matcher/evaluation/benchmark/v1/judge-prompt.md) |
| Grades for later variants | `votes-<judge>.json`, one file per judge, and [`rulings.json`](../matcher/evaluation/benchmark/v1/rulings.json), next to `benchmark.json` |
| Scripts | [`scripts/benchmark-v1.mjs`](../scripts/benchmark-v1.mjs) (pool, snapshot), [`scripts/benchmark-jury.mjs`](../scripts/benchmark-jury.mjs) (grades) |

## Journeys

19 journeys, written for this benchmark. No matcher was tuned on them, unlike `Patient-1` to `Patient-20` and the cross-disease cases of #69 ([tuning leakage](matching-evaluation.md#evaluation-points)). Each disease area has at least two, so that a score per area means something, for example to see which diseases need their own profile in the graph approach.

| Area | Journeys |
|---|---|
| Prostate cancer | active surveillance with an upgrade to surgery; metastatic hormone-sensitive disease with triple therapy |
| Other cancers | colon cancer with adjuvant chemotherapy; lung cancer with severe COPD |
| Heart | atrial fibrillation with diabetes and kidney disease; cardiomyopathy years after anthracyclines |
| Diabetes and metabolism | type 1 diabetes with an insulin pump; obesity with fatty liver; Wilson disease |
| Neurology | stroke with carotid stenosis; multiple sclerosis first taken for a migraine |
| Mental health | generalised anxiety; recurrent depression |
| Lung | idiopathic pulmonary fibrosis; severe asthma with one event only |
| Autoimmune | lupus nephritis; ulcerative colitis |
| Infections | pneumonia with sepsis; new HIV infection |

Each journey is tagged with the edge cases it holds: a second disease, a revised diagnosis, a very short or very long journey, a treatment switched for side effects, a condition the journey rules out, a drug shared across diseases, a suspected diagnosis confirmed later, a rare disease. 10 journeys (20 points) are `dev`, 9 (17 points) `holdout`: tune on `dev` only.

**How they were written.** Three LLMs from different vendors wrote them: Claude Opus 5.5 eight, GPT-6.1 Sol six and Gemini 4 Neon five, from a short clinical brief and two existing timelines as examples of format and tone, without looking at the corpus. Another vendor's LLM then checked each journey like a clinician (doses, units, ICD-10-GM codes, staging, intervals, guidelines, future leakage, the claimed edge cases), the findings were applied, and a final review of all 19 found seven more, which were also fixed. Labels are German clinical text like the other timelines. The journeys have a timeline only, no patient graph.

**Checks.** [`benchmark.test.ts`](../matcher/evaluation/src/benchmark.test.ts) checks that the server sees the intended focus and context at every point (the same rule as `match_journey`), that every journey has one event per day in order and no death before a point, and that every area has two journeys.

## Evaluation points

37 points, one or two per journey, each right after an event that changes something. A point holds its focus, the older events that still matter with the reason, and an `intent`: what a source must be about for each grade, written before any matcher ran. No matcher and no judge sees the `intent`; it only helped choose the documents of the snapshot.

## Corpus snapshot

The grades only hold for a fixed corpus: the crawler adds and updates documents, and every change moves the scores. The snapshot is 10,000 documents of the full corpus of 2026-11-29 (about 614,000 documents):

- **2,158 candidates:** the first 30 results of the keyword approach on the full corpus, the 20 newest PubMed papers with each point's ICD-10 diagnosis as a major MeSH topic (the graph approach has no index of the full corpus), and the 30 best BM25 matches of each point's English focus and `intent`, which also bring in the near misses the `intent` names.
- **7,842 documents** of a fixed random sample of the rest, so that the ranking competes against a realistic corpus.
- **No YouTube videos:** their data must be refreshed or deleted within 30 days ([YouTube](sources/youtube.md)).

By source: 9,048 PubMed, 593 Zenodo, 295 podcast episodes, 64 arXiv preprints.

**Build it.** On an empty database with `db/init/` applied, `copy` takes the documents of `corpus.tsv` with their transcripts and what the indexes hold of their current version: the full texts, the graph index and the embeddings of every encoder of `models.json`. It checks every hash. The source is a snapshot, or the full database while its documents still equal `corpus.tsv` (on 2026-12-05 one podcast episode differed). From a snapshot the copy is complete: only the keyword index is built after it, without a download, and nothing is asked of PubTator3 or an encoder. `check` compares the first 10 of every variant with the lists in `approach-comparison/runs/`, and `freeze` makes the database read-only. A copy of the matcher VM's snapshot on another machine, with the GPU VM's encoder for the queries, gave the lists of all five variants byte for byte (2026-12-05).

```sh
DATABASE_URL=<snapshot or full database> node scripts/benchmark-v1.mjs copy <new database>
DATABASE_URL=<new database> make index APPROACHES=keyword
DATABASE_URL=<new database> SEMANTIC_MODELS=qwen,bge node scripts/benchmark-v1.mjs check research/approach-comparison/runs
DATABASE_URL=<new database> node scripts/benchmark-v1.mjs freeze
```

`check` encodes the queries of the AI summary approach with the encoder at `SEMANTIC_URL`; a variant without an index in the database is named and left out, any other difference fails. From the full database `copy` names what it could not take: the graph index of the rest comes from `make index APPROACHES=graph`, which asks PubTator3, the embeddings of the rest from `make index-ai`.

**Add an index.** A variant that only reorders the results of another, such as a reranker, needs none. The one run that adds the index of a new encoder or approach to the read-only snapshot allows writes in its own connection; the database stays read-only for every other. Then `check` shows the earlier lists unchanged. On the matcher VM `make index-ai` would start an encoder of its own on the processors, so the indexer there uses the encoder of the GPU VM. BGE-M3 was added this way on 2026-12-05:

```sh
cd matcher/indexer
DATABASE_URL="<snapshot database>?options=-c%20default_transaction_read_only%3Doff" SEMANTIC_MODEL=<model> SEMANTIC_MODELS=<model> node src/main.ts ai_summary
```

To open the snapshot in the [debug UI](../debug/README.md): `DATABASE_URL=<snapshot database> make debug-ai`.

## Grades

**Pool.** Every matcher ran on the snapshot (`pool`, first 10 results): keyword, graph, their fusion `graph_keyword` and the AI summary approach with Qwen. Their results for a point, together, are the sources graded for it: 966 pairs, 17 to 32 per point. The AI summary approach brought 264 of them that no other matcher returned.

**Three judges.** Claude Opus 5.5, GPT-6.1 Sol and Gemini 4 Neon graded every pair on their own, with the [scale and rules](matching-evaluation.md#what-makes-a-match-relevant) in [`judge-prompt.md`](../matcher/evaluation/benchmark/v1/judge-prompt.md). A judge saw the journey up to `as_of`, the focus, the context with its reasons, and each source's title and abstract under a random key, in an order of its own. It did not see the matcher, the rank, the source type or the `intent`. Each judge flags a source as another disease, the wrong phase, lab research only or too vague before it grades it, and quotes the phrase it relied on.

**One rule.** [`benchmark-jury.mjs combine`](../scripts/benchmark-jury.mjs) turns the three votes into one grade:

- Three votes within one grade of each other give their median: 2, 2, 3 is a 2.
- Votes further apart, or a vote that breaks the scale (a grade above 0 for a source the judge itself flagged as another disease, above 1 for lab research or a vague abstract), go to a fourth judge. It sees the three votes as Judge A, B and C with their flags and quotes, checks the quotes against the abstract and decides by the scale ([`adjudicator-prompt.md`](../matcher/evaluation/benchmark/v1/adjudicator-prompt.md)). The disputed pairs are split by key over the three models, so no model decides all of them.

Each judgment in `benchmark.json` keeps the three votes, and `adjudicated` where the fourth judge decided. The judgments of a point are in the expected ranking: by grade, then by the mean vote. The metrics do not need this order, as nDCG treats sources of the same grade alike; it shows the best sources of a point at a glance. [`benchmark.test.ts`](../matcher/evaluation/src/benchmark.test.ts) checks that every grade follows from its votes by the rule.

**Agreement.** All three judges gave the same grade for 64 % of the pairs, and 37 pairs (4 %) went to the fourth judge. Krippendorff's alpha (ordinal) is 0.89, the weighted kappa of each pair of judges 0.88 to 0.91, as high as the two judges of [keyword tuning](keyword-tuning.md). Grading the first 702 pairs a second time, after the votes of a first run were lost, gave nearly the same agreement (62 % against 61 % equal, 29 against 24 pairs for the fourth judge). The numbers are in `benchmark.json` (`agreement`); [`agreement.ts`](../matcher/evaluation/src/agreement.ts) computes them, checked against scikit-learn and the `krippendorff` package.

**Use it.** Save one `match_journey` result per point as `<point id>.json` and run the evaluation on the benchmark instead of `judgments.json`:

```sh
cd matcher
pnpm --filter @matcher/evaluation evaluate ../runs/keyword evaluation/benchmark/v1/benchmark.json
```

`DATABASE_URL=<snapshot database> node scripts/benchmark-v1.mjs pool OUT` writes these files for every variant, one folder each; with `SEMANTIC_MODELS` the AI summary approach gets one folder per encoder, named after it. To compare several matchers at once, see [add a variant](approach-comparison.md#add-a-variant).

### Grades for later variants

A matcher that comes after the jury returns sources without a grade. The three judges of the jury grade them later, each on its own, and the rule of the jury turns their votes into a grade. BGE-M3 got its grades this way ([results](approach-comparison.md#later-variants)).

1. `blind` on a folder whose `pool/` holds the lists of every variant, the new one included: each judge grades the whole pool of each point again, not only the new sources.
2. One call of the judge per point with [`judge-prompt.md`](../matcher/evaluation/benchmark/v1/judge-prompt.md), from a fresh context that sees only this point; its answers as one judge file, as for the jury.
3. `node scripts/benchmark-jury.mjs alone OUT JUDGE.json` adds the votes for the new sources to `votes-<judge>.json`, with the flags the judge set. The sources the judge graded before show how far it agrees with itself: under a weighted kappa of 0.88, the lowest between two judges of the jury, it writes nothing.
4. With the votes files of all three judges, `disputed OUT` writes the new sources that need the fourth judge, split over the three models, and `rulings OUT ANSWER.json...` keeps what it decided in `rulings.json`. Rulings of an earlier round stay.
5. `pnpm compare` with `--votes` once for each votes file and `--rulings` scores with the grades of the jury and the later ones ([add a variant](approach-comparison.md#add-a-variant)). `benchmark.json` stays as it is: a source the jury graded keeps its grade.

A cheaper round grades only the new sources, with a sample of graded ones in the batches; `alone` then checks the judge on that sample, and the reading with new grades for all sources is missing ([an example](ai-model-candidates.md#grading-round)). With one votes file, `pnpm compare --votes` scores with the grades of that judge alone.

## Limitations

- **LLM grades, no clinician.** Three judges agreeing shows consistency, not medical truth. A clinician of the industry partner checking a sample is the next step.
- **Title and abstract only.** A podcast with vague show notes gets at most a 1, even if the episode fits.
- **Pooled from today's matchers.** A source no matcher found has no grade and counts as 0 ([metrics](matching-evaluation.md#metrics)); `judged_10` shows when a new matcher needs more grades.
- **Timeline only.** The journeys have no patient graph, so the graph input of `match_journey` is not tested.
- **One point without a relevant source.** No matcher found a source of grade 2 or 3 for `bench-pneumonia-sepsis-e09`, the check-up after the sepsis, so every matcher scores 0 there.
- **One snapshot date.** PubTator3 had no annotations yet for 441 of the 9,048 PubMed papers of the snapshot; the graph index of the snapshot keeps them without.
