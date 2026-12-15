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

const matchPercent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });
const graphRole = {
  diagnosis: "Diagnosis", drug: "Medicine", procedure: "Procedure", stage: "Disease state",
  aspect: "Related topic", finding: "Clinical finding", symptom: "Symptom", test: "Test", gene: "Gene",
};
const graphFactor = {
  "Diagnosis as main topic": "How central the diagnosis is to the source",
  "Disease state": "Fit with the current disease state",
  "Care context": "Fit with the patient’s current care",
  "Conflicting histology": "Different tumor cell type",
  "Population": "Source studies a different sex",
  "Publication type": "Type of publication",
};
const graphEvidenceLabel = {
  title: "Recognized in the title",
  main_topic: "Main topic label (MeSH)",
  topic: "Topic label (MeSH)",
  substance: "Indexed substance (MeSH)",
  annotation: "Topic recognized by the article text index",
};

function evidenceScale(light, dark) {
  return h("div", { class: "evidence-scale" }, light, h("span", { "aria-hidden": "true" }), dark);
}

function evidenceHeat(value) {
  return value == null ? null : `--heat:${10 + 64 * Math.min(1, Math.abs(value))}%`;
}

// older terms searched under a health problem's or medicine's name: "e11" as "diabetes mellitus type 2"
function searchedAs(terms) {
  const renamed = new Map(Object.entries(terms?.searchedAs ?? {}));
  return (term) => renamed.get(term) ?? term;
}

function keywordEvidence(candidate, query, { defer = false } = {}) {
  const { metadataRank, fullTextRank, metadataScore, fullTextScore, metadataTerms, fullTextTerms, hasFullText, proximityBonus } = candidate;
  const fields = [
    { key: "metadata", name: "Title, summary & tags", matched: new Set(metadataTerms) },
    { key: "fullText", name: "Full text", matched: new Set(fullTextTerms) },
  ];
  const matched = [...new Set([...metadataTerms, ...fullTextTerms])];
  const searchedTerms = query ? [...query.focus, ...query.generic, ...query.context] : [];
  const terms = [...new Set([...matched, ...searchedTerms])];
  const events = new Map(terms.map((term) => [term, []]));
  const searchedTerm = searchedAs(query);
  for (const [index, event] of (query?.events ?? []).entries()) {
    const searched = index === 0 ? [...query.focus, ...query.generic] : query.context;
    for (const term of new Set(event.words.map((word) => searchedTerm(word.term)))) {
      if (!events.has(term) || !searched.includes(term)) continue;
      const words = [...new Set(event.words.filter((word) => searchedTerm(word.term) === term).map(({ word }) => word))];
      events.get(term).push({ ...event, words, focus: index === 0 });
    }
  }

  const grid = h("div", { class: "evidence-heatmap" });
  const status = h("div", { class: "evidence-status", "aria-live": "polite" });
  const detail = h("div", { class: "evidence-readout", "aria-live": "polite" });
  const scale = evidenceScale("Smaller score drop", "Larger score drop");
  scale.hidden = true;
  const panel = h("section", { class: "evidence-panel" },
    h("h5", {}, "Words that mattered"),
    terms.length ? [matchNote("Select a cell to see where the search term came from in the journey."), status, grid, scale, detail]
      : matchNote("No journey search terms were found in this source."));
  let values = new Map(), selected, showAll = false;
  detail.hidden = true;
  const hasEvidence = (term, field) => {
    const value = values.get(term)?.[field.key];
    return field.matched.has(term) || (Number.isFinite(value) && value !== 0);
  };
  const effect = (value) => value !== 0 && Math.abs(value) < 0.0005
    ? "<0.1%" : matchPercent.format(Math.abs(value));

  function render() {
    const ordered = terms.filter((term) => fields.some((field) => hasEvidence(term, field))).sort((a, b) => {
      const peak = (term) => Math.max(-1, ...fields.map((field) => hasEvidence(term, field) ? values.get(term)?.[field.key] ?? -1 : -1));
      return peak(b) - peak(a) || Number(query?.focus.includes(b) ?? false) - Number(query?.focus.includes(a) ?? false);
    });
    if (!ordered.length) {
      grid.replaceChildren(matchNote("No searched terms matched or changed the score."));
      detail.hidden = true;
      return;
    }
    const visible = showAll ? ordered : ordered.slice(0, 8);
    const buttons = [];
    function select(cell, userSelected = false) {
      if (userSelected) selected = cell;
      buttons.forEach((entry) => entry.button.setAttribute("aria-pressed", String(entry === cell)));
      const { term, field, value } = cell;
      const origins = events.get(term);
      detail.replaceChildren(
        h("strong", {}, term), " · ", field.name,
        matchNote(value == null ? "The search found this term here." :
          value === 0 ? "Leaving this term out of the search kept the text score the same." :
            `Leaving this term out of the search ${value < 0 ? "raised" : "lowered"} the text score by ${effect(value)}.`));
      if (cell.partial) detail.append(matchNote("The text score counted part of this term."));
      if (origins.length) detail.append(h("ul", {}, ...origins.map(({ label, id, date, words, focus }) => h("li", {},
        h("b", {}, label || id), h("span", {}, [date, focus && "Current event", words.join(", ")].filter(Boolean).join(" · "))))));
    }
    const table = h("table", {},
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Search term"),
        ...fields.map(({ name }) => h("th", { scope: "col" }, name)))),
      h("tbody", {}, ...visible.map((term) => h("tr", {}, h("th", { scope: "row" }, term),
        ...fields.map((field) => {
          if (!hasEvidence(term, field)) {
            const unavailable = field.key === "fullText" && !hasFullText;
            return h("td", { class: "evidence-empty" }, unavailable ? "Unavailable" : "Not found");
          }
          const value = values.get(term)?.[field.key];
          const label = value == null ? "Found" : value < 0 ? `↑ ${effect(value)}` : effect(value);
          const partial = !field.matched.has(term);
          const cell = { term, field, value, partial, button: h("button", {
            type: "button", class: `evidence-heat${value < 0 ? " evidence-negative" : ""}`,
            style: evidenceHeat(value), "aria-label": `${term}, ${field.name}, ${partial ? "partial match, " : ""}${label}`,
            onclick: () => select(cell, true),
          }, label, partial && h("small", { class: "evidence-partial" }, "Partial match")) };
          buttons.push(cell);
          return h("td", {}, cell.button);
        })))));
    grid.replaceChildren(table);
    if (ordered.length > 8) grid.append(h("button", {
      type: "button", class: "evidence-action", "data-show-terms": true, "aria-expanded": showAll,
      onclick: () => {
        showAll = !showAll;
        render();
        grid.querySelector("[data-show-terms]").focus();
      },
    }, showAll ? "Show fewer terms" : `Show all ${ordered.length} terms`));
    const first = buttons.find(({ term, field }) => term === selected?.term && field.key === selected.field.key)
      ?? buttons.reduce((best, cell) => (cell.value ?? -1) > (best?.value ?? -1) ? cell : best, buttons[0]);
    detail.hidden = false;
    if (first) select(first);
  }

  async function load() {
    if (!searchedTerms.length) return;
    status.replaceChildren(matchNote("Measuring how each term affects the text score…"));
    try {
      const { focus, generic, context, focusWeight, conditions, conditionWeight } = query;
      const reply = await api("/api/match/keyword-explain", {
        method: "POST",
        body: JSON.stringify({ source_id: candidate.id, query: { focus, generic, context, focusWeight, conditions, conditionWeight } }),
      });
      if (reply.error) throw new Error(reply.error);
      values = new Map(reply.terms.map((row) => [row.term, row]));
      const hasValues = reply.terms.some((row) => fields.some((field) => hasEvidence(row.term, field) && row[field.key] != null));
      scale.hidden = !hasValues;
      status.replaceChildren(matchNote(hasValues
        ? "Each percentage shows how the text score changed when that word or phrase was left out of the search."
        : "Term-by-term score changes are unavailable for this source."));
      const focused = document.activeElement;
      render();
      if (focused && !focused.isConnected) {
        const next = focused.hasAttribute("data-show-terms") ? "[data-show-terms]" : '[aria-pressed="true"]';
        grid.querySelector(next)?.focus();
      }
    } catch (error) {
      status.replaceChildren(matchNote(error.message),
        h("button", { type: "button", class: "evidence-action", onclick: load }, "Retry score details"));
    }
  }

  if (matched.length) render();
  if (!defer) load();
  return {
    load,
    sections: [
      panel,
      h("details", { class: "evidence-details" }, h("summary", {}, "How the two keyword searches ranked this source"),
        matchBars("Keyword ranking contributions", [
          { name: "Title, summary & tags", value: metadataScore, note: metadataScore > 0 ? `Rank ${metadataRank}` : "No score added from this list", color: "metadata" },
          { name: "Full text", value: fullTextScore, note: hasFullText
            ? fullTextScore > 0 ? `Rank ${fullTextRank}` : "No score added from this list"
            : metadataScore > 0 ? `Full text was unavailable. The title and summary rank (#${metadataRank}) stood in for it.`
              : "Full text was unavailable.", color: "full-text" },
          candidate.recencyBonus > 0 && { name: "Event recency", value: candidate.recencyBonus, note: "Credit for matching the focus and the most recent matching history term", color: "proximity" },
          proximityBonus != null && { name: "Term proximity", value: proximityBonus, note: "Bonus for search terms that stand close together in the title or summary", color: "proximity" },
        ].filter(Boolean))),
    ],
  };
}

// The pairs behind the proximity bonus of a keyword match (tuning `proximityWeight`), best first.
function proximityEvidence(step, candidate) {
  const data = step("proximityDetails")?.[candidate.id];
  if (!data) return step("proximityPairs")?.length === 0 && candidate.score != null
    ? matchNote("Term proximity: no eligible focus pairs.") : null;
  // The trace holds the pairs found in the source; the others count as zero.
  const pairs = data.pairs.toSorted((a, b) => b.score - a.score);
  const total = pairs.length + data.notFound;
  const count = Math.min(3, pairs.length);
  const panel = h("section", { class: "mt-pairs" },
    h("strong", {}, "Term proximity"),
    h("p", {}, `70% × top ${Math.min(3, total)} (${data.topMean.toFixed(3)}) + 30% × all ${total} (${data.allMean.toFixed(3)})`),
    h("b", {}, `Proximity ${data.score.toFixed(3)} · Ranking bonus +${candidate.proximityBonus.toFixed(5)}`));
  const more = h("details", {}, h("summary", {}, `More pairs found (${pairs.length - count})`));
  pairs.forEach((pair, index) => {
    const [a, b] = pair.highlights;
    const text = pair.excerpt;
    (index < count ? panel : more).append(h("div", { class: "mt-pair" },
      h("b", {}, pair.terms.join(" ↔ ")), h("strong", {}, pair.score.toFixed(3)),
      h("small", { class: "muted" }, [
        pair.field === "title" ? "Title" : "Abstract / description",
        `Gap: ${pair.distance} words`, pair.sentenceBreaks ? "Adjacent sentences × 0.5" : "Same sentence",
        pair.negated ? "Negated · excluded" : "Not negated"].join(" · ")),
      h("div", {}, pair.cue, h("mark", {}, text.slice(0, a)), text.slice(a, b), h("mark", {}, text.slice(b)))));
  });
  if (pairs.length > count) panel.append(more);
  if (data.notFound) panel.append(matchNote(`${data.notFound} of the ${total} pairs have no mentions close together in this source.`));
  return panel;
}

function graphEvidence(hit) {
  const concepts = hit.concepts;
  const total = concepts.reduce((sum, { value }) => sum + value, 0);
  const largest = concepts[0]?.value || 1;
  const readout = h("div", { class: "evidence-readout", "aria-live": "polite" });
  const select = (index) => {
    const { label, role, value, focus, evidence = [] } = concepts[index];
    nodes.forEach((node, at) => node.setAttribute("aria-pressed", String(at === index)));
    readout.replaceChildren(
      h("strong", {}, label), " · ", graphRole[role] ?? "Related topic", focus ? " · From the focus date" : "",
      matchNote(concepts.length === 1 ? "This was the only shared topic that earned points."
        : `This topic earned ${matchPercent.format(value / total)} of the points from shared topics.`));
    const labels = evidence.map((kind) => graphEvidenceLabel[kind]).filter(Boolean);
    if (labels.length) readout.append(h("p", { class: "match-evidence-note" },
      h("b", {}, "Source evidence"), " · ", labels.join(" · ")));
  };
  const nodes = concepts.map(({ label, value }, index) => h("button", {
    type: "button", class: "evidence-heat", style: evidenceHeat(value / largest),
    onclick: () => select(index),
  }, h("span", {}, label), h("b", {}, matchPercent.format(value / total))));
  if (nodes.length) select(0);
  const linkNames = {
    documented: "Treatment linked to this condition in the journey and source",
    source: "Source links the treatment to this condition",
    planned: "Planned treatment studied in the source",
    studied: "Treatment studied for this condition",
  };
  const links = hit.links ?? [];
  return [
    h("section", { class: "evidence-panel" }, h("h5", {}, "Shared medical topics"),
      nodes.length ? [
        matchNote("The graph uses article topic labels and recognized medical terms. Select a topic to see the source evidence and its share of the topic points."),
        h("div", { class: "evidence-network", role: "group", "aria-label": "Shared topics linking the journey and source" },
          h("span", { class: "evidence-network-end" }, "Journey"),
          h("ul", {}, ...nodes.map((node) => h("li", {}, node))),
          h("span", { class: "evidence-network-end" }, "Source")),
        evidenceScale("Less influence", "More influence"),
        readout,
      ] : matchNote("The graph found no shared topics with positive scores.")),
    links.length > 0 && h("section", { class: "evidence-panel" }, h("h5", {}, "Treatment connections"),
      h("ul", { class: "evidence-links" }, ...links.map(({ treatment, condition, kind, value }) => h("li", {},
        h("div", {}, h("b", {}, treatment), h("span", { "aria-label": "linked to" }, "→"), h("b", {}, condition)),
        matchNote([linkNames[kind], value > 0 && "Raised the match score"].filter(Boolean).join(" · ")))))),
    hit.factors.length > 0 && h("section", { class: "evidence-panel" }, h("h5", {}, "Other reasons the score changed"),
      h("ul", { class: "evidence-factors" }, ...hit.factors.map(({ label, value }) => h("li", {}, graphFactor[label] ?? label,
        h("b", { class: value > 1 ? "raised" : "lowered" }, `${value > 1 ? "Raised" : "Lowered"} ${matchPercent.format(Math.abs(value - 1))}`))))),
    h("details", { class: "evidence-details" }, h("summary", {}, "Detailed graph explanation"),
      hit.explanation && h("p", { class: "match-evidence-reason" }, hit.explanation),
      matchNote(`Raw score ${matchNumber(hit.score)} · Treatment connection points ${matchNumber(hit.relation)}`)),
  ];
}

function fusionEvidence(fusion, hit, step) {
  const rows = fusion.parts.map(({ name, failed }) => {
    const rank = hit.ranks[name];
    return {
      name, rank, failed, color: name === "graph" ? "var(--meta)" : "var(--full)",
      value: hit.contributions?.[name] ?? (rank ? 1 / (fusion.rankConstant + rank) : 0),
    };
  });
  const total = rows.reduce((sum, { value }) => sum + value, 0);
  const keyword = hit.ranks.keyword && step("keyword.candidates")?.find(({ id }) => id === hit.documentId);
  const graph = hit.ranks.graph && step("graph.graph_hits")?.find(({ documentId }) => documentId === hit.documentId);
  const words = keyword && keywordEvidence(keyword, step("keyword.terms"), { defer: true });
  const share = (value) => matchPercent.format(total ? value / total : 0);
  const keywordDetails = words && h("details", {
    class: "evidence-details",
    ontoggle: () => {
      if (!keywordDetails.open || keywordDetails.dataset.loaded) return;
      keywordDetails.dataset.loaded = true;
      words.load();
    },
  }, h("summary", {}, "Explore matching words"), ...words.sections);
  return [
    h("section", { class: "evidence-panel" }, h("h5", {}, "How the two searches combined"),
      matchNote("A higher place in either search added more to the combined score. A source could get points from both."),
      h("div", { class: "evidence-split", "aria-hidden": "true" }, ...rows.filter(({ value }) => value > 0).map(({ color, value }) =>
        h("span", { style: `--method-color:${color};flex-grow:${100 * value / total}` }))),
      h("ul", { class: "evidence-methods" }, ...rows.map(({ name, rank, failed, value, color }) => h("li", { style: `--method-color:${color}` },
        h("strong", {}, name === "graph" ? "Graph search" : "Keyword search"),
        h("b", {}, share(value)),
        h("small", {}, failed ? "Search unavailable" : rank ? `Placed #${rank} in this search` : `Outside this search’s first ${fusion.depth} results`))))),
    graph && h("details", { class: "evidence-details" }, h("summary", {}, "Explore the topic graph"), ...graphEvidence(graph)),
    keywordDetails,
    h("details", { class: "evidence-details" }, h("summary", {}, "Scoring details"),
      matchNote(`Each search adds 1 ÷ (${fusion.rankConstant} + rank). The contributions add to ${matchNumber(hit.score)} before scaling to the highest result.`)),
  ];
}

function matchExplain(run, id) {
  const result = run?.answer?.results.find(({ source_id }) => source_id === id);
  const step = (name) => run?.steps?.find(({ step }) => step === name)?.data;
  const keyword = step("candidates")?.find((candidate) => candidate.id === id);
  if (!result && !keyword) return null;
  const method = run.answer?.algorithm ?? "keyword";
  if (method === "ai_summary" && result) {
    const model = step("semantic");
    const trace = step("semantic_hits")?.find(({ documentId }) => documentId === id);
    const title = "Text that helped the match";
    return h("section", { class: "match-explain semantic-explanation", "aria-label": title },
      h("h4", {}, title),
      model ? semanticExplanation(result, model, trace) : matchNote("Run a local AI match to see the sentence chart."));
  }
  const graph = step("graph_hits")?.find(({ documentId }) => documentId === id);
  const fusion = step("fusion");
  const fused = fusion?.fused.find(({ documentId }) => documentId === id);
  let evidence;
  if (keyword) evidence = [...keywordEvidence(keyword, step("terms")).sections, proximityEvidence(step, keyword)];
  else if (graph) evidence = graphEvidence(graph);
  else if (fused) evidence = fusionEvidence(fusion, fused, step);
  else evidence = [
    result.explanation && h("p", { class: "match-evidence-reason" }, result.explanation),
    matchTerms(result.matched_terms),
    matchNote(run.steps?.length ? "Detailed ranking signals are unavailable for this resource." : "Run a local match to view the detailed ranking signals."),
  ];
  const visual = keyword || graph || fused;
  return h("section", { class: `match-explain${visual ? " visual-evidence" : ""}`, "aria-label": "Why this source matched" },
    h("h4", {}, "Why this source matched"),
    h("div", { class: "match-explain-meta" },
      h("b", {}, MATCH_METHODS[method] ?? method),
      result ? h("span", {}, `Rank ${result.rank}`, result.score != null
        ? h("span", { title: "Score compared with the highest-ranked result in this search" }, ` · Match score ${result.score.toFixed(3)}`) : "")
        : h("span", {}, keyword.score == null ? "Excluded · no qualifying medical term" : "Below the result cutoff")),
    ...evidence);
}
