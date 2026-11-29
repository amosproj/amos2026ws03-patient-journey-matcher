# arXiv

API research for #6, checked 2026-11-01; "tested" = own requests. What the crawler implements: [data sources](../../Documentation/design/sources.md#notes-per-source); where this page differs from the code, the code is right.

Open preprint server, over 3 M articles, metadata CC0. Licence per paper: a third of recent medical papers carry only arXiv's own licence, 16 % an NC one. About 8,300 medical papers a year ([categories](#medical-categories)).

## Access

| Endpoint | Auth | Limit |
|---|---|---|
| Query API `https://export.arxiv.org/api/query` (Atom) | none | 1 req per 3 s, one connection, shared with OAI-PMH across all machines; 2,000 per page, 30,000 per query |
| OAI-PMH `https://oaipmh.arxiv.org/oai` (replaced `export.arxiv.org/oai2`, 03.2025) | none | Same budget. Only API with the licence. 1,300 records per `ListRecords` answer. A resumption token is only the query plus an offset: its `expirationDate` is not enforced (tested 2026-11-29) |
| `https://arxiv.org/html/{id}v{n}`, `/pdf/{id}v{n}` | none | `Crawl-delay: 15`; `/src`, `/e-print` disallowed |
| Semantic Scholar `https://api.semanticscholar.org/graph/v1/paper/ARXIV:{id}/references` | `x-api-key` | 1 req/s with a new key |

Terms: show "Thank you to arXiv for use of its open access interoperability."; no logo or implied endorsement. E-prints may be stored for personal or research use, not served from our servers unless the licence allows it. Commercial use is not covered.

## Findings

No language field (mostly English).

| `<license>` | `licence` | Share of 298 papers |
|---|---|---|
| `http://arxiv.org/licenses/nonexclusive-distrib/1.0/`, or none (1991–2003) | `arxiv-nonexclusive-1.0` | 35 % |
| `http://creativecommons.org/licenses/by/4.0/` | `CC-BY-4.0` | 45 % |
| `…/by-nc-nd/4.0/`, `…/by-nc-sa/4.0/` | `CC-BY-NC-ND-4.0`, `CC-BY-NC-SA-4.0` | 16 % |
| `…/by-sa/4.0/`, `…/publicdomain/zero/1.0/` | `CC-BY-SA-4.0`, `CC0-1.0` | 4 % |

Sample: q-bio and physics.med-ph, OAI-PMH `ListRecords` for 01.–10.10.2026, harvested 02.11.2026.

Query facts (tested):

- Fields `ti`, `au`, `abs`, `cat`, `all`; `AND`, `OR`, `ANDNOT`; phrases in double quotes.
- New since last run: `submittedDate:[YYYYMMDDHHMM TO YYYYMMDDHHMM]` (GMT, v1 date). `lastUpdatedDate` silently acts as `submittedDate`, so new versions of older papers are missed.
- `id_list=2610.16047` returns the latest version; `…v1` returns v1.
- Licence: one `GetRecord` per new paper, or daily `ListRecords&from=` on the medical sets (about 25 a day). Version dates: `arXivRaw` (in `arXiv`, `<created>` is the latest version's date).

### Medical categories

| Category | OAI set | Papers 01.11.2025–01.11.2026 |
|---|---|---|
| q-bio | `q-bio` | 4,978 |
| physics.med-ph | `physics:physics:med-ph` | 984 |
| eess.IV (much medical imaging) | `eess:eess:IV` | 2,621 |
| All three, cross-lists once | | 8,325 |

Topic queries are narrower: `all:"prostate cancer"` 102 a year, `"breast cancer"` 334, `"bladder cancer"` 12. Much of q-bio is not clinical; check results against the topic.

### Harvest instead of search (#88)

Measured 2026-11-28 on the VM and with own requests.

- **Before:** 4,494 arXiv documents of 612,527 (0.7 %). The nightly search took 3 results per query: about 3,600 requests in 5.5 hours for 0 to 28 new papers, and 2 to 4 % of the requests still failed with HTTP 429 after three retries. Full texts were indexed for 99 % of the arXiv documents, 35 % of the PubMed ones.
- **Feed:** 3.27 million records from 2005-09-16 to 2026-11-28, about 3.4 MB per answer. The first half month holds about 95,000 old papers with the datestamp 2005-09-17. arXiv answers a URL it has seen from its cache for days (pages up to 66 hours old), an empty answer of the search API too, so each request of the harvest has a URL of its own.
- **Matching:** In a sample of 282,000 records, 1.2 % of the records of random days from 2007 to 2026 have a term of a topic, so about 40,000 papers. Without the rules for one-word terms, abbreviations and terms only in the abstract, `NASH` matched 17 papers on Nash equilibria, `LUTS` look-up tables of FPGAs, `CRC` checksums and `COVID-19` papers on remote teaching. The rules find 92 % of the 4,494 stored papers again; most of the others were noise of the search, such as an asteroid paper for `gout`.
- **Terms:** Agents proposed 1,156 terms for the 92 topics. Each was measured on the sample, and agents checked the papers it adds; 333 terms and 256 harvest terms were kept, which find 9 % more papers. Dataset names such as BraTS or ISIC were left out: most papers that name them are segmentation methods for many diseases. Abbreviations that other fields also write in capitals were removed or left out where most papers only they found came from those fields: `AML` (anti-money laundering), `CRC` (conformal risk control), `MDD` (mispronunciation detection and diagnosis), `OSA`, `RCC`, `SLE` (Schramm-Loewner evolution) and `IVF` (an index of vector search).
- **Limits:** About 80 % of the COVID-19 matches are COVID research (diagnosis, epidemiology, public health), the rest names it in passing. `stroke` also matches pen strokes now and then, `depression` synaptic depression.

## Indexing

1. HTML first (LaTeXML). 99 % of LaTeX submissions have it since 08.2026; PDF-only uploads 404 (2 of 5 medical samples).
2. Else PDF, read with unpdf ([keyword matching](../../Documentation/design/keyword-matching.md#full-texts)).
3. Request the stored version. Keep 15 s per request on arxiv.org (`export.arxiv.org` disallows all in `robots.txt`).

`get_source` returns the links whatever the licence; the client has to follow it, and for arXiv's default licence link the abstract page only.

## To be aware of

- Commercial use (AIlixir later) needs arXiv's consent or its affiliate programme; the university project is research use.
- HTTP 500 on some valid requests and past the 30,000 cap; keep retries.
- HTTP 429 `Rate exceeded` without `Retry-After` when arXiv is busy, to all clients at once; arXiv staff advise trying again later (2025-11 and 2026-06). Waits of seconds do not help.
- No peer review; `journal_ref` and `doi` are the only signs of publication.
- Semantic Scholar data includes CC BY-NC sources.

## Sources

- API manual: https://info.arxiv.org/help/api/user-manual.html
- API terms: https://info.arxiv.org/help/api/tou.html
- OAI-PMH: https://info.arxiv.org/help/oa/index.html
- Rate limits: https://groups.google.com/a/arxiv.org/g/api/c/pNB3lnxf4mQ, https://groups.google.com/a/arxiv.org/g/api/c/ycq8giRdZsQ
- Licences: https://info.arxiv.org/help/license/index.html
- HTML papers: https://info.arxiv.org/about/accessible_HTML.html
- Semantic Scholar: https://www.semanticscholar.org/product/api/license
