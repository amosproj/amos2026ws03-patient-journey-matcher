# Documentation

Build, user and technical documentation of the Patient Journey Matcher. 

New here: read the [software architecture](design/architecture.md) first, then explore the pipeline in the [debug UI](../debug/README.md) (`make debug`). 
- Terms: [glossary](glossary.md). 
- The team's investigations, with methods and measurements: [research](../research/README.md).

## User documentation

How to use the software.

- [MCP interface](user/mcp-interface.md): connect, try it, the tools `match_journey` and `get_source`, errors
- [Demo UI](../matcher/README.md#demo-ui): show a match to an audience
- [Debug UI](../debug/README.md): the best way to explore the pipeline, one screen per step: crawler runs, stored documents, the index, the transcription job and each step of a match
- [Synthetic patients](../patientdata/patientdata.md): journeys and graphs to send for testing
- [Patient graph tool](../tools/patient-graph/README.md): build the patient graph of a synthetic patient, the second input form of `match_journey`
- [Oncology review questionnaire](../tools/oncology-review/README.md): generate the HTML questionnaire and package PDF full texts for the reviewer

## Design documentation

The architecture and the code.

- [Software architecture](design/architecture.md): runtime and code components, the approaches and their combinations, technology stack, choices
- [Data sources](design/sources.md): what is crawled, keys, request budgets, licences
- [Storage and retrieval](design/storage.md): tables, columns, who writes and who reads them
- [Keyword matching](design/keyword-matching.md): how the keyword approach ranks sources, and its limits
- [Multi-condition matching](design/multi-condition-matching.md): how older health problems and medicines enter the keyword query, on one journey
- [Semantic matching](../matcher/README.md#semantic-matching): the AI summary approach, the reranker and the summaries; how its matches are explained: [explainability](../research/semantic-explainability.md)
- [Graph matching](design/graph-normalization.md): how the graph approach gives patients and papers shared IDs and ranks the papers
- Next to the code: [crawler](../crawler/README.md), [matcher packages](../matcher/README.md), [adding an approach](../matcher/algorithms/README.md)

## Build and deploy documentation

- [Setup skill](../.agents/skills/setup-matcher/SKILL.md): a coding agent sets up the matcher, locally or on a server, empty or from a database dump of the team
- [Build, run and test](build-deploy/build.md): prerequisites, make targets, tests, CI
- [Local database](build-deploy/database.md)
- [Deployment](build-deploy/deployment.md): the two VMs, scheduled crawls, transcription, backups

## Diagrams

The diagrams are SVG files in UML 2.5 notation next to their pages, such as [`runtime-view.svg`](design/architecture/runtime-view.svg) and [`code-view.svg`](design/architecture/code-view.svg). Edit them as text, in greyscale with blue only for the MCP interface; the `.html` files next to them are previews. Update the [software architecture](design/architecture.md) in the pull request that changes the architecture.
