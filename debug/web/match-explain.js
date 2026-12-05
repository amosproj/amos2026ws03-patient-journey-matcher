"use strict";

const MATCH_METHODS = { keyword: "Keyword", graph: "Graph", ai_summary: "Semantic", graph_keyword: "Graph + keyword" };
const matchNumber = (value) => value.toFixed(4);
const matchNote = (text) => h("p", { class: "match-evidence-note" }, text);

function matchBars(label, rows, { signed = false, max = Math.max(0, ...rows.map(({ value }) => Math.abs(value ?? 0))) } = {}) {
  return h("div", { class: "match-bars", role: "group", "aria-label": label },
    ...rows.map(({ name, value, note, color }) => {
      const size = value == null || !max ? 0 : Math.min(100, 100 * Math.abs(value) / max);
      const direction = value < 0 ? "negative" : "positive";
      const shown = value == null ? "–" : `${signed && value > 0 ? "+" : ""}${matchNumber(value)}`;
      return h("div", { class: "match-bar" },
        h("div", { class: "match-bar-label" }, h("span", {}, name), h("b", {}, shown)),
        note && h("div", { class: "match-evidence-note" }, note),
        h("div", { class: `match-bar-track${signed ? " signed" : ""}`, "aria-hidden": "true" },
          h("i", { class: `${direction} ${color || ""}`, style: `--size:${signed ? size / 2 : size}%` })));
    }));
}

function matchTerms(terms = []) {
  return terms.length ? h("ul", { class: "match-evidence-terms", "aria-label": "Matched terms" },
    ...terms.map((term) => h("li", {}, term))) : null;
}

function keywordEvidence(candidate, query) {
  const { metadataRank, fullTextRank, metadataScore, fullTextScore, metadataTerms, fullTextTerms, hasFullText } = candidate;
  const found = new Set([...metadataTerms, ...fullTextTerms]);
  const events = (query?.events || []).flatMap(({ id, label, date, words }, index) => {
    const searched = index === 0 ? [...query.focus, ...query.generic] : query.context;
    const terms = [...new Set(words.map(({ term }) => term).filter((term) => found.has(term) && searched.includes(term)))];
    return terms.length ? [{ label: label || id, date, terms }] : [];
  });
  const evidence = (rank, bm25, terms) => [
    rank ? `Rank ${rank}` : "Outside the index shortlist",
    bm25 == null ? null : `BM25 ${mtBm25(bm25)}`,
    terms.length ? terms.join(", ") : "No matched terms",
  ].filter(Boolean).join(" · ");
  return [
    matchBars("Keyword ranking contributions", [
      { name: "Metadata", value: metadataScore, note: evidence(metadataRank, candidate.metadataBm25, metadataTerms), color: "metadata" },
      { name: "Full text", value: fullTextScore, note: hasFullText ? evidence(fullTextRank, candidate.fullTextBm25, fullTextTerms) : "Metadata rank used because full text is unavailable", color: "full-text" },
    ]),
    candidate.score != null && matchNote(`The index contributions add to ${matchNumber(candidate.score)} before normalization.`),
    events.length > 0 && h("div", { class: "match-event-evidence" }, h("h5", {}, "Journey events with matched search terms"),
      ...events.map(({ label, date, terms }) => h("div", { class: "match-evidence-note" },
        h("b", {}, label), date && ` · ${date}`, matchTerms(terms)))),
  ];
}

function graphEvidence(hit) {
  const contributions = hit.concepts.map(({ label, role, focus, value }) => ({
    name: label, value, note: [role, focus ? "focus event" : ""].filter(Boolean).join(" · "),
  }));
  if (hit.relation > 0) contributions.push({ name: "Treatment relationship bonus", value: hit.relation });
  return [
    hit.explanation && h("p", { class: "match-evidence-reason" }, hit.explanation),
    contributions.length && matchBars("Graph score contributions", contributions),
    hit.factors.length && h("div", { class: "match-factors" },
      h("h5", {}, "Score adjustments"),
      h("ul", {}, ...hit.factors.map(({ label, value }) => h("li", {}, label, h("b", {}, `×${value.toFixed(3)}`))))),
    matchNote(`The concept and relationship scores are added, then multiplied by the adjustments. The raw graph score is ${matchNumber(hit.score)}.`),
  ].filter(Boolean);
}

function semanticEvidence(model, data, hit) {
  return [
    matchBars("Cosine similarity", [{ name: "Cosine similarity", value: hit.similarity, note: model?.repository }], { max: 1 }),
    matchNote(`The encoder compares the journey with the resource's title, abstract or description, and subjects. It reads up to ${model?.maxTokens ?? 512} tokens per input.`),
    data.available && hit.events.length ? h("div", { class: "match-event-evidence" },
      h("h5", {}, "Effect of each journey event"),
      matchNote("Each bar shows how much similarity the event added or subtracted when the query was compared with and without that event. The bars use a shared scale centered at zero."),
      matchBars("Change in cosine similarity", hit.events.map(({ label, date, focus, change }) => ({
        name: label, value: change, note: focus ? `${date} · focus event` : date,
      })), { signed: true }),
      data.historyCompared < data.historyTotal && matchNote(`Compared the focus event and ${data.historyCompared} of ${data.historyTotal} history events, starting with the most recent.`))
      : matchNote("The event comparison is unavailable for this search."),
  ];
}

function fusionEvidence(fusion, hit, step) {
  const rankRows = fusion.parts.map(({ name, failed }) => {
    const rank = hit.ranks[name];
    return {
      name: MATCH_METHODS[name] ?? name,
      value: hit.contributions?.[name] ?? (rank ? 1 / (fusion.rankConstant + rank) : null),
      note: failed ? "Search failed" : rank ? `Rank ${rank}` : `Outside its top ${fusion.depth} results`,
      color: name === "graph" ? "metadata" : "full-text",
    };
  });
  const keyword = hit.ranks.keyword && step("keyword.candidates")?.find(({ id }) => id === hit.documentId);
  const graph = hit.ranks.graph && step("graph.graph_hits")?.find(({ documentId }) => documentId === hit.documentId);
  return [
    matchBars("Fusion contributions by matcher", rankRows),
    matchNote(`Each matcher contributes 1 ÷ (${fusion.rankConstant} + rank). The contributions add to ${matchNumber(hit.score)} before normalization.`),
    graph && h("details", {}, h("summary", {}, "Graph evidence"), ...graphEvidence(graph)),
    keyword && h("details", {}, h("summary", {}, "Keyword evidence"), ...keywordEvidence(keyword, step("keyword.terms"))),
  ];
}

function matchExplain(run, id) {
  const result = run?.answer?.results.find(({ source_id }) => source_id === id);
  const step = (name) => run?.steps?.find(({ step }) => step === name)?.data;
  const keyword = step("candidates")?.find((candidate) => candidate.id === id);
  if (!result && !keyword) return null;
  const method = run.answer?.algorithm ?? "keyword";
  const graph = step("graph_hits")?.find(({ documentId }) => documentId === id);
  const semantic = step("semantic_hits");
  const semanticHit = semantic?.hits.find(({ documentId }) => documentId === id);
  const fusion = step("fusion");
  const fused = fusion?.fused.find(({ documentId }) => documentId === id);
  let evidence;
  if (keyword) evidence = keywordEvidence(keyword, step("terms"));
  else if (graph) evidence = graphEvidence(graph);
  else if (semanticHit) evidence = semanticEvidence(step("semantic"), semantic, semanticHit);
  else if (fused) evidence = fusionEvidence(fusion, fused, step);
  else evidence = [
    result.explanation && h("p", { class: "match-evidence-reason" }, result.explanation),
    matchTerms(result.matched_terms),
    matchNote(run.steps?.length ? "Detailed ranking signals are unavailable for this resource." : "Run a local match to view the detailed ranking signals."),
  ];
  return h("section", { class: "match-explain", "aria-label": "Matching explainability" },
    h("h4", {}, "Matching explainability"),
    h("div", { class: "match-explain-meta" },
      h("b", {}, MATCH_METHODS[method] ?? method),
      result ? h("span", {}, `Rank ${result.rank}`, result.score != null ? ` · Relative score ${result.score.toFixed(3)}` : "")
        : h("span", {}, keyword.score == null ? "Excluded · no qualifying medical term" : "Below the result cutoff")),
    ...evidence);
}
