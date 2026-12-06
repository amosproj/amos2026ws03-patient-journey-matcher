"use strict";
// ── Fusion › Reranked: graph_keyword_rerank, how the reranker reordered the candidates of graph +
// keyword, and what the journey's history adds to a paper's score ─────────────────────────────
const rr = { meta: null, result: null, ticket: 0, selected: null, why: null, rows: [], limit: 10 };
const rrStep = (name) => rr.result?.steps?.find((entry) => entry.step === name)?.data;
// The trace of a reranked list; a failed reranker traces why instead.
const rrReranked = () => { const trace = rrStep("rerank"); return trace?.candidates ? trace : null; };
const RR_ROW = 24, RR_TOP = 26;
// Where a candidate went across the cut at the limit; also the order of the legend.
const rrMove = (row, limit) => row.before > limit ? (row.after <= limit ? "in" : "below") : (row.after <= limit ? "kept" : "out");

// The hint only while the encoder, which serves the reranker, is not running.
async function rrEncoderHint() {
  try {
    $("#rr-hint").hidden = (await api("/api/index/encoder")).status === "running";
  } catch {
    $("#rr-hint").hidden = false;
  }
}

async function rrShow() {
  rrEncoderHint();
  if (rr.meta) return;
  try {
    rr.meta = await api("/api/match/meta");
    $("#rr-journey").replaceChildren(...[...new Set([...rr.meta.journeys, ...rr.meta.graphs])]
      .map((id) => h("option", { value: id }, id === "demo" ? "demo-1 (timeline example)" : id)));
    $("#rr-model").replaceChildren(...(rr.meta.rerankers || []).map((name) => h("option", { value: name }, name)));
    if (rr.meta.reranker) $("#rr-model").value = rr.meta.reranker;
    if (rr.meta.missing) $("#rr-error").textContent = rr.meta.missing;
    rrRender();
  } catch (error) {
    $("#rr-error").textContent = error.message;
  }
}

// While a match runs: what it does and how long it has taken, so a slow reranker shows it is working.
function rrProgress(kind) {
  clearInterval(rr.timer);
  const box = $("#rr-progress");
  box.hidden = !kind;
  if (!kind) return;
  const started = Date.now(), time = h("span", { "aria-hidden": "true" });
  const text = kind === "test"
    ? "Scoring the paper without the history and without each history event"
    : "Searching graph + keyword, then the reranker scores 20 papers";
  box.replaceChildren(h("div", { class: "loading", role: "status" }, spinner(), h("span", {}, `${text}, minutes without a GPU:`), time));
  const tick = () => { time.textContent = fmtSeconds((Date.now() - started) / 1000); };
  tick();
  rr.timer = setInterval(tick, 1000);
}

function rrBusy(busy, kind) {
  rrProgress(busy && kind);
  $(".rerank-main").setAttribute("aria-busy", String(busy));
  $("#rr-run").disabled = busy;
  $("#rr-run").textContent = busy && kind === "match" ? "Matching …" : "Match";
  const test = $("#rr-test");
  if (test) {
    test.disabled = busy;
    if (busy && kind === "test") test.textContent = "Testing …";
  }
}

// A match; with `explainDocument`, the same match plus that paper scored without its history.
async function rrRun(explainDocument) {
  const id = $("#rr-journey").value;
  if (!id || !rr.meta) return;
  const ticket = ++rr.ticket;
  const kind = rr.meta.graphs.includes(id) ? "graph" : "journey";
  $("#rr-error").textContent = "";
  rrBusy(true, explainDocument ? "test" : "match");
  try {
    const patient = await api(`/api/match/journey?${queryString({ id, kind })}`);
    const request = { [kind]: patient, algorithm: "graph_keyword_rerank", limit: 10 };
    if (explainDocument) request.explain_document = explainDocument;
    const body = { request, via: "direct", reranker: $("#rr-model").value || undefined };
    const result = await api("/api/match", { method: "POST", body: JSON.stringify(body) });
    if (ticket !== rr.ticket) return;
    rr.result = result;
    rr.why = explainDocument ? rrStep("rerank.why") ?? null : null;
    if (!explainDocument) rr.selected = null;
    rrRender();
  } catch (error) {
    if (ticket === rr.ticket) $("#rr-error").textContent = error.message;
  } finally {
    if (ticket === rr.ticket) rrBusy(false);
    rrEncoderHint();
  }
}

// The candidates in the reranked order; without a reranked list (the reranker failed), the
// answer in the order of graph + keyword.
function rrRows() {
  const answer = rr.result?.answer, rerank = rrReranked();
  const ranks = new Map((rrStep("fusion")?.fused || []).map((hit) => [hit.documentId, hit.ranks]));
  const results = new Map((answer?.results || []).map((hit) => [hit.source_id, hit]));
  rr.limit = rerank?.limit ?? 10;
  const rows = rerank
    ? rerank.candidates.map((candidate, index) => ({ id: candidate.documentId, after: index + 1, before: candidate.before, score: candidate.score, title: candidate.title, text: candidate.text }))
    : (answer?.results || []).map((hit) => ({ id: hit.source_id, after: hit.rank, before: hit.rank, score: null, title: hit.title }));
  for (const row of rows) Object.assign(row, { ranks: ranks.get(row.id) || {}, result: results.get(row.id) });
  return rows;
}

function rrRender() {
  const result = rr.result, answer = result?.answer, rerank = rrReranked();
  const rows = rr.rows = rrRows(), limit = rr.limit;
  const count = (move) => rows.filter((row) => rrMove(row, limit) === move).length;
  $("#rr-stats").replaceChildren(...(result ? [
    card("Focus event", answer?.focus_event_id ?? "–", answer ? "" : "muted"),
    card("Reranker", rerank?.model ?? "–", rerank ? "" : "muted"),
    card("Candidates scored", rerank ? rerank.candidates.length : "–", rerank ? "" : "muted"),
    rerank && card(`Moved into the top ${limit}`, count("in")),
    rerank && card(`Moved out of the top ${limit}`, count("out")),
    card(answer?.degraded ? "Results (degraded)" : "Results", answer ? answer.results.length : "–", answer?.degraded || result.error ? "bad" : ""),
    card("Took, incl. starting the matcher", `${result.seconds.toFixed(2)} s`, "muted"),
  ] : []).filter(Boolean));
  const notice = answer?.degraded_reason || result?.error?.message || "";
  $("#rr-notice").hidden = !notice;
  $("#rr-notice").textContent = notice;
  if (!rows.some((row) => row.id === rr.selected)) rr.selected = rows.find((row) => rrMove(row, limit) === "in")?.id ?? rows[0]?.id ?? null;
  $("#rr-top").hidden = !rerank;
  if (rerank) {
    const labels = { in: `Moved into the top ${limit}`, out: `Moved out of the top ${limit}`, kept: `Stayed in the top ${limit}`, below: "Stayed below" };
    $("#rr-legend").replaceChildren(
      ...Object.entries(labels).map(([move, label]) => h("span", {}, h("span", { class: `rr-key ${move}` }), `${label} (${count(move)})`)),
      h("span", {}, h("span", { class: "rr-key cut" }), `The top ${limit}, above the line, come back`));
    rrRenderSlope(rows, limit);
    rrRenderWhy(rows, rerank);
  }
  rrRenderTable(rows, limit, Boolean(rerank));
}

let rrCanvas;
// The longest start of `text` that fits `width` pixels at the chart's font.
function rrFit(text, width) {
  rrCanvas ??= document.createElement("canvas").getContext("2d");
  rrCanvas.font = `12px ${getComputedStyle(document.body).fontFamily}`;
  if (rrCanvas.measureText(text).width <= width) return text;
  let low = 0, high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (rrCanvas.measureText(`${text.slice(0, middle)}…`).width <= width) low = middle;
    else high = middle - 1;
  }
  return `${text.slice(0, low).trimEnd()}…`;
}

// A slopegraph: each candidate is a line from its rank in graph + keyword (left) to its rank after
// reranking (right), coloured by whether it crossed the cut; the reranker's score beside the
// new rank shows the gaps a rank hides.
function rrRenderSlope(rows, limit) {
  const svg = $("#rr-slope");
  const width = Math.max(560, svg.parentElement.clientWidth);
  const height = RR_TOP + rows.length * RR_ROW + 4;
  const x0 = Math.round(width * 0.36), x1 = x0 + Math.round(Math.max(100, width * 0.14)), bar = 44;
  const y = (rank) => RR_TOP + (rank - 0.5) * RR_ROW;
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("height", height);
  const items = rows.map((row) => {
    const a = y(row.before), b = y(row.after), label = row.title || row.id;
    const hover = (event) => rrHover(row.id, event);
    return sv("g", {
      class: `rr-item ${rrMove(row, limit)}${row.id === rr.selected ? " selected" : ""}`, "data-id": row.id, tabindex: 0, role: "button",
      "aria-label": `${label}: rank ${row.before} before reranking, ${row.after} after, score ${row.score.toFixed(2)}`,
      onclick: () => rrSelect(row.id),
      onkeydown: (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); rrSelect(row.id); } },
      onmouseenter: hover, onmousemove: hover, onfocus: hover, onmouseleave: () => rrHover(null), onblur: () => rrHover(null),
    },
      sv("rect", { class: "hit", x: 0, y: a - RR_ROW / 2, width: x0, height: RR_ROW }),
      sv("rect", { class: "hit", x: x1, y: b - RR_ROW / 2, width: width - x1, height: RR_ROW }),
      sv("line", { class: "hit", x1: x0, y1: a, x2: x1, y2: b }),
      sv("line", { class: "link", x1: x0, y1: a, x2: x1, y2: b }),
      sv("circle", { class: "dot", cx: x0, cy: a, r: 4 }),
      sv("circle", { class: "dot", cx: x1, cy: b, r: 4 }),
      sv("text", { class: "rank", x: 22, y: a + 4, "text-anchor": "end" }, row.before),
      sv("text", { class: "title", x: 30, y: a + 4 }, rrFit(label, x0 - 42)),
      sv("text", { class: "rank", x: x1 + 32, y: b + 4, "text-anchor": "end" }, row.after),
      sv("rect", { class: "track", x: x1 + 40, y: b - 3, width: bar, height: 6, rx: 3 }),
      sv("rect", { class: "fill", x: x1 + 40, y: b - 3, width: Math.max(2, bar * row.score), height: 6, rx: 3 }),
      sv("text", { class: "value", x: x1 + 48 + bar, y: b + 4 }, row.score.toFixed(2)),
      sv("text", { class: "title", x: x1 + 84 + bar, y: b + 4 }, rrFit(label, width - x1 - 88 - bar)));
  });
  const cut = RR_TOP + limit * RR_ROW;
  svg.replaceChildren(
    sv("text", { class: "head", x: 30, y: 13 }, "Graph + keyword"),
    sv("text", { class: "head", x: x1 + 18, y: 13 }, "Reranked, with the reranker's score"),
    sv("line", { class: "cut", x1: 0, y1: cut, x2: width, y2: cut }),
    ...items);
}

function rrRenderTable(rows, limit, reranked) {
  const head = [
    h("th", { class: "num" }, "#"),
    reranked && h("th", { title: "How far the reranker moved the paper from its rank in graph + keyword" }, "Move"),
    reranked && h("th", { title: "The reranker's probability that the paper fits the journey; the list is in its order" }, "Reranker score"),
    h("th", { class: "num", title: "The rank graph + keyword gave the paper, before reranking" }, "Before"),
    h("th", { class: "num", title: "The rank the graph matcher gave the paper; –: not among its best 30" }, "Graph"),
    h("th", { class: "num", title: "The rank the keyword matcher gave the paper; –: not among its best 30" }, "Keyword"),
    h("th", {}, "Source"), h("th", {}, "Title"), h("th", {}, "Why it matches"),
  ].filter(Boolean);
  $("#rr-head").replaceChildren(...head);
  if (!rows.length) {
    $("#rr-results").replaceChildren(messageRow(head.length, rr.result ? "No results." : "Choose a journey and press Match."));
    return;
  }
  $("#rr-results").replaceChildren(...rows.flatMap((row) => [
    reranked && row.after === limit + 1 && h("tr", { class: "rr-cut-row" }, h("td", { colspan: head.length }, `Below the top ${limit}: scored, not returned`)),
    rrTableRow(row, limit, reranked),
  ]).filter(Boolean));
}

function rrTableRow(row, limit, reranked) {
  const hit = row.result, shift = row.before - row.after;
  return h("tr", {
    "data-id": row.id, class: [row.after > limit && "below", row.id === rr.selected && "selected"].filter(Boolean).join(" ") || null,
    onclick: () => rrSelect(row.id, true), onmouseenter: () => rrHover(row.id), onmouseleave: () => rrHover(null),
  },
    h("td", { class: "num" }, row.after),
    reranked && h("td", { class: "rr-move" }, h("span", { class: `rr-key ${rrMove(row, limit)}`, "aria-hidden": "true" }), shift > 0 ? `▲ ${shift}` : shift < 0 ? `▼ ${-shift}` : "–"),
    reranked && h("td", { class: "rank-numbers" }, h("span", { class: "meter" }, h("i", { style: `width:${100 * row.score}%` })), ` ${row.score.toFixed(2)}`),
    h("td", { class: "num" }, row.before),
    h("td", { class: "num" }, row.ranks.graph ?? "–"),
    h("td", { class: "num" }, row.ranks.keyword ?? "–"),
    h("td", {}, sourcePill(hit?.source || row.id.split(":")[0])),
    h("td", { class: "title" }, h("a", { href: hit?.url || urlFor(row.id), target: "_blank", rel: "noopener", onclick: (event) => event.stopPropagation() }, row.title || row.id),
      h("div", { class: "muted", style: "font-size:12px" }, [typeLabel(hit?.content_type), hit?.published_date, row.id].filter(Boolean).join(", "))),
    h("td", { class: "small" }, hit?.explanation || "–"));
}

function rrSelect(id, fromTable = false) {
  rr.selected = id;
  rrRender();
  if (fromTable) $("#rr-why").scrollIntoView({ block: "nearest", behavior: "smooth" });
}

// One candidate stands out in the chart and the table; with an event, its numbers in the tooltip.
function rrHover(id, event) {
  const svg = $("#rr-slope");
  svg.classList.toggle("focusing", Boolean(id));
  for (const item of svg.querySelectorAll(".rr-item")) item.classList.toggle("on", item.dataset.id === id);
  for (const tr of $("#rr-results").querySelectorAll("tr[data-id]")) tr.classList.toggle("hover", tr.dataset.id === id);
  const tip = $("#tip"), row = rr.rows.find((candidate) => candidate.id === id);
  if (!row || !event || row.score == null) { tip.style.display = "none"; return; }
  tip.textContent = `${row.score.toFixed(2)} reranker score\n#${row.before} in graph + keyword, #${row.after} reranked\nGraph #${row.ranks.graph ?? "–"}, keyword #${row.ranks.keyword ?? "–"}\n${row.title || row.id}`;
  tip.style.display = "block";
  const box = event.type === "focus" ? event.currentTarget.getBoundingClientRect() : null;
  const x = box ? box.left + box.width / 2 : event.clientX, y = box ? box.bottom : event.clientY;
  tip.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - tip.offsetWidth - 8))}px`;
  tip.style.top = `${Math.max(8, Math.min(y + 14, innerHeight - tip.offsetHeight - 8))}px`;
}

function rrRenderWhy(rows, rerank) {
  const row = rows.find((candidate) => candidate.id === rr.selected), panel = $("#rr-why");
  panel.hidden = !row;
  if (!row) return;
  const why = rr.why?.documentId === row.id ? rr.why : null;
  const figure = (value, label) => h("div", {}, h("b", {}, value), h("span", {}, label));
  panel.replaceChildren(
    h("div", { class: "rr-why-head" },
      h("h3", {}, "Why this score"),
      h("a", { class: "rr-why-title", href: row.result?.url || urlFor(row.id), target: "_blank", rel: "noopener" }, row.title || row.id),
      h("div", { class: "rr-figures" },
        figure(row.score.toFixed(2), "reranker score"),
        figure(`${row.before} → ${row.after}`, "rank before → after"),
        figure(row.ranks.graph ?? "–", "graph rank"),
        figure(row.ranks.keyword ?? "–", "keyword rank"))),
    h("div", { class: "rr-why-body" },
      rrWhyTest(row, why),
      h("div", { class: "rr-read" },
        h("h4", {}, "What the reranker read"),
        h("p", { class: "muted small" }, "An instruction, then the journey and the paper, each cut to its first 512 tokens (about 2,000 characters)."),
        h("details", {}, h("summary", {}, "Journey"), h("pre", {}, rerank.query)),
        h("details", {}, h("summary", {}, "Paper: title, abstract, subjects"), h("pre", {}, row.text || "–")))));
}

// What the history adds: the paper scored with the history left out and without each history
// event (occlusion); the drop when a part is left out is what that part adds.
function rrWhyTest(row, why) {
  const parts = [h("h4", {}, "What the history adds")];
  if (!why) parts.push(h("p", { class: "muted small" }, "Scores the paper again with the journey's history left out, and without each history event in turn. Runs the match again, plus one reranker pass per event."));
  else if (why.error) parts.push(h("div", { class: "notice" }, why.error));
  else if (!why.variants.length) parts.push(h("p", { class: "muted small" }, "The journey has no history before the focus event, so there is nothing to leave out."));
  else {
    // the whole history first, then the events with the largest effect
    const variants = why.variants.map((variant) => ({ ...variant, delta: why.score - variant.score }))
      .sort((a, b) => (b.without === "history") - (a.without === "history") || Math.abs(b.delta) - Math.abs(a.delta));
    const max = Math.max(0.05, ...variants.map((variant) => Math.abs(variant.delta)));
    parts.push(
      h("p", { class: "small" }, `With the whole journey the paper scores ${why.score.toFixed(2)}. Each bar is what a part adds, in points: how far the score falls when it is left out. Largest effect first.`),
      h("div", { class: "rr-diverge" }, ...variants.map((variant) => rrDivergeRow(variant, why.score, max))),
      h("div", { class: "rr-legend" }, h("span", {}, h("span", { class: "rr-key up" }), "raises the score"), h("span", {}, h("span", { class: "rr-key down" }), "lowers it")));
  }
  parts.push(h("div", { class: "buttons" }, h("button", { type: "button", id: "rr-test", onclick: () => rrRun(row.id) }, why ? "Test again" : "Test each history event")));
  return h("div", { class: "rr-test" }, ...parts);
}

function rrDivergeRow(variant, score, max) {
  const name = variant.without === "history" ? "The whole history" : `${variant.date}  ${variant.label}`;
  const points = 100 * variant.delta, width = `${(50 * Math.abs(variant.delta)) / max}%`;
  return h("div", { class: "rr-diverge-row", title: `${name}: ${score.toFixed(2)} with it, ${variant.score.toFixed(2)} without it` },
    h("span", { class: "rr-diverge-label" }, name),
    h("span", { class: "rr-diverge-track" }, h("i", { class: points >= 0 ? "up" : "down", style: points >= 0 ? `left:50%;width:${width}` : `right:50%;width:${width}` })),
    h("span", { class: "rr-diverge-value" }, Math.abs(points) < 0.05 ? "0.0" : `${points > 0 ? "+" : "−"}${Math.abs(points).toFixed(1)}`));
}

let rrResize;
window.addEventListener("resize", () => {
  clearTimeout(rrResize);
  rrResize = setTimeout(() => { if (state.screen === "rerank" && rrReranked()) rrRenderSlope(rr.rows, rr.limit); }, 150);
});
$("#rr-run").addEventListener("click", () => rrRun());
$("#rr-journey").addEventListener("change", () => { rr.ticket++; rr.result = null; rr.why = null; rrBusy(false); rrRender(); });
