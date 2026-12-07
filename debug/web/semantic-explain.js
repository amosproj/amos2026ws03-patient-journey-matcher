"use strict";

function semanticExplanation(match, model, trace) {
  const request = mt.request;
  const post = async (extra = {}, onProgress) => {
    const options = {
      method: "POST",
      body: JSON.stringify({ request, technique: model.model, source_id: match.source_id, ...extra }),
    };
    const data = onProgress ? await semanticStream(options, onProgress) : await api("/api/match/semantic-explain", options);
    if (data.error) throw new Error(data.error);
    return data;
  };
  return [semanticSentenceChart(post), semanticAdvanced(match, model, trace, post)];
}

async function semanticStream(options, onProgress) {
  const response = await fetch("/api/match/semantic-explain", {
    ...options,
    headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
  });
  if (!response.ok || !response.headers.get("Content-Type")?.includes("application/x-ndjson")) {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("The explanation stopped before it finished.");
      pending += value;
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const record = JSON.parse(line);
        if (record.type === "progress") onProgress(record.data);
        if (record.type === "result") return record.data;
        if (record.type === "error") throw new Error(record.message);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function semanticProgressText({ stage, completed, total }) {
  const action = {
    source: "Preparing source text",
    sentences: "Checking source passages",
    events: "Checking journey events",
    groups: "Checking groups of events",
    wording: "Comparing wording",
    subsets: "Checking event combinations",
  }[stage];
  return `${action} · ${completed} of ${total} checked. Still working…`;
}

function semanticSentenceChart(post) {
  const status = h("div");
  const chart = h("div");
  const box = h("div", { class: "semantic-chart" }, status, chart);
  function render(passages, complete = false) {
    const strongest = passages.filter(({ change }) => Number.isFinite(change) && change >= 0.0001)
      .toSorted((a, b) => b.change - a.change).slice(0, 3);
    if (!strongest.length) {
      if (complete) chart.replaceChildren(matchNote(passages.length
        ? "Leaving out individual pieces of text didn’t noticeably weaken this match."
        : "We couldn’t verify which parts of the source text the matcher read."));
      return;
    }
    chart.replaceChildren(
      matchNote(strongest[0].kind === "title"
        ? "The title helped this match. There were no complete abstract or description sentences to test."
        : "Sentences from the abstract or description. A longer bar means leaving that sentence out weakened the match more."),
      h("ol", { class: "semantic-bars", "aria-label": "Text ranked by its effect on the match" },
        ...strongest.map(({ text, change }) => h("li", {},
          h("p", {}, text),
          h("div", { class: "semantic-bar", "aria-hidden": "true" },
            h("span", { style: `--effect:${100 * change / strongest[0].change}%` }))))));
  }

  async function load() {
    const checked = [];
    chart.replaceChildren();
    status.replaceChildren(loadingNote("Checking which sentences helped the match…"));
    try {
      const data = await post({ sentences: true }, (progress) => {
        status.replaceChildren(loadingNote(semanticProgressText(progress)));
        if (progress.passages?.length) {
          checked.push(...progress.passages);
          render(checked);
        }
      });
      status.replaceChildren();
      render(data.passages, true);
    } catch (error) {
      status.replaceChildren(h("p", { class: "error", role: "status" },
        checked.length ? `Results are partial. ${error.message}` : error.message),
        h("button", { type: "button", class: "semantic-retry", onclick: load }, "Retry"));
    }
  }
  load();
  return box;
}

const semanticNumber = (value) => value == null ? "–" : value.toFixed(4);
const semanticDeletionNote = "Positive (+) means leaving it out weakened the match. Negative (−) means leaving it out strengthened the match.";

function semanticAlignment(data) {
  const cell = h("div", { class: "semantic-alignment-cell", "aria-live": "polite" });
  const matrix = h("table", { class: "semantic-heatmap" },
    h("caption", {}, "Journey events × metadata passages"),
    h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Event"),
      ...data.passages.map(({ label }) => h("th", { scope: "col" }, label)))),
    h("tbody", {}, ...data.heatmapEvents.map((event, row) =>
      h("tr", {}, h("th", { scope: "row" }, event.label), ...data.passages.map((passage, col) => {
        const value = data.heatmap[row][col];
        return h("td", {}, h("button", {
          type: "button", class: "semantic-cell",
          "aria-label": `${event.label}, ${passage.label}, cosine similarity ${semanticNumber(value)}`,
          style: `--weight:${12 + 80 * Math.abs(value)}%;--hue:var(--${value < 0 ? "full" : "meta"})`,
          onclick: (eventClick) => {
            for (const button of matrix.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button === eventClick.currentTarget));
            cell.replaceChildren(h("h5", {}, `Cosine similarity ${semanticNumber(value)}`),
              h("p", { class: "abstract" }, event.text),
              h("blockquote", {}, h("mark", {}, passage.text)));
          },
          "aria-pressed": "false",
        }, semanticNumber(value)));
      })))),
  );
  return h("section", { class: "semantic-panel" }, h("h5", {}, "Supplementary semantic alignment"),
    matchNote("Higher means the two texts match more closely. Near zero means little similarity. Negative scores show dissimilarity. Select a cell to read both texts."),
    h("div", { class: "semantic-scroll" }, matrix), cell);
}

function semanticMetadata(data) {
  const values = data.passages.filter(({ change }) => change != null);
  return h("section", { class: "semantic-panel" }, h("h5", {}, "Sensitivity to document passages"),
    values.length > 0 && matchNote(semanticDeletionNote),
    values.length ? matchBars("Document deletion sensitivity", values.map(({ label, change }) => ({ name: label, value: change })), { signed: true })
      : matchNote("Deletion scores require tokenizer coverage and a fresh embedding that agrees with the indexed vector."),
    ...data.passages.map((passage) => h("details", {},
      h("summary", {}, passage.label, " · ", { full: "In input window", partial: "Partly in input window", outside: "Outside input window" }[passage.inWindow] ?? "Coverage unavailable"),
      h("blockquote", {}, passage.change != null ? h("mark", {}, passage.text) : passage.text))));
}

function semanticInteractions(data) {
  if (!data.interactions?.length) return null;
  const edges = data.interactions;
  const left = [...new Set(edges.map(({ event }) => event))];
  const right = [...new Set(edges.map(({ passage }) => passage))];
  const height = 50 + 27 * Math.max(left.length, right.length);
  const canvas = h("canvas", { width: 580, height, role: "img", "aria-label": "Strongest two-sided deletion interactions" });
  const selected = h("p", { class: "match-evidence-note", "aria-live": "polite" });
  function draw(active) {
    const ctx = canvas.getContext("2d");
    const theme = getComputedStyle(canvas);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = "13px system-ui";
    const y = (index, len) => 25 + (height - 50) * (index + 0.5) / len;
    const max = Math.max(...edges.map(({ change }) => Math.abs(change)), 0.00001);
    const line = (edge) => {
      ctx.strokeStyle = theme.getPropertyValue(edge.change >= 0 ? "--meta" : "--full");
      ctx.lineWidth = 0.75 + 5 * Math.abs(edge.change) / max;
      ctx.globalAlpha = active && active !== edge ? 0.22 : 0.8;
      ctx.beginPath();
      ctx.moveTo(192, y(left.indexOf(edge.event), left.length));
      ctx.lineTo(425, y(right.indexOf(edge.passage), right.length));
      ctx.stroke();
    };
    edges.forEach(line);
    if (active) line(active);
    ctx.globalAlpha = 1;
    ctx.fillStyle = theme.getPropertyValue("--text");
    for (const [ids, x, labels] of [[left, 4, data.heatmapEvents], [right, 433, data.passages]]) {
      ids.forEach((id, index) => ctx.fillText(labels[id].label, x, y(index, ids.length) + 4, 176));
    }
  }
  const view = h("details", { class: "semantic-panel", ontoggle: () => { if (view.open) draw(); } },
    h("summary", {}, "Event × passage interactions"),
    matchNote("Blue (+) means the event increased the passage’s effect. Orange (−) means it reduced the effect. Thicker lines show bigger changes."),
    h("div", { class: "semantic-scroll" }, canvas),
    h("label", {}, "Inspect an interaction ", h("select", {
      onchange: (event) => {
        const edge = event.target.value === "" ? undefined : edges[Number(event.target.value)];
        draw(edge);
        selected.textContent = edge ? `${data.heatmapEvents[edge.event].text} · ${data.passages[edge.passage].text}` : "";
      },
    }, h("option", { value: "" }, "Select an interaction"),
    ...edges.map((edge, index) => h("option", { value: index },
      `${data.heatmapEvents[edge.event].label} × ${data.passages[edge.passage].label} · ${semanticNumber(edge.change)}`)))),
    selected);
  return view;
}

function semanticProjection({ points, variance }) {
  const detail = h("p", { class: "match-evidence-note", "aria-live": "polite" }, "Select a point to inspect its original cosine similarity and rank.");
  const maxX = Math.max(0.001, ...points.map(({ x }) => Math.abs(x)));
  const maxY = Math.max(0.001, ...points.map(({ y }) => Math.abs(y)));
  const kinds = { query: "Journey query", event: "Event", selected: "Selected resource", top: "Top-K resource", outside: "Outside top K" };
  return h("section", { class: "semantic-panel" }, h("h5", {}, "Exploratory embedding projection"),
    matchNote(`The axes show position. Higher cosine means a closer text match. The two axes explain ${(100 * variance[0]).toFixed(1)}% and ${(100 * variance[1]).toFixed(1)}% of variance in this sample.`),
    h("div", { class: "semantic-scroll" },
      h("div", { class: "semantic-scatter", role: "group", "aria-label": "Principal component scatter plot" },
        h("span", { class: "semantic-axis-x" }, "PC1"), h("span", { class: "semantic-axis-y" }, "PC2"),
        ...points.map((point) => h("button", {
          type: "button", class: `semantic-point ${point.kind}`,
          style: `--x:${50 + 43 * point.x / maxX}%;--y:${50 - 41 * point.y / maxY}%`,
          title: `${kinds[point.kind]} · ${point.label}`,
          "aria-label": `${kinds[point.kind]} · ${point.label}`,
          onclick: () => { detail.textContent = `${point.label} · ${kinds[point.kind]} · cosine ${semanticNumber(point.similarity)}${point.rank ? ` · rank ${point.rank}` : ""}`; },
        })))),
    h("ul", { class: "semantic-legend" }, ...Object.entries(kinds).map(([type, label]) =>
      h("li", { class: type }, label))),
    detail);
}

function semanticRanking(result) {
  const status = (row) => row.original && row.modified ? "Retained" : row.modified ? "Entered" : row.original ? "Left" : "Outside both";
  const score = (ranked, raw) => ranked ?
    `#${ranked.rank} · ${semanticNumber(ranked.similarity)} · ${semanticNumber(ranked.score)}`
    : `Outside top K · ${semanticNumber(raw)}`;
  return [
    matchNote("Rank #1 is best. A higher cosine score means a closer text match. The relative score is scaled to the best result in each search."),
    matchNote(`Modified focus: ${result.focus}. Compared the first ${result.limit} results in ${fmtSeconds(result.milliseconds / 1000)}.`),
    h("div", { class: "semantic-scroll" }, h("table", { class: "semantic-ranks" },
      h("thead", {}, h("tr", {}, ...["Resource", "Original rank · cosine · score", "Modified rank · cosine · score", "Top K"].map((label) => h("th", { scope: "col" }, label)))),
      h("tbody", {}, ...result.rows.map((row) => h("tr", { class: row.id === result.selected ? "selected" : null },
        h("th", { scope: "row" }, row.title),
        h("td", {}, score(row.original, row.originalSimilarity)),
        h("td", {}, score(row.modified, row.modifiedSimilarity)),
        h("td", {}, status(row))))))),
  ];
}

function semanticShapley(result) {
  const boundaries = [result.baseline];
  for (const { value } of result.events) boundaries.push(boundaries.at(-1) + value);
  const low = Math.min(...boundaries);
  const width = Math.max(0.00001, Math.max(...boundaries) - low);
  return [
    matchNote("Positive (+) adds to the baseline score. Negative (−) subtracts from it."),
    matchNote(`Baseline cosine ${semanticNumber(result.baseline)}. Full cosine ${semanticNumber(result.full)}. Other events held fixed: ${result.fixedEvents}. All subsets of the shown events were evaluated in ${fmtSeconds(result.milliseconds / 1000)}.`),
    h("div", { class: "match-bars", role: "group", "aria-label": "Exact Shapley waterfall" },
      ...result.events.map(({ label, value }, i) => h("div", {},
        h("div", { class: "match-bar-label" }, label, h("b", {}, `${value > 0 ? "+" : ""}${semanticNumber(value)}`)),
        h("div", { class: "match-bar-track", "aria-hidden": "true" },
          h("i", { class: value < 0 ? "full-text" : "metadata",
            style: `left:${100 * (Math.min(boundaries[i], boundaries[i + 1]) - low) / width}%;--size:${100 * Math.abs(value) / width}%` }))))),
  ];
}

function semanticAdvanced(match, model, trace, post) {
  const box = h("div", { class: "semantic-advanced-content" });
  let started = false;
  const load = async () => {
    started = true;
    const checkedEvents = [];
    const status = h("div", {}, loadingNote("Computing advanced statistics…"));
    const preview = h("div");
    box.replaceChildren(status, preview);
    try {
      const data = await post({}, (progress) => {
        status.replaceChildren(loadingNote(semanticProgressText(progress)));
        if (progress.events?.length) {
          checkedEvents.push(...progress.events);
          preview.replaceChildren(h("h5", {}, "Journey events checked so far"),
            matchNote(semanticDeletionNote),
            matchBars("Event deletion sensitivity", checkedEvents.map(({ label, date, change }) => ({
              name: label, note: date, value: change,
            })), { signed: true }));
        }
      });
      const { result } = data.model;
      const changed = result.rank !== match.rank || Math.abs(result.score - match.score) > 0.0001 ||
        (trace && Math.abs(result.similarity - trace.similarity) > 0.0001);
      const eventChanges = data.events.filter(({ change }) => change != null);
      const explain = h("section", { class: "semantic-panel" },
        h("h5", {}, "Sensitivity to journey events"),
        matchNote(`Original cosine ${semanticNumber(trace?.similarity ?? result.similarity)} · ${model.repository} · ${model.maxTokens} tokens per input`),
        changed && h("div", { class: "note" }, `The index has changed since the result was shown. Analysis uses the current search, with rank ${result.rank ?? "outside top K"} and cosine ${semanticNumber(result.similarity)}.`),
        matchNote(semanticDeletionNote),
        matchBars("Event deletion sensitivity", eventChanges.map(({ label, focus, date, change }) => ({ name: label, value: change, note: focus ? `${date} · focus` : date })), { signed: true }),
        eventChanges.length < data.events.length && matchNote(`Compared the focus and ${eventChanges.length - 1} of ${data.events.length - 1} history events. Counterfactuals can edit any event.`),
        h("details", {}, h("summary", {}, "Focus, history and event-type groups"),
          matchNote(`Each group is left out together. ${semanticDeletionNote}`),
          matchBars("Group deletion sensitivity", data.groups.map(({ label, count, change }) => ({ name: label, value: change, note: plural(count, "event") })), { signed: true })));
      const settings = data.events.map((event) => {
        const keep = h("input", { type: "checkbox", checked: true, "aria-label": `Keep ${event.label}`,
          onchange: () => { label.disabled = !keep.checked; parameters.disabled = !keep.checked; } });
        const label = h("input", { type: "text", value: event.label, maxlength: 20000, "aria-label": `Edit ${event.label}` });
        const original = JSON.stringify(event.parameters ?? {}, null, 2);
        const parameters = h("textarea", { rows: 4, "aria-label": `Parameters for ${event.label}` }, original);
        return { event, keep, label, parameters, original, row: h("div", { class: "semantic-edit" }, keep, label,
          h("small", {}, `${event.date}${event.focus ? " · focus" : ""}`),
          h("details", {}, h("summary", {}, "Edit parameters"), parameters)) };
      });
      const compared = h("div", { "aria-live": "polite" });
      const compare = h("button", { type: "button", onclick: async () => {
        let edits;
        try {
          edits = settings.flatMap(({ event, keep, label, parameters, original }) => {
            if (!keep.checked) return [{ index: event.index, remove: true }];
            const text = label.value.trim();
            if (!text) throw new Error("Provide an event label or uncheck the event.");
            const patch = {};
            if (text !== event.label) patch.label = text;
            if (parameters.value !== original) {
              const parsed = JSON.parse(parameters.value);
              if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Event parameters must be a JSON object.");
              patch.parameters = parsed;
            }
            return Object.keys(patch).length ? [{ index: event.index, ...patch }] : [];
          });
        } catch (error) {
          compared.replaceChildren(h("p", { class: "error" }, error.message));
          return;
        }
        if (!edits.length) { compared.replaceChildren(matchNote("Remove an event or edit its text to compare rankings.")); return; }
        compare.disabled = true;
        compared.replaceChildren(loadingNote("Reranking against the full eligible index …"));
        try { compared.replaceChildren(...semanticRanking(await post({ edits }))); }
        catch (error) { compared.replaceChildren(h("p", { class: "error" }, error.message)); }
        finally { compare.disabled = false; }
      } }, "Compare rankings");
      const experiment = h("div", { "aria-live": "polite" });
      const calculate = h("button", { type: "button", onclick: async () => {
        calculate.disabled = true;
        experiment.replaceChildren(loadingNote("Comparing all event subsets …"));
        try {
          const result = await post({ experiment: true }, (progress) =>
            experiment.replaceChildren(loadingNote(semanticProgressText(progress))));
          experiment.replaceChildren(...semanticShapley(result));
        }
        catch (error) { experiment.replaceChildren(h("p", { class: "error" }, error.message)); }
        finally { calculate.disabled = false; }
      } }, "Compute Shapley values");
      box.replaceChildren(explain, semanticAlignment(data), semanticMetadata(data), ...[semanticInteractions(data)].filter(Boolean),
        h("details", { class: "semantic-panel" }, h("summary", {}, "Counterfactual ranking"),
          matchNote("Uncheck events to remove them, or edit their text to test a phrase or medical concept. The matcher recalculates the focus and ranks the full eligible index."),
          h("div", { class: "semantic-edits" }, ...settings.map(({ row }) => row)), compare, compared),
        semanticProjection(data.projection),
        h("details", { class: "semantic-panel" }, h("summary", {}, "Experimental event Shapley values"), calculate, experiment),
        matchNote(`Computed in ${fmtSeconds(data.milliseconds / 1000)}, excluding process startup. Scores measure model similarity.`));
    } catch (error) {
      status.replaceChildren(h("p", { class: "error", role: "status" },
        checkedEvents.length ? `Results are partial. ${error.message}` : error.message),
        h("button", { type: "button", class: "semantic-retry", onclick: load }, "Retry"));
    }
  };
  const disclosure = h("details", { class: "semantic-advanced", ontoggle: () => {
    if (disclosure.open && !started) load();
  } }, h("summary", {}, "Advanced statistics"), box);
  return disclosure;
}
