"use strict";
// ── Fusion › Reranked: how the reranker reordered graph + keyword or the AI approach, and what the history adds ──
const rr = { meta: null, result: null, ticket: 0, selected: null, why: null, rows: [], limit: 10, encoder: null, failure: null, run: null, input: "graph_keyword_rerank", tipTimer: 0 };
// The sources of the candidates: algorithm and the columns next to the rank.
const RR_INPUTS = {
  graph_keyword_rerank: {
    title: "Graph + keyword", name: "graph + keyword",
    parts: [
      { head: "Graph", tip: "The rank the graph matcher gave the paper; –: not among its best 30", figure: "graph rank", value: (row) => row.ranks.graph ?? "–" },
      { head: "Keyword", tip: "The rank the keyword matcher gave the paper; –: not among its best 30", figure: "keyword rank", value: (row) => row.ranks.keyword ?? "–" },
    ],
  },
  ai_summary_rerank: {
    title: "The AI approach", name: "the AI approach",
    parts: [{ head: "Similarity", tip: "The cosine similarity of the journey and the paper in the encoder's index", figure: "similarity", value: (row) => row.similarity?.toFixed(3) ?? "–" }],
  },
};
const rrSource = () => RR_INPUTS[rr.input];
const rrStep = (name) => rr.result?.steps?.find((entry) => entry.step === name)?.data;
// The trace of a reranked list; a failed reranker traces why instead.
const rrReranked = () => { const trace = rrStep("rerank"); return trace?.candidates ? trace : null; };
const RR_ROW = 24, RR_TOP = 26;
// Where a candidate went across the cut at the limit; also the order of the legend.
const rrMove = (row, limit) => row.before > limit ? (row.after <= limit ? "in" : "below") : (row.after <= limit ? "kept" : "out");

// The hint only while the encoder, which serves the reranker, is not running.
async function rrEncoderHint() {
  try {
    rr.encoder = await api("/api/index/encoder");
    $("#rr-hint").hidden = rr.encoder.status === "running";
  } catch {
    $("#rr-hint").hidden = false;
  }
}

async function rrShow() {
  rrEncoderHint();
  if (rr.meta) return;
  try {
    rr.meta = await matchMeta();
    rr.temporal = temporalControls("rr", rr.meta.temporal_weight);
    $("#rr-journey").replaceChildren(...[...new Set([...rr.meta.journeys, ...rr.meta.graphs])]
      .map((id) => h("option", { value: id }, id === "demo" ? "demo-1 (timeline example)" : id)));
    $("#rr-model").replaceChildren(...(rr.meta.rerankers || []).map((name) => h("option", { value: name }, name)));
    if (rr.meta.reranker) $("#rr-model").value = rr.meta.reranker;
    $("#rr-encoder").replaceChildren(...aiEncoders().map((encoder) => h("option", { value: encoder.name }, encoder.label)));
    $("#rr-encoder").value = (aiEncoders().find((encoder) => encoder.default) ?? aiEncoders()[0])?.name ?? "";
    if (rr.meta.missing) $("#rr-error").textContent = rr.meta.missing;
    rrRender();
  } catch (error) {
    $("#rr-error").textContent = error.message;
  }
}

// ── Progress while a match runs, from the encoder's /health ─────────────────────────────────
const RR_POLL_MS = 1000;
const rrReduced = matchMedia("(prefers-reduced-motion: reduce)");
const rrDevice = (device) => device === "cpu" ? "the processor (cpu)" : device === "mps" ? "the GPU of this Mac (mps)" : device || "the encoder";
const rrClock = (s) => s < 60 ? `${Math.floor(s)} s` : `${Math.floor(s / 60)} min ${Math.floor(s % 60)} s`;

// What the reranker passes of "Test each history event" leave out: the history, then each event
// the reranker read of it.
function rrVariants(patient) {
  const read = rrReranked()?.read || [];
  if (!read.length) return [];
  const events = new Map((patient?.events || []).map((event) => [event.id, event]));
  return [{ label: "the whole history" }, ...(read.length > 1 ? read.map((id) => {
    const event = events.get(id);
    const label = event?.label?.length > 80 ? `${event.label.slice(0, 79).trimEnd()}…` : event?.label;
    return { label: event ? `“${label}”${event.date ? ` (${event.date})` : ""}` : `history event ${id}` };
  }) : [])];
}

async function rrProgressStart(run) {
  const state = await api("/api/index/encoder").catch(() => null);
  if (run.ticket !== rr.ticket) return;
  Object.assign(run, {
    started: performance.now(), phase: "search", total: null, done: 0, passes: 0,
    baseline: state?.requests ?? null, reports: state?.requests != null, device: state?.device,
    loads: Boolean(state && !(state.loaded || []).includes(run.model)), phases: { search: performance.now() },
  });
  const el = run.el = {
    title: h("h3", { id: "rr-progress-title" }),
    detail: h("p", { class: "rr-progress-detail" }),
    fill: h("i"),
    elapsed: h("span"),
    steps: h("ol", { class: "rr-steps" }),
    live: h("p", { class: "rr-live", "aria-live": "polite" }),
  };
  el.bar = h("div", { class: "rr-bar indeterminate", role: "progressbar", "aria-labelledby": "rr-progress-title", "aria-valuemin": 0, "aria-valuemax": 100 }, el.fill);
  $("#rr-progress").replaceChildren(h("div", { class: "rr-progress-card" },
    h("span", { class: "rr-progress-kind" }, run.kind === "test" ? "Test each history event" : "Match"),
    el.title, el.detail, el.bar, h("div", { class: "rr-times" }, el.elapsed), el.steps,
    h("div", { class: "buttons" }, h("button", { type: "button", onclick: () => rrStop(run) }, "Stop")), el.live));
  $("#rr-progress").hidden = false;
  rr.run = run;
  rrDraw(run);
  rrPoll(run);
  run.ticker = setInterval(() => rrDraw(run), 1000);
}

// Ends a running match: the server ends the matcher, which stops the encoder.
function rrEnd(run) {
  run.abort.abort();
  // a match that was only just sent has not started yet: ask again until it is there to stop
  const stop = (tries) => api("/api/match/stop", { method: "POST", body: JSON.stringify({ run: run.id }) })
    .then((answer) => { if (!answer.stopped && tries > 1) setTimeout(() => stop(tries - 1), 1000); }).catch(() => {});
  stop(3);
}

// Stop: the previous results stay.
function rrStop(run) {
  if (rr.run !== run) return;
  rr.ticket++;
  rrEnd(run);
  rrBusy(false);
  rrRender();
  $("#rr-run").focus();
}

function rrProgressStop() {
  const run = rr.run;
  rr.run = null;
  if (run) { clearTimeout(run.poll); clearInterval(run.ticker); }
  $("#rr-progress").hidden = true;
}

// The answer is there: the bar fills, then the results replace the card.
async function rrProgressDone(run) {
  if (rr.run !== run) return;
  clearTimeout(run.poll); clearInterval(run.ticker);
  const seconds = (performance.now() - run.started) / 1000;
  run.el.bar.classList.remove("indeterminate");
  run.el.fill.style.width = "100%";
  run.el.bar.setAttribute("aria-valuenow", 100);
  run.el.bar.setAttribute("aria-valuetext", "Done");
  run.el.title.textContent = "Done";
  run.el.elapsed.textContent = `Took ${rrClock(seconds)}`;
  run.phases.finish ??= performance.now();
  run.phase = "end";
  run.done = run.total;
  run.passes = run.variants.length;
  run.el.steps.replaceChildren(...rrSteps(run, performance.now()));
  run.el.live.textContent = `Done after ${rrClock(seconds)}`;
  if (!rrReduced.matches) await new Promise((resolve) => setTimeout(resolve, 280));
}

async function rrPoll(run) {
  if (rr.run !== run) return;
  try {
    const state = await api("/api/index/encoder");
    if (rr.run !== run) return;
    rr.encoder = state;
    run.device = state.device || run.device;
    rrTrack(run, state);
  } catch { /* the next poll tries again */ }
  if (rr.run === run) run.poll = setTimeout(() => rrPoll(run), RR_POLL_MS);
}

// The phase: the encoder's first request after the baseline is the match, later ones test passes.
function rrTrack(run, state) {
  const work = state.work, now = performance.now();
  const after = run.baseline == null || work?.number > run.baseline;
  const ours = work?.task === "rerank" && work.model === run.model && after;
  // the AI approach encodes the journey first, in the same encoder: one text, where an index batch has many
  const encoding = work?.task === "encode" && work.total === 1 && run.input === "ai_summary_rerank" && run.main == null && after;
  let phase;
  if (state.status !== "running") phase = "stopped";
  else if (!run.reports) phase = "unknown";
  else if (encoding) phase = "search";
  else if (work && !ours) { phase = "wait"; run.other = work; }
  else if (work) {
    run.main ??= work.number;
    if (work.number === run.main) {
      run.total = work.total;
      run.done = work.done;
    } else {
      run.done = run.total;
      run.pass = work.number - run.main;
      run.passes = run.pass - 1 + (work.done >= work.total ? 1 : 0);
    }
    if (work.loading) run.loads = true;
    phase = work.loading ? "load" : work.number === run.main ? "rerank" : "variants";
  } else if (run.main == null) phase = "search";
  else {
    // between two passes, or after the last
    run.done = run.total;
    if (run.pass) run.passes = run.pass;
    phase = run.kind === "test" && run.passes < run.variants.length ? "variants" : "finish";
  }
  if (phase !== run.phase) {
    run.phases[phase] ??= now;
    run.phase = phase;
  }
}

function rrPhaseText(run) {
  const model = run.model || "The reranker", device = rrDevice(run.device), source = RR_INPUTS[run.input];
  const pass = Math.min(run.variants.length, (run.pass || run.passes) || 1);
  switch (run.phase) {
    case "stopped": return ["The encoder does not answer", "It stopped or is restarting: the match goes on without the reranker if it does not come back."];
    case "unknown": return ["Matching and reranking", "This encoder reports no progress: it started before this version. Restart make debug-ai to see each step."];
    case "wait": return ["Waiting for the encoder", `It finishes an earlier request first${run.other?.task === "rerank" ? ` (${run.other.done} of ${run.other.total} papers)` : ""}: it works on one at a time.`];
    case "search": return [`Getting the candidates from ${source.name}`, "Their first 20 papers go to the reranker."];
    case "load": return ["Loading the reranker", `${model} goes from the disk into the memory of ${device}: once after the encoder starts, or after it ran another model.`];
    case "rerank": return [`Reranking: ${run.done} of ${run.total} papers done`, `${model} on ${device}.`];
    case "variants": return [`Scoring the paper without its history: ${pass} of ${run.variants.length}`, `Same focus event, without ${run.variants[pass - 1]?.label ?? "part of the history"}.`];
    default: return ["Sorting and returning the results", "The reranker is done; the matcher orders the papers by their score."];
  }
}

const RR_ORDER = ["search", "load", "rerank", "variants", "finish"];
function rrSteps(run, now) {
  const at = (phase) => ({ wait: run.main == null ? "rerank" : run.done < run.total ? "rerank" : "variants", stopped: "rerank", unknown: "rerank" })[phase] ?? phase;
  const current = run.phase === "end" ? RR_ORDER.length : RR_ORDER.indexOf(at(run.phase)), source = RR_INPUTS[run.input];
  const steps = [
    ["search", `Get the candidates from ${source.name}`],
    run.loads && ["load", "Load the reranker into memory"],
    ["rerank", `Rerank ${run.total ?? 20} papers`, run.total ? `${run.done} of ${run.total}` : ""],
    run.kind === "test" && run.variants.length && ["variants", `Score the paper without the whole history${run.variants.length > 1 ? `, then without each of the ${run.variants.length - 1} events the reranker read` : ""}`, `${run.passes} of ${run.variants.length}`],
    ["finish", "Sort and return the results"],
  ].filter(Boolean);
  return steps.map(([phase, label, count]) => {
    const index = RR_ORDER.indexOf(phase), state = index < current ? "done" : index === current ? "current" : "pending";
    const next = RR_ORDER.slice(index + 1).map((later) => run.phases[later]).find(Boolean);
    const took = state === "done" && run.phases[phase] && next ? rrClock((next - run.phases[phase]) / 1000) : "";
    // redrawn each second: the spinner of the current step goes on at the page clock, not from the top
    const turn = state === "current" && { style: `animation-delay: -${Math.round(now % 750)}ms` };
    return h("li", { class: state }, h("span", { class: "mark", "aria-hidden": "true", ...turn }), h("span", {}, label),
      h("span", { class: "meta" }, state === "current" ? count || "" : took));
  });
}

function rrDraw(run) {
  const now = performance.now(), el = run.el;
  // the bar: the papers and test passes done, of all; not before the reranker has counted one
  const done = run.done + run.passes, percent = Math.round((100 * done) / (run.total + run.variants.length));
  const known = done > 0;
  el.bar.classList.toggle("indeterminate", !known);
  if (known) el.fill.style.width = `${percent}%`;
  const [title, detail] = rrPhaseText(run);
  el.title.textContent = title;
  el.title.title = title;
  el.detail.textContent = detail;
  el.detail.title = detail;
  el.elapsed.textContent = `${rrClock((now - run.started) / 1000)} elapsed`;
  if (known) el.bar.setAttribute("aria-valuenow", percent);
  else el.bar.removeAttribute("aria-valuenow");
  el.bar.setAttribute("aria-valuetext", title);
  el.steps.replaceChildren(...rrSteps(run, now));
  if (run.shownPhase !== run.phase) el.live.textContent = `${title}. ${detail}`;
  run.shownPhase = run.phase;
}

function rrBusy(busy, run) {
  if (!busy) rrProgressStop();
  rrEmpty(busy);
  $(".rerank-main").setAttribute("aria-busy", String(busy));
  $("#rr-run").disabled = busy;
  $("#rr-run").textContent = busy && run?.kind === "match" ? "Matching …" : "Match";
  const test = $("#rr-test");
  if (test) {
    test.disabled = busy;
    if (busy && run?.kind === "test") test.textContent = "Testing …";
  }
}

// A match; with `explainDocument`, the same match plus that paper scored without its history.
async function rrRun(explainDocument) {
  const id = $("#rr-journey").value;
  if (!id || !rr.meta) return;
  const ai = rr.input === "ai_summary_rerank";
  // the temporal bonus is one of graph and keyword: the AI approach goes without it
  const tuning = ai ? undefined : rr.temporal();
  if (!ai && !tuning) return;
  const ticket = ++rr.ticket;
  // as on the Matcher screen: the AI approach reads the timeline, graph + keyword the graph
  const kind = rr.meta.graphs.includes(id) && !(ai && rr.meta.journeys.includes(id)) ? "graph" : "journey";
  const run = { ticket, id: crypto.randomUUID(), abort: new AbortController(), kind: explainDocument ? "test" : "match", input: rr.input, model: $("#rr-model").value, variants: explainDocument ? rrVariants() : [] };
  $("#rr-error").textContent = "";
  rr.failure = null;
  rrRenderNotice();
  rrBusy(true, run);
  try {
    await rrProgressStart(run);
    const patient = await api(`/api/match/journey?${queryString({ id, kind })}`);
    if (ticket !== rr.ticket) return; // another journey was chosen meanwhile
    if (explainDocument) run.variants = rrVariants(patient);
    // no summaries: this screen shows none, and Gemma would take minutes
    const request = { [kind]: patient, tuning, algorithm: run.input, limit: 10, summaries: false };
    if (explainDocument) request.explain_document = explainDocument;
    const body = { request, via: "direct", reranker: run.model || undefined, technique: (ai && $("#rr-encoder").value) || undefined, run: run.id };
    const result = await api("/api/match", { method: "POST", body: JSON.stringify(body), signal: run.abort.signal });
    if (ticket !== rr.ticket) return;
    await rrProgressDone(run);
    if (ticket !== rr.ticket) return;
    rr.result = result;
    rr.failure = null;
    rr.why = explainDocument ? rrStep("rerank.why") ?? null : null;
    if (!explainDocument) rr.selected = null;
    rrRender();
  } catch (error) {
    if (ticket === rr.ticket) { rr.failure = error.message; rrRenderNotice(); }
  } finally {
    if (ticket === rr.ticket) rrBusy(false);
    rrEncoderHint();
  }
}

// The candidates in the reranked order, or their source's when the reranker failed.
function rrRows() {
  const answer = rr.result?.answer, rerank = rrReranked();
  const ranks = new Map((rrStep("fusion")?.fused || []).map((hit) => [hit.documentId, hit.ranks]));
  const similarity = new Map((rrStep("semantic_hits") || []).map((hit) => [hit.documentId, hit.similarity]));
  const results = new Map((answer?.results || []).map((hit) => [hit.source_id, hit]));
  rr.limit = rerank?.limit ?? 10;
  const rows = rerank
    ? rerank.candidates.map((candidate, index) => ({ id: candidate.documentId, after: index + 1, before: candidate.before, score: candidate.score, title: candidate.title, text: candidate.text }))
    : (answer?.results || []).map((hit) => ({ id: hit.source_id, after: hit.rank, before: hit.rank, score: null, title: hit.title }));
  for (const row of rows) Object.assign(row, { ranks: ranks.get(row.id) || {}, similarity: similarity.get(row.id), result: results.get(row.id) });
  return rows;
}

// Before the first match the screen is empty: nothing runs until Match is pressed.
function rrEmpty(busy = false) {
  $("#rr-empty").hidden = busy || Boolean(rr.result);
  $("#rerank-view .table-wrap").hidden = !rr.result;
}

function rrRender() {
  const result = rr.result, answer = result?.answer, rerank = rrReranked();
  const rows = rr.rows = rrRows(), limit = rr.limit;
  const count = (move) => rows.filter((row) => rrMove(row, limit) === move).length;
  $("#rr-stats").replaceChildren(...(result ? [
    card("Focus event", answer?.focus_event_id ?? "–", answer ? "" : "muted"),
    card("Reranker", rerank?.model ?? "–", rerank ? "" : "muted"),
    card("Candidates scored", rerank ? rerank.candidates.length : "–", rerank ? "" : "muted"),
    card("Took, incl. starting the matcher", `${result.seconds.toFixed(2)} s`, "muted"),
  ] : []).filter(Boolean));
  rrRenderNotice();
  if (!rows.some((row) => row.id === rr.selected)) rr.selected = rows.find((row) => rrMove(row, limit) === "in")?.id ?? rows[0]?.id ?? null;
  rrEmpty();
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

// ── The notice above the results: what failed, what it means for the list, what to do ─────────
const rrCode = (text) => h("code", {}, text);

// What to do about a reranker that took too long, by the device the encoder runs on.
function rrSlowFix() {
  const device = rr.encoder?.device;
  if (device === "cpu") return ["The encoder runs on the processor (cpu), where this reranker needs minutes per paper. Restart ", rrCode("make debug-ai"), ": on a Mac it now takes the GPU (mps), or set ", rrCode("SEMANTIC_DEVICE=mps"), "."];
  return [`The encoder runs on ${rrDevice(device)}. Another request may have held it, such as an index run or an earlier match: press Match again once it is free. A pass that needs longer than allowed needs a larger `, rrCode("RERANK_TIMEOUT"), " in debug/matching.py."];
}

function rrNoticeContent() {
  const answer = rr.result?.answer, failure = rrStep("rerank")?.error;
  const list = ` keeps the order of ${rrSource().name}: no paper was scored or moved.`;
  if (rr.failure) {
    return { tone: "bad", title: "The match failed", what: rr.failure, list: rr.result ? " is still that of the previous match." : null,
      fix: /did not answer within/.test(rr.failure) ? rrSlowFix() : null };
  }
  if (rr.result?.error) return { tone: "bad", title: `The request was refused (${rr.result.error.code})`, what: rr.result.error.message };
  if (!answer?.degraded) return null;
  // what else failed, such as the graph search, in the words of degraded_reason
  const others = (answer.degraded_reason || "").split(/(?<=\.)\s+/).filter((reason) => reason && !reason.startsWith("The reranker"));
  const also = others.length ? `Also: ${others.join(" ")}` : null;
  if (!failure) return { tone: "warn", title: "Part of the search failed", what: answer.degraded_reason };
  const message = failure.message || "";
  const base = { tone: "warn", list, what: message, detail: also };
  switch (failure.kind) {
    case "unreachable":
      if (/closed the connection/.test(message)) {
        return { ...base, title: "The reranker stopped while it worked", fix: ["See the encoder's output under Index › AI or in the terminal of ", rrCode("make debug-ai"), ": it may have run out of memory."] };
      }
      return { ...base, title: "The reranker is not running", what: message.replace(/: the reranker is not running$/, ", where the matcher looks for the encoder (SEMANTIC_URL)."), fix: ["Start the encoder under Index › AI, or run ", rrCode("make debug-ai"), ", then press Match again."] };
    case "timeout":
      return { ...base, title: "The reranker took too long", what: `It did not finish one pass within ${rrClock(failure.timeoutMs / 1000)}.`, fix: rrSlowFix() };
    case "http": {
      const reason = message.replace(/^.*?answered HTTP \d+:?\s*/, "");
      const fix = /not downloaded/i.test(reason) ? ["Download it with ", rrCode(`RERANK_MODEL=${rrStep("rerank")?.model || "qwen-4b"} uv run scripts/semantic.py --download`), ", then press Match again."]
        : failure.status === 400 ? ["The encoder refused the request: it runs other code than the matcher. Restart ", rrCode("make debug-ai"), "."]
          : ["See the encoder's output under Index › AI or in the terminal of ", rrCode("make debug-ai"), "."];
      return { ...base, title: `The reranker failed (HTTP ${failure.status})`, what: reason || message, fix };
    }
    case "invalid":
      return { ...base, title: "The reranker's answer was invalid", fix: ["Restart the encoder: it may run another version than the matcher."] };
    default:
      return { ...base, title: "The reranker failed" };
  }
}

function rrRenderNotice() {
  const box = $("#rr-notice"), notice = rrNoticeContent();
  box.hidden = !notice;
  if (!notice) { box.replaceChildren(); return; }
  box.className = `notice rr-notice ${notice.tone}`;
  box.setAttribute("role", "alert");
  box.replaceChildren(
    h("span", { class: "rr-notice-icon", "aria-hidden": "true" }, "!"),
    h("div", {},
      h("h3", {}, notice.title),
      notice.what && h("p", {}, notice.what),
      notice.list && h("p", {}, h("b", {}, "The list below"), notice.list),
      notice.fix && h("p", {}, h("b", {}, "What to do: "), notice.fix),
      notice.detail && h("p", { class: "rr-notice-detail" }, notice.detail)));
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

// Slopegraph: each candidate's rank before (left) and after reranking (right), with its score.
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
    sv("text", { class: "head", x: 30, y: 13 }, rrSource().title),
    sv("text", { class: "head", x: x1 + 18, y: 13 }, "Reranked, with the reranker's score"),
    sv("line", { class: "cut", x1: 0, y1: cut, x2: width, y2: cut }),
    ...items);
}

function rrRenderTable(rows, limit, reranked) {
  const source = rrSource();
  const head = [
    h("th", { class: "num" }, "#"),
    reranked && h("th", { title: `How far the reranker moved the paper from its rank in ${source.name}` }, "Move"),
    reranked && h("th", { title: "The reranker's probability that the paper fits the journey; the list is in its order" }, "Reranker score"),
    h("th", { class: "num", title: `The rank ${source.name} gave the paper, before reranking` }, "Before"),
    ...source.parts.map((part) => h("th", { class: "num", title: part.tip }, part.head)),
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
    ...rrSource().parts.map((part) => h("td", { class: "num" }, part.value(row))),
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

// One candidate stands out in the chart and the table at once; with an event, its numbers follow in the
// tooltip once the pointer rests for half a second, so a quick pass over the chart does not flicker.
function rrHover(id, event) {
  const svg = $("#rr-slope");
  svg.classList.toggle("focusing", Boolean(id));
  for (const item of svg.querySelectorAll(".rr-item")) item.classList.toggle("on", item.dataset.id === id);
  for (const tr of $("#rr-results").querySelectorAll("tr[data-id]")) tr.classList.toggle("hover", tr.dataset.id === id);
  clearTimeout(rr.tipTimer);
  const tip = $("#tip"), row = rr.rows.find((candidate) => candidate.id === id);
  if (!row || !event || row.score == null) { tip.style.display = "none"; return; }
  const source = rrSource(), parts = source.parts.map((part) => `${part.figure} ${part.value(row)}`).join(", ");
  // read now: the event is gone when the timer fires
  const box = event.type === "focus" ? event.currentTarget.getBoundingClientRect() : null;
  const x = box ? box.left + box.width / 2 : event.clientX, y = box ? box.bottom : event.clientY;
  const show = () => {
    tip.textContent = `${row.score.toFixed(2)} reranker score\n#${row.before} in ${source.name}, #${row.after} reranked\n${parts}\n${row.title || row.id}`;
    tip.style.display = "block";
    tip.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - tip.offsetWidth - 8))}px`;
    tip.style.top = `${Math.max(8, Math.min(y + 14, innerHeight - tip.offsetHeight - 8))}px`;
  };
  // once shown, it follows the pointer
  if (tip.style.display === "block") show(); else rr.tipTimer = setTimeout(show, 500);
}

function rrRenderWhy(rows, rerank) {
  const row = rows.find((candidate) => candidate.id === rr.selected), panel = $("#rr-why");
  panel.hidden = !row;
  if (!row) return;
  const why = rr.why?.documentId === row.id ? rr.why : null;
  const history = rrStep("journey")?.context?.length ?? 0;
  const figure = (value, label) => h("div", {}, h("b", {}, value), h("span", {}, label));
  panel.replaceChildren(
    h("div", { class: "rr-why-head" },
      h("h3", {}, "Why this score"),
      h("a", { class: "rr-why-title", href: row.result?.url || urlFor(row.id), target: "_blank", rel: "noopener" }, row.title || row.id),
      h("div", { class: "rr-figures" },
        figure(row.score.toFixed(2), "reranker score"),
        figure(`${row.before} → ${row.after}`, "rank before → after"),
        ...rrSource().parts.map((part) => figure(part.value(row), part.figure)))),
    h("div", { class: "rr-why-body" },
      rrWhyTest(row, why, history),
      h("div", { class: "rr-read" },
        h("h4", {}, "What the reranker read"),
        h("p", { class: "muted small" }, `An instruction, then the journey and the paper, each cut to its first 512 tokens (about 2,000 characters).${rerank.read && history ? ` Of this journey that is the focus event and ${rerank.read.length} of its ${plural(history, "history event")}.` : ""}`),
        h("details", {}, h("summary", {}, rerank.queryEnd == null ? "Journey" : "Journey, as far as it was read"), h("pre", {}, rerank.query.slice(0, rerank.queryEnd ?? undefined))),
        h("details", {}, h("summary", {}, "Paper: title, abstract, subjects"), h("pre", {}, row.text || "–")))));
}

// Occlusion: the score drop without a part of the history is what that part adds.
function rrWhyTest(row, why, history) {
  const parts = [h("h4", {}, "What the history adds")];
  if (!why) parts.push(h("p", { class: "muted small" }, "Scores this paper again for the same focus event: once without the whole history, then once without each history event that the reranker read. Where the score drops, that part of the history raised it."));
  else if (why.error) parts.push(h("div", { class: "notice" }, why.error));
  else if (!why.variants.length) parts.push(h("p", { class: "muted small" }, history ? "The reranker read none of the history: the focus event fills its 512 tokens, so there is nothing to leave out." : "The journey has no history before the focus event, so there is nothing to leave out."));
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
// The card sits over the results in the grid cell of main, not inside main, which scrolls.
$("#rerank-view").append($("#rr-progress"));
$("#rr-run").addEventListener("click", () => rrRun());
$("#rr-empty-run").addEventListener("click", () => rrRun());
// Another journey, source or encoder: the results go, and a running match stops.
function rrReset() {
  if (rr.run) rrEnd(rr.run);
  rr.ticket++;
  rr.result = null; rr.why = null; rr.failure = null;
  rrBusy(false);
  rrRender();
}

// The source of the candidates, and the encoder only the AI approach needs.
function rrRenderInput() {
  for (const button of document.querySelectorAll("#rr-input button")) {
    button.classList.toggle("active", button.dataset.value === rr.input);
    button.setAttribute("aria-pressed", String(button.dataset.value === rr.input));
  }
  $("#rr-encoder-field").hidden = rr.input !== "ai_summary_rerank";
  if ($("#rr-temporal")) $("#rr-temporal").hidden = rr.input === "ai_summary_rerank";
  $("#rr-empty-source").textContent = `${rrSource().title} finds the first 20 papers for the journey.`;
}

$("#rr-journey").addEventListener("change", rrReset);
$("#rr-encoder").addEventListener("change", rrReset);
$("#rr-input").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button || button.dataset.value === rr.input) return;
  rr.input = button.dataset.value;
  rrRenderInput();
  rrReset();
});
