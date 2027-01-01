# Research

The team's internal investigations: methods, experiments, measured results and options we did not take. Written for developers; long and technical is fine here. What the software does today is described in the [documentation](../Documentation/README.md). Where a page here differs from the code, the code is right.

| Topic | Pages |
|---|---|
| Matching evaluation | [Method and runner](matching-evaluation.md), [keyword tuning](keyword-tuning.md), [metrics and method](benchmarking-metrics.md) with [weak points](benchmarking-metrics/weak-points.md), [evaluating without expert grades](benchmarking-metrics/without-expert-grades.md) and [literature](benchmarking-metrics/literature.md), [benchmark dataset](benchmark-dataset.md) (#90), [approach comparison](approach-comparison.md) (#70, with the reranker of #116 and the term proximity bonus of #130) and its [summary](approach-comparison-summary.md) for stakeholders, [temporal bonus](temporal-bonus.md) (#77, no gain shown) |
| Graph-based matching | [Proposal, literature and results](graph-based-matching.md) |
| AI-based matching | [Plan](ai-based-matching.md), [results](ai-matching-results/performance-report.md), [models](ai-matching-results/models-used.md); reports: [short](ai-matching-results/ai-matching-report.pdf), [detailed](ai-matching-results/detailed/ai-matching-report-detailed.pdf); [candidates on benchmark v1](ai-model-candidates.md): a reranker and bigger encoders |
| Semantic explainability | [Architecture, methods and evaluation](semantic-explainability.md) |
| Additional matching approaches | [Retrieval, rank fusion and local decision models](additional-matching-approaches.md) (#37), [reranking graph and keyword](graph-keyword-reranking.md) (#116), [reranking the AI summary approach](ai-summary-reranking.md) (#134) |
| Document pre-filter | [Rules and classifier, not adopted](document-prefilter.md) (#92) |
| Document classes | [Decision models that sort documents into the crawl topics](document-classes.md) (#133), [searching only the classes of the patient](class-filter.md) (#148) |
| Data sources | [Coverage and proposals](sources/README.md); API research per source: [PubMed](sources/pubmed.md), [PMC](sources/pmc.md), [OpenAlex](sources/openalex.md), [arXiv](sources/arxiv.md), [Zenodo](sources/zenodo.md), [YouTube](sources/youtube.md), [podcasts](sources/podcasts.md) |
| Crawler choice | [Crawler evaluation](../Deliverables/sprint-02/crawler-evaluation.md) (sprint 2 deliverable) |
| Reuse of the SS26 code | [Plan](ss26-reuse.md) |
| Snapshots | [`snapshots/`](snapshots/): frozen earlier versions of the architecture and the source pipeline, not maintained |
