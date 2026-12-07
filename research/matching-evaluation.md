# Matching evaluation

How we decide if a matched source is relevant for a patient journey, and how we compare the matching approaches: keyword today, graph and AI later (#11). The judgments are in [`matcher/evaluation/judgments.json`](../matcher/evaluation/judgments.json), the metrics runner is in [`matcher/evaluation/`](../matcher/evaluation/src/).

## Goal

The results go to the "For you" section of the AIlixir app. They should help the patient understand their situation, not give medical advice (partner meeting, 2026-11-06). So a good result fits where the patient is now, and a bad result is one that confuses or worries them, like a paper about a stage they don't have.

## Evaluation points

We don't judge a whole journey, we judge it at one point in time. An evaluation point is a journey cut at a date (`as_of`). This is how the app will call us: AIlixir wants matching to run again when a new report comes in, not live.

- The **focus** is the latest event on or before `as_of`.
- The **context** is every older event that still matters, see [Recent events and context](#recent-events-and-context).
- We pick points right after a report that changes something: a diagnosis, a decision, a progression or a follow-up. Never after the patient died, because some synthetic journeys end that way.

The first 10 points use one journey per pathway from the synthetic journeys of #14 (Patient-1 to Patient-10). Patient-11 to Patient-20 have the same pathways and stay free as a second set, so we can check later that a matcher was not tuned to the first 10. For the keyword approach they are no longer untouched: its term lists cover all 20 journeys (`terms.test.ts`), and #58 used its own sample and holdout within Patient-1 to Patient-10 ([keyword tuning](keyword-tuning.md)).

| Point | Pathway | Focus at `as_of` |
|---|---|---|
| `patient-1-e07` | Active surveillance | First follow-up under active surveillance |
| `patient-2-e08` | Primary ADT | Follow-up under hormone therapy, bone density |
| `patient-3-e10` | Radical prostatectomy | First PSA check after surgery, PSA undetectable |
| `patient-4-e11` | Adjuvant radiotherapy | Follow-up after radiotherapy for a positive margin |
| `patient-5-e15` | Salvage therapy | Biochemical recurrence after surgery |
| `patient-6-e09` | Radiotherapy plus ADT | Follow-up during radiotherapy plus ADT |
| `patient-7-e16` | Radium-223 | Castration-resistant disease with bone metastases |
| `patient-8-e18` | Enzalutamide | PSA rising under enzalutamide |
| `patient-9-e15` | Salvage radiotherapy | Tumor board: salvage radiotherapy with short ADT |
| `patient-10-e12` | PARP inhibitor | Progression under olaparib, BRCA2 mutation |

## What makes a match relevant

We grade each source for one evaluation point, from its title and abstract. Videos and podcasts can only be graded from their transcript, which the [transcription job](../Documentation/design/keyword-matching.md#speech-to-text) makes.

| Grade | Meaning | Example |
|---|---|---|
| 3 | Fits the focus: the current situation, an ongoing treatment or its side effects, or the likely next step | Guideline on decisions at biochemical recurrence, for `patient-5-e15` |
| 2 | Fits the context: an older event that still matters, a trend, or the disease state | Pelvic floor training for incontinence after surgery, for `patient-3-e10` |
| 1 | Right disease, but generic, a past phase, or a different situation | PSA that stays high after surgery, for `patient-3-e10` whose PSA is undetectable |
| 0 | Wrong disease or population, or a phase that does not apply to this patient | PSA screening, for `patient-5-e15` |

Rules that came up while judging:

- The same source gets different grades at different points. An active surveillance review is a 3 for `patient-1-e07` and a 0 for `patient-7-e16`.
- Words are not enough. Olaparib for breast cancer shares "BRCA" and "olaparib" with `patient-10-e12` and is still a 0. These near misses are the most useful judgments, because a keyword matcher falls for them.
- Lab research with no patient outcomes (cell lines, molecular mechanisms only) gets at most a 1.
- A treatment the patient did not get, in a setting he is not in, is a 1 or 0. ADT with radiotherapy after surgery is a 1 for `patient-6-e09`, who had radiotherapy without surgery.
- Source type, language and publication date don't change the grade. We report them separately later if needed.

## Recent events and context

AIlixir said older events can stay relevant depending on the medical context and trends (partner meeting, 2026-11-06). An older event counts as context when one of these is true:

- **It defines the disease.** Gleason score, stage, metastases or a BRCA2 mutation matter for the rest of the journey.
- **Its effects continue.** After a prostatectomy, continence and erectile function matter for years. Under ADT, bone and heart side effects matter for as long as the therapy runs.
- **It is part of a trend.** Several PSA values together show a rise or a fall, which one value alone does not.
- **It explains the next step.** A positive margin explains why radiotherapy follows the surgery.

An older event stops counting when its phase is over and has no lasting effect, like the screening PSA once the patient has a recurrence, or active surveillance once he had surgery. Each point in `judgments.json` lists its context events with the reason, so a matcher can be checked against them.

## Metrics

The runner computes five numbers for every point and their mean over all points.

| Metric | What it tells us |
|---|---|
| `ndcg_10` | Main score. Are the best sources at the top of the first 10? The grades 0, 1, 2, 3 count 0, 1, 3, 7; a score of 1 is perfect |
| `ndcg_10_fixed` | The same score, divided by what ten sources of grade 3 would earn instead of by the best order of the graded sources. It does not change when more sources get a grade, so the comparison of the approaches uses it ([why](benchmarking-metrics.md#the-metric-we-use)) |
| `precision_5` | Share of the first 5 places with grade 2 or 3, from 0 to 1. The "For you" section shows only a few cards |
| `off_target_10` | Share of the returned first 10 with an explicit grade 0. Should be close to 0, because these confuse patients |
| `judged_10` | Share of the returned first 10 that have a grade. Unjudged sources count as 0, so a low value means the scores are too low and we need to judge more |

A point with no result file or an empty list scores 0 in `ndcg_10` and `precision_5`, so every matcher is compared on all points. For an empty list `judged_10` is 1 and `off_target_10` is 0, so read those two only for points with results.

**Reading nDCG@10** (normalized discounted cumulative gain). Each of the first 10 results earns points for its grade: 7 for a 3, 3 for a 2, 1 for a 1, none for a 0 or no grade. Further down it earns less of them: all at place 1, half at place 3, under a third at place 10. The sum is divided by what the best order of all graded sources of the point would earn. So 1 means the ten best known sources in the best order, and 0 nothing useful in the first 10. Example: if ten sources of grade 3 are known, a list with five of them at places 1 to 5 and grade-1 sources below scores 0.70. The score depends on what has been graded, so compare matchers only on the same judgments.

## Compare matchers

On an indexed local database, run `make benchmark-graph` from the repository root to compare graph, keyword and their offline rank fusion on the same patient graphs and timelines. It saves the rankings and metrics under `out/benchmark/runs/`. Use `make benchmark-graph BENCH_SET=sample` while tuning.

1. For each point, call `match_journey` with the whole `timeline.json` of the journey, `as_of` from the point and the matcher as `algorithm`.
2. Save the result as `<point id>.json`, one folder per matcher, for example `runs/keyword/patient-5-e15.json`.
3. Run the evaluation:

   ```sh
   cd matcher
   pnpm --filter @matcher/evaluation evaluate ../runs/keyword
   ```

4. The runner lists the sources in the first 10 that have no grade yet ("Judge next"). Grade each one with the rules above and add it to `judgments.json`. If you are unsure, ask a second person.
5. Run the evaluation again for all matchers, then compare the means. On benchmark v1, `pnpm compare` scores several matchers at once and tests their differences ([add a variant](approach-comparison.md#add-a-variant)).

To grade many sources with an LLM, [`scripts/judge.py`](../scripts/judge.py) writes them into batches with the journey and the rules above, and merges the answers. The paths are read from the repository root:

```sh
cd crawler
uv run python ../scripts/judge.py make runs/pairs.json runs/judge      # pairs.json: [["patient-7-e16", "pubmed:26598941"], ...]
uv run python ../scripts/judge.py merge runs/judge runs/grades.json    # after an agent wrote batch-NN.json for every batch-NN.md
uv run python ../scripts/judge.py export runs/grades.json matcher/evaluation/my-judgments.json "what the grades are for"
```

One LLM agent reads two batches; we used Sonnet. `--questions` asks for disease, stage, treatment and results in patients before the grade ([judge check](benchmarking-metrics/without-expert-grades.md#signal-3-what-llm-grades-can-carry)). A batch holds the title, subjects and abstract or description of a source and no transcript, so videos and podcasts cannot be graded with it yet; the transcription job keeps a transcript only until every index has read it.

For a check that needs no grades, `node --env-file=.env scripts/controlled-pairs.mjs` matches each journey against a copy with one fact changed ([controlled pairs](benchmarking-metrics/without-expert-grades.md#signal-2-controlled-pairs)).

The test in `matcher/evaluation/src/evaluate.test.ts` checks that `judgments.json` stays valid after each edit.

For the cross-disease comparison, start with a quiet local database containing both indexes. The 29,720-document reference dump is `out/benchmark/vm-slice/graph-benchmark.pgdump` (SHA-256 `400dd3522a93163546a33844e9d46f61ea823f89f0044130a11e0bf390b4f269`). The dump is a local research artifact. A fresh crawl gives different articles and may need additional judgments. To restore the reference dump into a new database on the [local PostgreSQL service](../Documentation/build-deploy/database.md), run the following once from the repository root.

```sh
docker compose exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" graph_comparison'
docker compose exec -T postgres sh -c 'pg_restore --exit-on-error --no-owner --no-acl -U "$POSTGRES_USER" -d graph_comparison' < out/benchmark/vm-slice/graph-benchmark.pgdump
```

For the benchmark, point `DATABASE_URL` at that database or set `POSTGRES_DB=graph_comparison` in the shell when using the repository `.env` credentials. Then run:

```sh
git worktree add --detach ../graph-baseline 03ed881
(cd ../graph-baseline/matcher && pnpm install --frozen-lockfile)
(cd matcher && pnpm install --frozen-lockfile)
runs=out/benchmark/cross-disease
node --env-file=.env scripts/benchmark-diseases.mjs run "$runs" ../graph-baseline graph baseline all
node --env-file=.env scripts/benchmark-diseases.mjs run "$runs" ../graph-baseline keyword keyword all
node --env-file=.env scripts/benchmark-diseases.mjs run "$runs" . graph graph all
node scripts/benchmark-diseases.mjs score "$runs"
```

Each run uses the registered MCP tool over a local in-memory transport with the real database and saves the top ten. Each case is matched at every event, or at the `points` that [disease-cases.json](../matcher/evaluation/disease-cases.json) lists for it; a case without `graph.json` is matched by its timeline only. Use `development`, `prostate` or `holdout` in place of `all` to run one subset in a fresh output directory. Use `regression` to check the final snapshots of the ten remaining prostate journeys without relevance judgments. Timing covers the MCP request and response. Percentiles use one call per prostate point and five per new disease point. A separate trace records the diagnosis IDs used for retrieval. Keyword has no diagnosis IDs. The summary also counts points where a grade-2 or grade-3 article reached the top ten for each algorithm. For the final treatment date, `controls` records the rank of the prespecified two papers up to rank 30. A null rank means outside that window.

Scoring checks the patient input, document and index fingerprints. The grade pool includes the initial development runs and the frozen comparison. It pools missing point–source pairs across inputs and algorithms, orders them by hash and writes `blind.json` with their titles and abstracts. Judge each against the journey through its stated cutoff. Add the grades to [disease-judgments.json](../matcher/evaluation/disease-judgments.json) and rerun `score`. nDCG stays empty for a group while a top-ten grade is missing.

## Status of the judgments

The first 58 judgments (5 to 7 per point) were graded from the PubMed titles and spot-checked against the abstracts in review. They use real PubMed records that a matcher can also find, with the `source_id` the crawler uses (`pubmed:<PMID>`). If a grade turns out wrong, fix it in `judgments.json` with a short note.

**LLM grades for the keyword approach (#58)** are in a file of their own, [`keyword-llm-judgments.json`](../matcher/evaluation/keyword-llm-judgments.json): 9,028 grades for 129 points, only for sources that the keyword ranking found. They are not part of `judgments.json`; see [keyword tuning](keyword-tuning.md#checking-a-change).

The [graph judgments for #69](../matcher/evaluation/graph-llm-judgments.json) cover 6,860 point–source pairs from the top ten of graph, keyword and fused rankings on the VM slice. The earlier keyword judgments cover 697 of the same pairs. Pass the graph judgments first to reproduce the [graph comparison](graph-based-matching.md#4-results). The evaluation uses the first available grade for each pair.

```sh
cd matcher
pnpm --filter @matcher/evaluation evaluate ../runs/graph evaluation/graph-llm-judgments.json evaluation/keyword-llm-judgments.json
```
