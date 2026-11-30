# Benchmarks and metrics in the literature

How public benchmarks close to our task measure, and which metrics and methods we looked at and do not use. The summary is in [benchmarking metrics and method](../benchmarking-metrics.md).

## How comparable benchmarks measure

No public benchmark has our task: a German patient journey cut at a date, matched to sources for the patient. The closest ones:

| Benchmark | Task | Grades | Metrics |
|---|---|---|---|
| [TREC Clinical Trials 2021](https://trec.nist.gov/pubs/trec30/papers/Overview-2021.pdf) | Synthetic patient description to clinical trials | First 10 of up to four runs per team, by people: eligible, excluded, not relevant | nDCG@5 and nDCG@10 as the main score; precision@5 and @10, R-precision, reciprocal rank |
| [CLEF eHealth consumer health search 2021](https://ceur-ws.org/Vol-2936/paper-62.pdf) | Questions of laypeople to web pages | By people, three grades per page: on topic, understandable, credible | Scores per dimension. [uRBP](https://doi.org/10.1007/978-3-319-30671-1_21), used in earlier rounds, counts a page less the harder it is to read |
| [TREC Health Misinformation 2021](https://trec.nist.gov/pubs/trec30/papers/Overview-HM.pdf) | Health questions to web pages | By people: usefulness, supportiveness, credibility | Two scores per run: closeness to the best order of the helpful pages and to that of the harmful pages |
| [PMC-Patients](https://arxiv.org/abs/2202.13876) | 167,000 patient summaries from case reports to PubMed articles | From citations, no grading | Reciprocal rank, precision@10, nDCG@10, recall@1000 |

- TREC Clinical Trials is our setup with people as judges: synthetic patients, grades for the first 10, nDCG@10. It grades "excluded" lower than "eligible" because users are "extremely dissatisfied when shown trials that they are explicitly excluded from", which is why we count grade 0.
- TREC Health Misinformation keeps helpful and harmful apart instead of merging them into one number. We do the same with nDCG@10 and grade 0.
- CLEF eHealth measures something we do not: whether a layperson can understand the result.
- PMC-Patients needs no grading, because it takes citations as relevance. [Signal 1](without-expert-grades.md#signal-1-sources-that-experts-cite) tries the same idea with a guideline.

## Looked at and not used

| Option | Why not |
|---|---|
| Average precision, recall, R-precision | Need all relevant sources of a point to be known. We grade the first 10, and the app shows a few cards. |
| Reciprocal rank | Counts only the first relevant result. The section shows several. |
| ERR or [RBP](https://doi.org/10.1145/1416950.1416952) as the main score | Graded and top-weighted like nDCG@10. A second score of this kind would not tell us more. |
| bpref, [condensed lists](https://doi.org/10.1145/1277741.1277756), [bootstrapped nDCG](https://doi.org/10.1007/978-3-031-28244-7_20) | Ways to score a list with ungraded sources. Condensed lists often overestimate, as the paper on bootstrapped nDCG notes. We grade the missing sources instead, which is what [Upadhyay, Kamalloo and Lin](https://arxiv.org/abs/2405.04727) propose for LLM judges. |
| α-nDCG and other variety scores | Need every source labelled with the aspects it covers. |
| MeSH terms of the results as relevance | The graph approach ranks by them and would grade itself. NLM announced [for 2022](https://www.nlm.nih.gov/pubs/techbull/nd21/nd21_medline_2022.html) that a program assigns them. |
| Let an LLM write a journey for a given paper, test if the paper is found | One paper per journey, and the text reuses the paper's words, which favours word matching. The AI-based experiment found this with its synthetic English queries, which reuse the wording of the resources ([AI results](../ai-matching-results/performance-report.md)). |
| Several LLM judges as a reference | Shows that models agree, not that they are right: LLM judges agree more with each other than with people, most within one model family ([Fröbe et al.](https://doi.org/10.1145/3726302.3730218)). A judge of another family is used only to check for a bias towards the AI-based approach. |
| Feedback of users, two rankings mixed in one list | The only measure of what helps a patient, validated on two web search engines and arXiv ([Chapelle et al.](https://doi.org/10.1145/2094072.2094078)). It needs the AIlixir app in use, so it is a proposal to AIlixir, not to us. |
