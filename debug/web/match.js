"use strict";
// ── Matcher screen: match_journey for a journey, with the steps of the match ───
// The arguments of match_journey besides the journey, until the text box holds others: the
// defaults of the contract, written out so that they can be changed.
const MT_DEFAULTS = { algorithm: "keyword", limit: 10 };
const mt = {
  meta: null, args: null, dates: [], asOf: null, request: null, via: null, result: null,
  model: null, tuning: {}, settings: "", tab: "results", client: false, switching: null, switchTimer: 0, cache: new Map(), sources: new Map(), ticket: 0, loadTicket: 0, timer: 0,
};

// The data of a step of the match shown, e.g. "terms"; undefined through the MCP server.
const mtStep = (name) => mt.result?.steps?.find((entry) => entry.step === name)?.data;
const mtSetting = (name) => mtStep("settings")?.find((setting) => setting.name === name)?.value;

// What the three local matching screens start from. A server that was started before this page's
// code answers without the temporal weight.
async function matchMeta() {
  const meta = await api("/api/match/meta");
  if (meta.temporal_weight == null) throw new Error(OUTDATED_SERVER);
  return meta;
}

// The temporal bonus of keyword and graph for a local match: off, or a weight. Shared by the three
// local matching screens; each keeps its own. `configured` is the server's TEMPORAL_WEIGHT.
function temporalControls(prefix, configured) {
  const on = Number(configured) > 0;
  const enabled = h("input", { type: "checkbox", class: "switch", role: "switch", checked: on });
  // without a weight of the server: 0.2, the one the bonus was measured with (#77)
  const weight = h("input", { type: "number", min: 0, max: 1, step: "any", required: true, value: on ? configured : 0.2 });
  const field = h("label", { class: "field" }, "Weight (0–1)", weight);
  const update = () => { weight.disabled = !enabled.checked; };
  enabled.onchange = update;
  update();
  const box = h("section", { class: "extension", id: prefix + "-temporal" },
    h("label", { class: "switch-row" }, h("span", {}, "Temporal bonus", h("small", {}, "Favor recent events in local matches")), enabled),
    h("div", { class: "extension-body" }, field));
  $("#" + prefix + "-journey").after(box);
  return () => {
    if (!enabled.checked) return { recencyWeight: 0 };
    return weight.reportValidity() ? { recencyWeight: weight.valueAsNumber } : null;
  };
}

async function mtShow() {
  mtSwitchTab(mt.tab);
  mtSetClient(mt.client);
  try {
    const first = !mt.meta;
    mt.meta = await matchMeta();
    if (mt.meta.summary_threshold == null) {
      throw new Error("This debug server predates Gemma summaries. Open the URL printed by the latest make debug-ai command.");
    }
    if (first) {
      mt.temporal = temporalControls("mt", mt.meta.temporal_weight);
      $("#mt-summary-threshold").value = mt.meta.summary_threshold;
      $("#mt-journey").replaceChildren(
        ...[...new Set([...mt.meta.journeys, ...mt.meta.graphs])].map((id) => h("option", { value: id }, id === "demo" ? "demo-1 (timeline example)" : id)),
        h("option", { value: "", disabled: true }, "Edited or opened"));
      await mtLoadJourney(mt.meta.journeys[0]);
    }
  } catch (error) {
    $("#mt-error").textContent = error.message;
  }
  mtRenderSide();
}

function mtRenderSide() {
  const mcp = mt.meta?.mcp;
  $("#mt-mcp-state").textContent = mcp ? `${mcp.url}: ${mcp.running ? "running" : "not running, start it with make start"}` : "";
  const viaMcp = $("#mt-mcp").checked;
  const provider = mt.meta?.summary_provider;
  $("#mt-summary-threshold").disabled = viaMcp || provider === "none";
  const summary = mt.meta?.summary;
  if (provider === "none") {
    $("#mt-summary-state").textContent = "No summaries: SUMMARY_PROVIDER=none, results keep their abstracts";
  } else if (provider === "gemini") {
    $("#mt-summary-state").textContent = "Summaries by the Gemini API";
  } else {
    $("#mt-summary-state").textContent = summary?.loaded && summary.model && summary.device
      ? `Gemma ready · ${summary.model} · ${summary.device}`
      : "Gemma readiness unconfirmed. Use the URL from the latest make debug-ai command.";
  }
  for (const input of document.querySelectorAll("#mt-tuning input")) input.disabled = viaMcp;
  if (!viaMcp && mt.meta?.missing) $("#mt-error").textContent = mt.meta.missing;
}

async function mtLoadJourney(id, asOf) {
  const picker = $("#mt-journey");
  picker.value = id;
  picker.dataset.loaded = "";
  clearTimeout(mt.timer);
  const ticket = ++mt.loadTicket;
  const graph = mt.meta.graphs.includes(id) && (mtAlgorithm() === "graph" || !mt.meta.journeys.includes(id));
  const name = picker.selectedOptions[0]?.textContent || id;
  mtSwitch(`Loading the ${graph ? "graph" : "journey"} of ${name} …`, true);
  try {
    const patient = await api(`/api/match/journey?${queryString({ id, kind: graph ? "graph" : "journey" })}`);
    if (ticket !== mt.loadTicket || picker.value !== id) return;
    picker.dataset.loaded = id;
    mtSwitch(`Matching the ${graph ? "graph" : "journey"} of ${name} …`);
    mtSetJourney(asOf ? { ...patient, as_of: asOf } : patient);
  } catch (error) {
    if (ticket === mt.loadTicket && picker.value === id) {
      picker.value = "";
      mtFailed(error.message);
    }
  }
}

// Puts a journey into the arguments and keeps their other fields.
function mtSetJourney(journey) {
  const { journey: _, graph: __, ...others } = mt.args || MT_DEFAULTS; // a request has a journey or a graph
  const input = Array.isArray(journey?.nodes) && Array.isArray(journey?.edges) ? { graph: journey } : { journey };
  $("#mt-json").value = JSON.stringify({ ...input, ...others }, null, 2);
  if (mtParse()) mtRun(true);
  else mtFailed("The journey is no valid JSON object");
}

// Daily events from a graph, matching mcp-server/src/graph.ts, for the timeline and as-of slider.
function mtEvents(args) {
  if (Array.isArray(args?.journey?.events)) return args.journey.events.filter((event) => event && typeof event === "object");
  const graph = args?.graph;
  if (!Array.isArray(graph?.nodes) || !Array.isArray(graph?.edges)) return [];
  const byUuid = new Map(graph.nodes.filter((node) => node?.uuid).map((node) => [node.uuid, node]));
  const days = new Map();
  for (const edge of graph.edges) {
    const date = typeof edge?.valid_at === "string" ? edge.valid_at.slice(0, 10) : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const ends = [byUuid.get(edge.source_node_uuid), byUuid.get(edge.target_node_uuid)].filter(Boolean);
    if (ends.some((node) => Array.isArray(node.labels) && node.labels.includes("Provider"))) continue;
    for (const node of ends) {
      if (Array.isArray(node.labels) && node.labels.includes("Patient")) continue;
      const names = days.get(date) ?? new Set();
      if (node.name) names.add(node.name);
      days.set(date, names);
    }
  }
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, names]) => ({
    id: date, type: "facts", label: [...names].sort().join(", "), date,
  }));
}

// Reads the arguments from the text box; the server checks them against the contract.
function mtParse() {
  let args;
  try {
    args = JSON.parse($("#mt-json").value);
  } catch (error) {
    $("#mt-json-error").textContent = `Not JSON: ${error.message}`;
    return false;
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    $("#mt-json-error").textContent = "Not a JSON object: the arguments of match_journey look like {\"journey\": {…}, \"limit\": 10}";
    return false;
  }
  $("#mt-json-error").textContent = "";
  mt.args = args;
  mtRenderAlgorithm();
  const events = mtEvents(args);
  mt.dates = [...new Set(events.map((event) => event?.date).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)))].sort();
  // The focus is the latest event up to as_of; without as_of, the latest of all.
  const asOf = args.journey?.as_of ?? args.graph?.as_of;
  mt.asOf = (typeof asOf === "string" ? mt.dates.filter((date) => date <= asOf) : mt.dates).at(-1) ?? null;
  const slider = $("#mt-asof");
  slider.max = Math.max(0, mt.dates.length - 1);
  slider.disabled = mt.dates.length < 2;
  mtShowAsOf();
  return true;
}

function mtShowAsOf() {
  $("#mt-asof").value = Math.max(0, mt.dates.indexOf(mt.asOf));
  const asOf = mt.args?.journey?.as_of ?? mt.args?.graph?.as_of;
  $("#mt-asof-date").textContent = typeof asOf === "string" ? asOf : mt.asOf || "–";
  const ahead = mtEvents(mt.args).filter((event) => mt.asOf && event?.date > mt.asOf).length;
  const where = mt.asOf ? `date ${mt.dates.indexOf(mt.asOf) + 1} of ${mt.dates.length}` : "before the first event";
  $("#mt-asof-note").textContent = mt.dates.length > 1 ? `${typeof asOf === "string" ? "" : "the latest event is the focus; "}${where}${ahead ? `, ${plural(ahead, "later event")} left out` : ""}; drag, or click an event` : "";
  mtRenderTimeline();
}

// Cuts the journey or graph at `date`: writes it to journey.as_of or graph.as_of.
function mtSetAsOf(date) {
  const field = mt.args?.graph ? "graph" : "journey";
  const target = mt.args?.[field];
  if (!target || !mt.dates.includes(date) || date === target.as_of) return;
  const { as_of: _, ...rest } = target;
  mt.args = { ...mt.args, [field]: { as_of: date, ...rest } };
  $("#mt-json").value = JSON.stringify(mt.args, null, 2);
  mt.asOf = date;
  mtShowAsOf();
  clearTimeout(mt.timer);
  mt.timer = setTimeout(() => mtRun(false), 150);
}

// The arguments as they are, plus other ranking constants, which only this screen takes.
const mtAlgorithm = () => mt.args?.algorithm ?? "keyword";

function mtRequest() {
  // as they are: the MCP server ranks with its own constants, and the AI approach has none
  if ($("#mt-mcp").checked || mtAlgorithm().startsWith("ai_summary")) return mt.args;
  const temporal = mt.temporal();
  if (!temporal) return null;
  if (mtAlgorithm() !== "keyword") return { ...mt.args, tuning: temporal };
  const tuning = { ...mt.tuning, ...temporal };
  if ($("#mt-proximity").checked) {
    for (const input of document.querySelectorAll("#mt-proximity-fields input")) tuning[input.dataset.name] = Number(input.value);
  }
  return { ...mt.args, tuning };
}

// What the match does not say itself: how many documents hold each term, and the titles.
async function mtEnrich(result) {
  const terms = result.steps?.find((entry) => entry.step === "terms")?.data;
  const candidates = result.steps?.find((entry) => entry.step === "candidates")?.data || [];
  const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body) }).catch(() => null);
  const [found, titles] = await Promise.all([
    terms && terms.focus.length + terms.context.length ? post("/api/index/terms", { terms: [...new Set([...terms.focus, ...terms.context])] }) : null,
    candidates.length ? post("/api/db/titles", { ids: candidates.map((candidate) => candidate.id) }) : null,
  ]);
  result.found = found;
  result.titles = Object.fromEntries((titles?.rows || []).map((row) => [row.id, row]));
}

function mtBusy(busy) {
  $(".match-main").setAttribute("aria-busy", String(busy));
  $("#mt-run").disabled = busy;
  $("#mt-run").textContent = busy ? "Matching …" : "Match";
}

// Another patient: from the pick until their match is drawn, one note stands where the results go,
// instead of the numbers and results of the patient before; their timeline fades until the new
// one is loaded. All of this only after 200 ms, so a quick switch shows none of it.
function mtSwitch(text, loadingJourney = false) {
  const main = $(".match-main");
  main.classList.toggle("journey-loading", loadingJourney);
  $("#mt-loading").replaceChildren(loadingNote(text));
  $("#mt-error").textContent = "";
  if (mt.switching) return;
  mt.switching = true;
  mtBusy(true);
  clearTimeout(mt.switchTimer);
  mt.switchTimer = setTimeout(() => { if (mt.switching) main.classList.add("switching"); }, 200);
}

function mtSwitchEnd() {
  clearTimeout(mt.switchTimer);
  mt.switching = null;
  $(".match-main").classList.remove("switching", "journey-loading");
}

// A failed request: during a switch the note becomes the error, as the results shown before
// belong to another patient; else the error stands in the controls above the last result.
function mtFailed(message) {
  mtBusy(false);
  if (mt.switching) {
    clearTimeout(mt.switchTimer);
    mt.switching = null;
    $(".match-main").classList.remove("journey-loading");
    $(".match-main").classList.add("switching");
    $("#mt-loading").replaceChildren(h("div", { class: "notice" }, message));
    $("#mt-error").textContent = message;
    return;
  }
  $("#mt-error").textContent = mt.result ? `${message} (showing the previous result)` : message;
}

// `fresh`: ask the matcher again, e.g. after its code or the index changed; else an answer
// seen for the same request is shown again, which keeps the as-of slider quick.
async function mtRun(fresh) {
  if (!mt.args) return;
  const via = $("#mt-mcp").checked ? "mcp" : "direct";
  const request = mtRequest();
  if (!request) return;
  // The model of the AI algorithm is no argument of match_journey: the MCP server has its own.
  const technique = via === "direct" && mtAlgorithm() === "ai_summary" ? mt.model : undefined;
  const useThreshold = via === "direct" && mt.meta?.summary_provider !== "none";
  const thresholdInput = $("#mt-summary-threshold");
  if (useThreshold && !thresholdInput.reportValidity()) return;
  const summary_threshold = useThreshold ? Number(thresholdInput.value) : undefined;
  const key = JSON.stringify([via, request, technique, summary_threshold]);
  const ticket = ++mt.ticket;
  if (fresh) { mt.cache.clear(); mt.sources.clear(); }
  $("#mt-error").textContent = "";
  // The matcher would answer an out-of-range constant only with a failed search.
  const invalid = via === "direct" && mtAlgorithm() === "keyword" && [...document.querySelectorAll("#mt-tuning input")].find((input) => !input.checkValidity());
  if (invalid) {
    mtFailed(`${invalid.dataset.name} must be ${invalid.step === "1" ? "a whole number" : "a number"} from ${invalid.min} to ${invalid.max}`);
    return;
  }
  let result = mt.cache.get(key);
  if (!result) {
    // After a failed switch its error stands where the results go: a new attempt shows the note again.
    if (!mt.switching && $(".match-main").classList.contains("switching")) mtSwitch("Matching …");
    mtBusy(true);
    // The answer, then what it does not say itself: the spinner stays until both are here.
    const work = (async () => {
      const answer = await api("/api/match", { method: "POST", body: JSON.stringify({ request, via, technique, summary_threshold }) });
      if (ticket === mt.ticket) await mtEnrich(answer);
      return answer;
    })();
    try {
      result = await busyButton($("#mt-run"), mt.switching ? work : busyArea($("#match-view .content"), work));
      if (ticket !== mt.ticket) return;
      mt.cache.set(key, result);
    } catch (error) {
      if (ticket === mt.ticket) mtFailed(error.message);
      return;
    }
  }
  mt.request = request;
  mt.via = via;
  mt.result = result;
  mtRender();
  mtSwitchEnd();
  mtBusy(false);
}

function mtRender() {
  dbCloseDetail();
  mtRenderStats();
  mtRenderTimeline();
  mtRenderTerms();
  mtRenderTuning();
  mtRenderNotice();
  mtRenderResults();
  mtRenderRankings();
  mtRenderRaw();
  mtRenderClient();
  mtRenderPending();
}

// AI needs its index: until then match_journey answers NOT_AVAILABLE for it, which shows here
// with what the approach needs.
const MT_PLANNED = {
  ai_summary: {
    name: "AI approach",
    text: "Start the encoder under Index › AI and build the index there, or run make index-ai.",
    doc: "research/ai-based-matching.md",
  },
};

// The algorithm, and under AI the model it matches with.
function mtRenderAlgorithm() {
  const algorithm = mtAlgorithm(), viaMcp = $("#mt-mcp").checked;
  for (const button of document.querySelectorAll("#mt-algorithm button")) button.classList.toggle("active", button.dataset.value === algorithm);
  $("#mt-model-field").hidden = algorithm !== "ai_summary";
  // Keyword and graph apply the temporal bonus, the AI approach does not; the MCP server has its own weight.
  if ($("#mt-temporal")) $("#mt-temporal").hidden = viaMcp || algorithm.startsWith("ai_summary");
  for (const button of document.querySelectorAll("#mt-model button")) {
    button.classList.toggle("active", !viaMcp && button.dataset.value === mt.model);
    button.disabled = viaMcp;
  }
  $("#mt-model-note").textContent = viaMcp ? "The MCP server uses the model it was started with." : "";
}

function mtRenderPending() {
  const algorithm = mt.request?.algorithm ?? "keyword";
  const planned = mt.result?.error?.code === "NOT_AVAILABLE" ? MT_PLANNED[algorithm] ?? { name: algorithm, text: null, doc: null } : null;
  $(".match-main").classList.toggle("pending", Boolean(planned));
  $("#mt-pending").hidden = !planned;
  if (!planned) return;
  $("#mt-pending").replaceChildren(h("div", { class: "mt-pending-card" },
    h("h3", {}, planned.name, h("span", { class: "pill plain" }, "unavailable")),
    h("p", { class: "muted" }, mt.result.error.message),
    planned.text ? h("p", {}, planned.text) : null,
    planned.doc ? h("small", { class: "muted mono" }, planned.doc) : null));
}

for (const button of document.querySelectorAll("#mt-algorithm button")) button.addEventListener("click", () => {
  const picker = $("#mt-journey");
  if (!mt.args || (!picker.value && !mtParse()) || mtAlgorithm() === button.dataset.value) return;
  clearTimeout(mt.timer);
  const previous = mtAlgorithm(), algorithm = button.dataset.value;
  mt.args = { ...mt.args, algorithm };
  $("#mt-json").value = JSON.stringify(mt.args, null, 2);
  mtRenderAlgorithm();
  const selected = picker.value;
  if (selected && (previous === "graph" || algorithm === "graph")) {
    const id = selected === "demo" && algorithm === "graph" ? mt.meta.graphs[0] ?? selected : selected;
    const asOf = id === picker.dataset.loaded ? (mt.args.graph ?? mt.args.journey)?.as_of : undefined;
    mtLoadJourney(id, asOf);
    return;
  }
  mtRun(false);
});
// One button per model of the catalog, made by aiRenderChoices once the server named them.
$("#mt-model").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button || !mt.args || mt.model === button.dataset.value) return;
  mt.model = button.dataset.value;
  mtRenderAlgorithm();
  mtRun(false);
});

function mtRenderStats() {
  const box = $("#mt-stats");
  const result = mt.result;
  if (!result) { box.replaceChildren(card("Focus event", "–", "muted"), card("Results", "–", "muted")); return; }
  const answer = result.answer;
  const terms = mtStep("terms"), rankings = mtStep("rankings"), candidates = mtStep("candidates"), query = mtStep("query");
  const dropped = candidates?.filter((candidate) => candidate.score == null).length;
  box.replaceChildren(...[
    card("Focus event", answer?.focus_event_id ?? "–", answer ? "" : "muted"),
    terms && card("Search terms: focus + context", `${terms.focus.length + (terms.generic?.length ?? 0)} + ${terms.context.length}`),
    rankings && card("Candidates: metadata + full text", `${rankings.metadata.length} + ${rankings.fullTexts.length}`),
    candidates && card("Candidates without a medical term, dropped", dropped, dropped ? "" : "muted"),
    query && card("Diagnosis IDs for retrieval", Object.keys(query.diagnoses).length, Object.keys(query.diagnoses).length ? "" : "muted"),
    query && card("Patient concepts: focus + other", `${query.concepts.filter((concept) => concept.focus).length} + ${query.concepts.filter((concept) => !concept.focus).length}`),
    query && card("Disease state", query.stage.states.join(", ").replaceAll("_", " ") || "–", query.stage.states.length ? "" : "muted"),
    mtStep("semantic") && card(`Model: ${mtStep("semantic").repository}`, aiName(mtStep("semantic").model)),
    mtStep("semantic") && card("Encode / search", `${Math.round(mtStep("semantic").encoder_ms)} / ${Math.round(mtStep("semantic").search_ms)} ms`),
    card(answer?.degraded ? "Results (degraded)" : "Results", answer ? answer.results.length : "–", answer?.degraded || result.error ? "bad" : ""),
    card(result.steps?.length ? "Took, incl. starting the matcher" : "Took", `${result.seconds.toFixed(2)} s`, "muted"),
  ].filter(Boolean));
  $("#mt-count").textContent = answer ? answer.results.length : 0;
}

function mtRenderTimeline() {
  const box = $("#mt-timeline");
  const events = mtEvents(mt.args);
  if (!events.length) { box.replaceChildren(h("div", { class: "empty" }, mt.args?.graph ? "The graph has no dated medical facts." : "The journey has no events.")); return; }
  // Focus and context are the matcher's; they show once its answer for this journey is here.
  const current = mt.request?.journey === mt.args?.journey && mt.request?.graph === mt.args?.graph ? mt.result : null;
  const focus = current?.answer?.focus_event_id;
  const context = new Set(current?.steps?.find((entry) => entry.step === "journey")?.data.context || []);
  const date = (event) => String(event.date || "");
  const sorted = [...events].sort((a, b) => date(a) < date(b) ? -1 : date(a) > date(b) ? 1 : 0);
  box.replaceChildren(...sorted.map((event) => {
    const role = mt.asOf && date(event) > mt.asOf ? "future" : event.id === focus ? "focus" : context.has(event.id) ? "context" : "";
    const says = { future: "after the as-of date: left out", focus: "the focus: the event that is matched", context: "context: an older event that still counts" }[role] || "";
    return h("button", { type: "button", class: `ev ${role}`, title: `${event.label || ""}${says ? `\n${says}` : ""}\nClick: cut the journey at ${date(event)}`, onclick: () => mtSetAsOf(date(event)) },
      h("span", { class: "when" }, date(event) || "no date"),
      h("span", { class: "dot" }),
      h("span", { class: "label" }, event.label || ""),
      h("span", { class: "what" }, [role ? { focus: "Focus", context: "Context", future: "Later" }[role] : null, event.id, event.type].filter(Boolean).join(", ")));
  }));
  const shown = box.querySelector(".ev.focus") || [...box.querySelectorAll(".ev:not(.future)")].at(-1);
  if (shown) box.scrollLeft = Math.max(0, shown.offsetLeft - box.offsetLeft - box.clientWidth / 2 + shown.offsetWidth / 2);
}

function mtRenderTerms() {
  const box = $("#mt-terms");
  const terms = mtStep("terms");
  $("#mt-term-details").hidden = !terms;
  if (!terms) return;
  const found = new Map((mt.result.found?.terms || []).map((term) => [term.term, term]));
  const totals = mt.result.found?.totals;
  const generic = terms.generic || [];
  const [focusEvent, ...older] = terms.events;
  const searchedTerm = searchedAs(terms);
  // How many older events name a term: what picks and orders the context terms.
  const named = (term) => older.filter((event) => event.words.some((word) => searchedTerm(word.term) === term)).length;
  const chip = (term, note) => {
    const count = found.get(term);
    if (!count) return h("span", { class: "term", title: note }, term);
    const nothing = count.stop_words || count.metadata + count.full_text === 0;
    const common = totals && count.metadata > totals.metadata / 2;
    const says = count.stop_words ? "Only English stop words: stored, but not searched, so this term finds nothing."
      : `In ${count.metadata} of ${totals.metadata} metadata texts and ${count.full_text} of ${totals.full_text} full texts.${nothing ? " It finds nothing." : common ? " In more than half of the documents: it hardly tells them apart." : ""}`;
    return h("span", { class: `term${nothing ? " none" : common ? " common" : ""}`, title: [note, says].filter(Boolean).join("\n") }, term,
      h("small", {}, nothing ? "∅" : [common ? "⚠ " : "", h("i", { class: "sq m" }), count.metadata, h("i", { class: "sq f" }), count.full_text]));
  };
  const row = (label, note, title, chips) => h("div", { class: "term-row" },
    h("span", { class: "row-label", title }, label, h("small", {}, note)),
    h("div", { class: "chips" }, chips.length ? chips : h("span", { class: "muted" }, "none")));
  const journey = new Map((mt.args?.journey?.events || []).map((event) => [event?.id, event]));
  const role = (term, isFocus) => terms.focus.includes(term) ? "In the query as a focus term"
    : isFocus && generic.includes(term) ? "In the query once: a generic term"
    : terms.context.includes(term) ? "In the query as a context term"
    : isFocus ? "Not in the query" : `Not in the query: generic, or not among the ${terms.context.length} context terms that the most older events name`;
  // One event: its label, the terms its words became (each once), and the words left out.
  const event = ({ id, words }) => {
    const source = journey.get(id) || {};
    const isFocus = id === focusEvent.id;
    const pairs = new Map(), skipped = new Set(), negated = new Set();
    for (const { word, term, negated: left } of words) {
      if (term == null) (left ? negated : skipped).add(word);
      else pairs.set(`${word}→${term}`, { word, term });
    }
    const termChip = ({ word, term }) => {
      const searched = searchedTerm(term);
      const inQuery = terms.focus.includes(searched) || terms.context.includes(searched) || (isFocus && generic.includes(searched));
      const how = searched !== term ? `Searched as ${searched}, the health problem or medicine it names`
        : word === term ? "Searched as it is: neither the term lists nor the German MeSH translates it" : "Translated by german-terms.json, medical-synonyms.json or the German MeSH";
      return h("span", { class: `term${inQuery ? "" : " unused"}`, title: `${how}\n${role(searched, isFocus)}` }, word, word === searched ? null : h("small", {}, `→ ${searched}`));
    };
    const left = [
      skipped.size && `Skipped: ${[...skipped].join(" ")}`,
      negated.size && `Negated, left out: ${[...negated].join(" ")}`,
    ].filter(Boolean).join("; ");
    return h("div", { class: `ev-terms${isFocus ? " focus" : ""}` },
      h("div", { class: "head", title: "Terms come from the label, the text parameters and the names of true flags" },
        h("b", {}, id), [isFocus ? "focus" : "older event", source.date, source.type].filter(Boolean).join(", ")),
      h("div", {}, source.label || ""),
      h("div", { class: "chips" }, pairs.size ? [...pairs.values()].map(termChip) : h("span", { class: "muted" }, "no search term")),
      left ? h("div", { class: "left", title: "Numbers and the skip list of german-terms.json (function words, units, time spans …) are skipped; so are the words of a negated finding" }, left) : null);
  };
  box.replaceChildren(
    row(`Focus ${focusEvent.id}`, `×${mtSetting("focusWeight") ?? 1} in the query`, "The medical terms of the focus event, repeated this often in the query, so that the sources on the focus rank first.", terms.focus.map((term) => chip(term))),
    row("Context", `older events, ×1; health problems and medicines ×${mtSetting("conditionWeight") ?? 1}`, `First up to ${mtSetting("conditionTerms") ?? 0} health problems and medicines (MeSH, or the disease of an ICD-10 code), each ×${mtSetting("conditionWeight") ?? 1}; then up to ${mtSetting("contextTerms") ?? terms.context.length} terms that the most older events name, each once in the query; of two named equally often, the more recent first. Generic terms of older events are left out.`, terms.context.map((term) => chip(term, `Named by ${named(term)} of ${older.length} older events`))),
    row("Generic", "once, never a hit alone", "The generic terms of the focus event (german-terms.json): each once in the query, and a source with only these is no hit.", generic.map((term) => chip(term))),
    h("div", { class: "term-key" }, "Documents with the term", h("i", { class: "sq m" }), "in their metadata", h("i", { class: "sq f" }), "in their full text; ∅ finds nothing; ⚠ in more than half of them"),
    // Stays open from one match to the next, e.g. while the as-of date moves.
    h("details", { open: box.querySelector("details")?.open },
      h("summary", {}, "How each event became search terms"),
      h("div", { class: "ev-terms key" },
        h("div", { class: "head" }, h("b", {}, "Key"), "how to read the rows"),
        h("div", { class: "chips" },
          h("span", { class: "key-item" }, h("span", { class: "term" }, "abirateron", h("small", {}, "→ abiraterone")), "translated"),
          h("span", { class: "key-item" }, h("span", { class: "term" }, "psa"), "searched as it is"),
          h("span", { class: "key-item" }, h("span", { class: "term unused" }, "initial"), "not in the query")),
        h("div", { class: "left" }, "Skipped: numbers, the skip list of german-terms.json, negated findings")),
      [focusEvent, ...older.toReversed()].map(event)));
}

// The matcher's ranking constants as inputs, built again only when their names change.
function mtRenderTuning() {
  const settings = mtStep("settings");
  const names = settings ? settings.map((setting) => setting.name).join() : mt.settings;
  $("#mt-tuning-box").hidden = !names || mtAlgorithm() !== "keyword";
  $("#mt-extension").hidden = $("#mt-tuning-box").hidden || $("#mt-mcp").checked || !names.split(",").includes("proximityWeight");
  if (!settings || names === mt.settings) return;
  mt.settings = names;
  const proximity = (setting) => setting.name.startsWith("proximity");
  $("#mt-proximity-fields").replaceChildren(...settings.filter(proximity).map(mtProximitySlider));
  mtShowProximity();
  $("#mt-tuning").replaceChildren(...settings.filter((setting) => !proximity(setting) && setting.name !== "recencyWeight").map((setting) => h("label", { class: "field" },
    h("span", { title: `From ${setting.min} to ${setting.max}${setting.whole ? ", whole numbers" : ""}` }, setting.name, h("small", { class: "muted" }, ` (${setting.default})`)),
    h("input", { type: "number", min: setting.min, max: setting.max, step: setting.whole ? 1 : "any", value: setting.value, "data-name": setting.name, "data-default": setting.default,
      oninput: (event) => {
        const value = event.target.value;
        if (value === "" || Number(value) === setting.default) delete mt.tuning[setting.name];
        else mt.tuning[setting.name] = Number(value);
      },
      onkeydown: (event) => { if (event.key === "Enter") mtRun(true); } }))));
}

// A slider of the term proximity card: the bonus, from 0.01 (at 0 the matcher measures no pair),
// or its window. A change matches again after a pause, so arrow keys start one match, not one per step.
function mtProximitySlider(setting) {
  const weight = setting.name === "proximityWeight";
  const initial = weight ? 0.15 : setting.default;
  return h("label", { class: "slider" },
    h("span", {}, weight ? "Bonus" : "Window", h("b", {})),
    h("input", { type: "range", min: weight ? 0.01 : setting.min, max: setting.max, step: weight ? 0.01 : 1, value: initial, "data-name": setting.name, "data-default": initial,
      oninput: mtShowProximity,
      onchange: () => { clearTimeout(mt.timer); mt.timer = setTimeout(() => mtRun(false), 250); } }),
    h("small", { class: "muted" }));
}

// The two sliders in words, and the window on an example pair: "PSA" and "radical prostatectomy"
// have two words between them, so the pair scores 1 − 2 / window, and 0 from a window of 2 (proximity.ts).
function mtShowProximity() {
  const [bonusInput, windowInput] = ["proximityWeight", "proximityWindow"].map((name) => $(`#mt-proximity-fields [data-name="${name}"]`));
  if (!bonusInput || !windowInput) return;
  const show = (input, value, meaning) => {
    const slider = input.closest(".slider");
    slider.querySelector("b").textContent = value;
    slider.querySelector("small").textContent = meaning;
    input.setAttribute("aria-valuetext", `${value}: ${meaning}`);
  };
  const bonus = Number(bonusInput.value), words = Number(windowInput.value);
  show(bonusInput, bonus.toFixed(2), `Up to ${Math.round(bonus * 100)}% of the top keyword score`);
  show(windowInput, plural(words, "word"), `Pairs with ${words} or more words between score 0`);
  const score = 1 - 2 / words;
  $("#mt-proximity-example").replaceChildren(
    h("mark", {}, "PSA"), " ", h("span", { class: "gap" }, "rises after"), " ", h("mark", {}, "radical prostatectomy"),
    h("small", {}, score > 0 ? `2 words between: 1 − 2/${words} = ${score.toFixed(2)}` : "2 words between: outside the window, 0"));
  const reset = $("#mt-proximity-reset");
  reset.disabled = [bonusInput, windowInput].every((input) => Number(input.value) === Number(input.dataset.default));
  reset.title = `Back to ${bonusInput.dataset.default} and ${plural(Number(windowInput.dataset.default), "word")}`;
}

function mtRenderNotice() {
  const box = $("#mt-notice");
  const result = mt.result;
  const failure = mtStep("error");
  let text = null, info = false;
  if (result.error) text = `match_journey refuses this request (${result.error.code}):\n${result.error.message}`;
  else if (result.answer.degraded) {
    const missing = /does not exist/.test(failure?.message || "");
    text = `Degraded: ${result.answer.degraded_reason}${failure ? `\n${failure.name || "Error"}${failure.code ? ` ${failure.code}` : ""}: ${failure.message}` : ""}${missing ? "\nThe index is missing: start the indexer on the Index screen, or run make index." : ""}`;
  } else if (!result.answer.results.length) [text, info] = [result.answer.algorithm === "graph" ? "No indexed paper matched a mapped patient diagnosis." : "No stored document shares a term with this journey.", true];
  const summaries = (result.steps || []).filter((entry) => entry.step === "summary" && entry.data.status === "failed");
  if (summaries.length) {
    const reasons = [...new Set(summaries.map((entry) => entry.data.message))].join(" ");
    text = [text, `Gemma could not summarize ${summaries.length} result${summaries.length === 1 ? "" : "s"}. ${reasons} Source abstracts are shown when available.`].filter(Boolean).join("\n");
    info = false;
  }
  box.hidden = !text;
  box.className = `notice${info ? " quiet" : ""}`;
  box.textContent = text || "";
}

// The query terms as columns: the focus terms, then the context terms that hit most.
function mtTermColumns(results, candidates) {
  const terms = mtStep("terms");
  const focus = terms ? terms.focus : [];
  const all = terms ? [...focus, ...terms.context.filter((term) => !focus.includes(term))] : [...new Set(results.flatMap((result) => result.matched_terms || []))];
  const hits = (term) => results.filter((result) => (result.matched_terms || []).includes(term)).length;
  const shown = $("#mt-all-terms").checked ? all : all.filter((term) => hits(term) > 0);
  return [
    ...shown.filter((term) => focus.includes(term)).map((term) => ({ term, focus: true })),
    ...shown.filter((term) => !focus.includes(term)).sort((a, b) => hits(b) - hits(a)).map((term) => ({ term, focus: false })),
  ].map((column) => ({ ...column, where: (id) => {
    const candidate = candidates.get(id);
    return candidate ? { metadata: candidate.metadataTerms.includes(column.term), fullText: candidate.fullTextTerms.includes(column.term) } : null;
  } }));
}

const mtBm25 = (score) => score == null ? "–" : score.toFixed(2);

// Where a hit stands among the candidates of each index, rank 1 on the left.
function mtRankStrip(candidate, last) {
  if (!candidate) return [h("td", {}), h("td", {})];
  const at = (rank) => `left:${last > 1 ? (100 * Math.log(rank)) / Math.log(last) : 0}%`;
  const { metadataRank: meta, fullTextRank: full, hasFullText } = candidate;
  // An index counts only where it finds a term: a rank without one adds nothing.
  const metaCounts = meta && candidate.metadataTerms.length > 0;
  const fullCounts = full && candidate.fullTextTerms.length > 0;
  const marks = [];
  if (fullCounts) marks.push(h("i", { class: "f", style: at(full) }));
  if (metaCounts) marks.push(h("i", { class: "m", style: at(meta) }));
  const place = (label, position, counts, bm25) => !position ? `${label}: not among the best ${last}`
    : counts ? `${label}: rank ${position} of the best ${last}, BM25 ${mtBm25(bm25)}` : `${label}: rank ${position}, but none of the terms: adds nothing`;
  const says = [
    place("Metadata", meta, metaCounts, candidate.metadataBm25),
    hasFullText ? place("Full text", full, fullCounts, candidate.fullTextBm25) : "No full text: the metadata rank stands in for it",
  ].join("\n");
  return [
    h("td", { title: says }, h("div", { class: "ranks" }, ...marks)),
    h("td", { class: "rank-numbers", title: says }, `${metaCounts ? meta : "–"}, ${hasFullText ? (fullCounts ? full : "–") : "none"}`),
  ];
}

// What rank fusion adds up for a hit, one part per index; the bar is scaled to the best hit.
function mtFusion(candidate, best) {
  if (candidate?.score == null) return h("td", { class: "muted" }, "–");
  const { metadataScore: meta, fullTextScore: full, hasFullText } = candidate;
  const width = (part) => `width:${best ? (100 * part) / best : 0}%`;
  const bonus = (candidate.proximityBonus ?? 0) + (candidate.recencyBonus ?? 0);
  const extra = !bonus ? "" : ` + ${bonus.toFixed(4)}`;
  const says = `Metadata ${meta.toFixed(4)} + full text ${full.toFixed(4)}${candidate.recencyBonus ? " + " + candidate.recencyBonus.toFixed(5) + " recency" : ""}${candidate.proximityBonus ? " + " + candidate.proximityBonus.toFixed(5) + " proximity" : ""} = ${candidate.score.toFixed(4)}${hasFullText ? "" : "\nNo full text: the metadata rank stands in for it"}`;
  return h("td", { class: "rank-numbers", title: says },
    h("span", { class: "meter split" }, h("i", { class: "m", style: width(meta) }), h("i", { class: "f", style: width(full) }), bonus > 0 && h("i", { class: "p", style: width(bonus) })),
    `${meta.toFixed(4)} + ${full.toFixed(4)}${extra}`);
}

function mtAbstract(result, className) {
  return h("p", { class: className }, result.summary || "No abstract available");
}

function mtRenderResults() {
  const head = $("#mt-head"), body = $("#mt-results");
  const results = mt.result?.answer?.results || [];
  const ranked = mtStep("candidates") || [];
  const candidates = new Map(ranked.map((candidate) => [candidate.id, candidate]));
  const columns = mtTermColumns(results, candidates);
  const last = mtSetting("candidates") || 100;
  const constant = mtSetting("rankConstant") ?? 60;
  const fullWeight = mtSetting("fullTextWeight") ?? 1;
  const gap = (index) => index > 0 && columns[index - 1].focus && !columns[index].focus ? h("span", { class: "gap" }) : null;
  // The MCP server answers without the steps: no columns that would stay empty.
  const traced = Boolean(mtStep("candidates"));
  $("#mt-legend").hidden = !traced;
  $("#mt-mcp-note").hidden = mt.via !== "mcp";
  // ticks at 1, 10, 100 … up to the candidates, on mtRankStrip's log scale
  const ticks = [...new Set([...[1, 10, 100, 1000].filter((rank) => rank < last), last])];
  const at = (rank) => (last > 1 ? (100 * Math.log(rank)) / Math.log(last) : 0);
  const axis = h("div", { class: "rank-axis" }, ticks.flatMap((rank, index) => [
    h("i", { style: `left:${at(rank)}%` }),
    h("span", { style: `left:${at(rank)}%;transform:translateX(${index === 0 ? 0 : index === ticks.length - 1 ? -100 : -50}%)` }, rank),
  ]));
  const hasExplanation = results.some((result) => result.explanation);
  const showKeywordRank = traced && mtSetting("proximityWeight") > 0;
  head.replaceChildren(...[
    h("th", { class: "num" }, "#"),
    showKeywordRank && h("th", { class: "num", title: "Keyword rank among all candidates before the proximity bonus and result limit" }, "Before", h("small", {}, "proximity")),
    traced
      ? h("th", { title: `What rank fusion adds up for the document, the order of the results: 1 / (${constant} + its rank) from the metadata index and ${fullWeight === 1 ? "1" : fullWeight} / (${constant} + its rank) from the full-text index. An index adds nothing where it finds none of the terms; without a full text, the metadata rank counts for both. The bar is the sum, scaled to the best hit.` },
        mtSetting("proximityWeight") || mtSetting("recencyWeight") ? "Rank fusion + bonuses" : "Rank fusion",
        h("small", {}, h("i", { class: "swatch meta" }), "metadata + ", h("i", { class: "swatch full" }), "full text", (mtSetting("proximityWeight") > 0 || mtSetting("recencyWeight") > 0) && [" + ", h("i", { class: "swatch proximity" }), "bonuses"]),
        h("small", {}, fullWeight === 1 ? `each 1 / (${constant} + its rank)` : `1 / (${constant} + rank) + ${fullWeight} / (${constant} + rank)`))
      : h("th", { title: "Relative score in this result list (0 to 1)" }, "Score"),
    h("th", {}, "Source"), h("th", {}, "Title"),
    !traced && hasExplanation && h("th", {}, "Why it matches"),
    traced && h("th", { title: `Where the document stands among the best ${last} candidates of each index, by BM25: rank 1 on the left, on a log scale. Blue: metadata, orange: full text; no dot: not among them, or none of the terms there.` },
      "Rank in each index", h("small", {}, axis)),
    traced && h("th", { title: "The two ranks as numbers. –: not among the candidates, or none of the terms there; none: the document has no full text, so its metadata rank counts for both." },
      "Ranks", h("small", {}, "metadata, full text")),
    h("th", { title: traced ? "The focus terms in bold, then the context terms that most results hold. A cell: left half found in the metadata, right half in the full text. Hover a name for the whole term." : "The terms each result holds (matched_terms). A grey cell: found. Hover a name for the whole term." },
      h("div", { class: "heat-head" }, ...columns.flatMap((column, index) => [gap(index), h("span", { class: column.focus ? "focus" : null, title: column.term }, column.term)]))),
  ].filter(Boolean));
  body.replaceChildren(...results.map((result) => {
    const where = (column) => {
      const found = column.where(result.source_id);
      if (!found) return (result.matched_terms || []).includes(column.term) ? h("span", { title: `${column.term}: found` }, h("i", { class: "any" })) : h("span", { title: `${column.term}: not found` });
      const says = found.metadata && found.fullText ? "in the metadata and the full text" : found.metadata ? "in the metadata" : found.fullText ? "in the full text" : "not found";
      return h("span", { title: `${column.term}: ${says}` }, h("i", { class: found.metadata ? "m" : null }), h("i", { class: found.fullText ? "f" : null }));
    };
    return h("tr", { class: db.selected?.id === result.source_id ? "selected" : null, onclick: () => dbOpenDocument(result.source_id) },
      h("td", { class: "num" }, result.rank),
      showKeywordRank && h("td", { class: "num" }, candidates.get(result.source_id)?.keywordRank ?? "–"),
      traced
        ? mtFusion(candidates.get(result.source_id), ranked[0]?.score)
        : h("td", { class: "rank-numbers" }, result.score == null ? "–" : [h("span", { class: "meter" }, h("i", { style: `width:${100 * result.score}%` })), ` ${result.score.toFixed(2)}`]),
      h("td", {}, sourcePill(result.source)),
      h("td", { class: "title" }, h("button", { type: "button", class: "match-result-title" }, result.title),
        h("div", { class: "muted", style: "font-size:12px" }, [typeLabel(result.content_type), result.published_date, result.source_id].filter(Boolean).join(", "))),
      !traced && hasExplanation && h("td", { class: "small" }, result.explanation || "–"),
      traced && mtRankStrip(candidates.get(result.source_id), last),
      h("td", {}, h("div", { class: "heat" }, ...columns.flatMap((column, index) => [gap(index), where(column)]))));
  }));
}

// The two rankings the result is fused from, with the place each candidate ended on. Graph has no
// index rankings: it shows the query it built from the patient instead.
function mtRenderRankings() {
  const box = $("#mt-rankings");
  const rankings = mtStep("rankings");
  const query = mtStep("query");
  const graph = !rankings && (mt.request?.algorithm === "graph" || Boolean(query));
  const tab = $('#mt-tabs button[data-mttab="rankings"]');
  tab.textContent = graph ? "Patient query" : "Index rankings";
  tab.title = graph ? "What the graph matcher searched for: the patient's diagnoses, concepts and situation" : "The best candidates of each index before rank fusion, and where each one ended";
  box.className = graph ? "panels" : "rank-lists";
  if (graph) {
    box.replaceChildren(...(query ? mtGraphQuery(query)
      : [h("div", { class: "empty" }, mt.via === "mcp" ? "The MCP server answers without the steps of the match." : "No graph query trace available.")]));
    return;
  }
  const intro = h("p", { class: "muted", style: "grid-column:1 / 3; margin:10px 0 0" }, "Before rank fusion: the best candidates of each index in its own order, and where each one ended. Rank fusion merges the two lists into the results.");
  if (!rankings) {
    const why = mt.via === "mcp" ? "The MCP server answers without the steps of the match."
      : mt.result?.error ? "match_journey refused the request, so nothing was ranked."
      : "The match ended before it ranked: the journey has no search terms, or the search failed (see Results).";
    box.replaceChildren(intro, h("div", { class: "empty", style: "grid-column:1 / 3" }, why));
    return;
  }
  const candidates = mtStep("candidates") || [];
  const place = new Map(candidates.map((candidate, index) => [candidate.id, candidate.score == null ? null : index + 1]));
  const results = mt.result.answer?.results.length || 0;
  const titles = mt.result.titles || {};
  const badge = (id) => {
    const final = place.get(id);
    if (final == null) return h("span", { class: "pill none", title: "Dropped: none of the medical terms is in the document" }, "no term");
    return final <= results ? h("span", { class: "pill hit", title: "Its rank in the results" }, `result ${final}`) : h("span", { class: "pill plain", title: "Ranked, but below the limit" }, `place ${final}`);
  };
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const list = (label, cls, ids, bm25) => h("div", {},
    h("h3", {}, h("i", { class: `swatch ${cls}` }), `${label}: its best ${ids.length}, with their BM25 score`),
    ...ids.map((id, index) => h("div", { class: "rank-item", onclick: () => dbOpenDocument(id) },
      h("span", { class: "n" }, index + 1), h("span", {}, badge(id)), h("span", {}, titles[id]?.title || id, " ", h("small", {}, id)),
      h("span", { class: "n", title: "BM25 score in this index: only comparable within the list" }, mtBm25(byId.get(id)?.[bm25])))),
    ids.length ? null : h("div", { class: "empty" }, "No candidates"));
  box.replaceChildren(intro, list("Metadata index", "meta", rankings.metadata, "metadataBm25"), list("Full-text index", "full", rankings.fullTexts, "fullTextBm25"));
}

function mtRenderRaw() {
  const result = mt.result;
  const block = (label, data, open) => h("details", { open }, h("summary", {}, label), h("pre", {}, JSON.stringify(data, null, 2)));
  $("#mt-raw").replaceChildren(
    block(result.error ? "Error" : "Answer of match_journey", result.error || result.answer, true),
    result.steps?.length ? block("Steps of the match", result.steps, false) : null,
    block("Request", mt.request, false));
}

function mtSwitchTab(tab) {
  mt.tab = tab;
  if (!mt.client) history.replaceState(null, "", tab === "results" ? "#match" : `#match-${tab}`);
  for (const button of document.querySelectorAll("#mt-tabs button")) button.classList.toggle("active", button.dataset.mttab === tab);
  for (const section of document.querySelectorAll(".mttab")) section.classList.toggle("active", section.id === `mttab-${tab}`);
  dbCloseDetail();
}

// The example client instead of the steps of the match: the column shows only the answer, as an
// app could show it (#match-client); switched off, the tab shown before comes back.
function mtSetClient(on) {
  mt.client = on;
  $("#mt-client-switch").checked = on;
  $(".match-main").classList.toggle("client-mode", on);
  history.replaceState(null, "", on ? "#match-client" : mt.tab === "results" ? "#match" : `#match-${mt.tab}`);
  dbCloseDetail();
}

for (const button of document.querySelectorAll("#mt-tabs button")) button.addEventListener("click", () => mtSwitchTab(button.dataset.mttab));
$("#mt-client-switch").addEventListener("change", (event) => mtSetClient(event.target.checked));
$("#mt-run").addEventListener("click", () => mtRun(true));
$("#mt-summary-threshold").addEventListener("change", () => mtRun(true));
$("#mt-journey").addEventListener("change", (event) => mtLoadJourney(event.target.value));
$("#mt-open").addEventListener("click", () => $("#mt-file").click());
$("#mt-file").addEventListener("change", async (event) => {
  const [file] = event.target.files;
  if (!file) return;
  event.target.value = "";
  let journey;
  try {
    journey = JSON.parse(await file.text());
  } catch (error) {
    $("#mt-json-error").textContent = `${file.name} is not JSON: ${error.message}`;
    return;
  }
  $("#mt-journey").value = "";
  mtSwitch(`Matching ${file.name} …`);
  mtSetJourney(journey);
});
$("#mt-json").addEventListener("input", () => {
  $("#mt-journey").value = "";
  clearTimeout(mt.timer);
  mt.timer = setTimeout(() => { if (mtParse()) mtRun(true); }, 600);
});
$("#mt-asof").addEventListener("input", (event) => mtSetAsOf(mt.dates[Number(event.target.value)]));
$("#mt-all-terms").addEventListener("change", () => mtRenderResults());
$("#mt-mcp").addEventListener("change", async () => {
  try { mt.meta = await api("/api/match/meta"); } catch (error) { /* shown by the next match */ }
  mtRenderSide();
  mtRenderAlgorithm();
  mtRun(true);
});
$("#mt-proximity").addEventListener("change", () => mtRun(true));
// The two sliders back to their defaults; the switch stays on. The button disables itself, so the
// focus moves to the first slider.
$("#mt-proximity-reset").addEventListener("click", () => {
  for (const input of document.querySelectorAll("#mt-proximity-fields input")) input.value = input.dataset.default;
  mtShowProximity();
  $("#mt-proximity-fields input").focus();
  clearTimeout(mt.timer);
  mtRun(false);
});
$("#mt-tuning-reset").addEventListener("click", () => {
  mt.tuning = {};
  $("#mt-proximity").checked = false;
  for (const input of document.querySelectorAll("#mt-tuning input, #mt-proximity-fields input")) input.value = input.dataset.default;
  mtShowProximity();
  mtRun(true);
});
