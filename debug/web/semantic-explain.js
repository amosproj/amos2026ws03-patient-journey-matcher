"use strict";

function semanticExplanation(match, model, trace) {
  const request = mt.request;
  const post = async (extra = {}) => {
    const data = await api("/api/match/semantic-explain", {
      method: "POST",
      body: JSON.stringify({ request, technique: model.model, source_id: match.source_id, ...extra }),
    });
    if (data.error) throw new Error(data.error);
    return data;
  };
  return [semanticSentenceChart(post), semanticAdvanced(match, model, trace, post)];
}

function semanticSentenceChart(post) {
  const box = h("div", { class: "semantic-chart", "aria-live": "polite" });
  async function load() {
    box.replaceChildren(loadingNote("Checking which sentences helped the match…"));
    try {
      const data = await post({ sentences: true });
      const strongest = data.passages.filter(({ change }) => Number.isFinite(change) && change >= 0.0001)
        .toSorted((a, b) => b.change - a.change).slice(0, 3);

      if (!strongest.length) {
        box.replaceChildren(matchNote(data.passages.length
          ? "Leaving out individual pieces of text didn’t noticeably weaken this match."
          : "We couldn’t verify which parts of the source text the matcher read."));
        return;
      }

      const titleOnly = strongest[0].kind === "title";
      box.replaceChildren(
        matchNote(titleOnly
          ? "The title helped this match. There were no complete abstract or description sentences to test."
          : "Sentences from the abstract or description. A longer bar means leaving that sentence out weakened the match more."),
        h("ol", { class: "semantic-bars", "aria-label": "Text ranked by its effect on the match" },
          ...strongest.map(({ text, change }) => h("li", {},
            h("p", {}, text),
            h("div", { class: "semantic-bar", "aria-hidden": "true" },
              h("span", { style: `--effect:${100 * change / strongest[0].change}%` }))))));
    } catch (error) {
      box.replaceChildren(h("p", { class: "error" }, error.message),
        h("button", { type: "button", class: "semantic-retry", onclick: load }, "Retry"));
    }
  }
  load();
  return box;
}

const semanticNumber = (value) => value == null ? "–" : value.toFixed(4);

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
    matchNote("Each event and passage was embedded separately. Blue indicates positive cosine similarity and orange indicates negative similarity. Select a cell to inspect both texts."),
    h("div", { class: "semantic-scroll" }, matrix), cell);
}

function semanticMetadata(data) {
  const values = data.passages.filter(({ change }) => change != null);
  return h("section", { class: "semantic-panel" }, h("h5", {}, "Sensitivity to document passages"),
    matchNote("Each value compares the complete metadata embedding with the embedding after deleting one passage. Deleting text can bring later tokens into the input window."),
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
    matchNote("The graph shows how a passage's deletion sensitivity changes when an event is removed. Blue lines indicate positive interactions and orange lines indicate negative ones. Width shows magnitude."),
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
    matchNote(`The PCA axes explain ${(100 * variance[0]).toFixed(1)}% and ${(100 * variance[1]).toFixed(1)}% of variance in this sample. Ranking uses cosine similarity in the original embedding space.`),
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
    matchNote(`Modified focus: ${result.focus}. Each search runs against the current index. Normalized scores are relative to the best hit in that search. Compared top ${result.limit} in ${fmtSeconds(result.milliseconds / 1000)}.`),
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
    box.replaceChildren(loadingNote("Computing advanced statistics…"));
    try {
      const data = await post();
      const { result } = data.model;
      const changed = result.rank !== match.rank || Math.abs(result.score - match.score) > 0.0001 ||
        (trace && Math.abs(result.similarity - trace.similarity) > 0.0001);
      const eventChanges = data.events.filter(({ change }) => change != null);
      const explain = h("section", { class: "semantic-panel" },
        h("h5", {}, "Sensitivity to journey events"),
        matchNote(`Original cosine ${semanticNumber(trace?.similarity ?? result.similarity)} · ${model.repository} · ${model.maxTokens} tokens per input`),
        changed && h("div", { class: "note" }, `The index has changed since the result was shown. Analysis uses the current search, with rank ${result.rank ?? "outside top K"} and cosine ${semanticNumber(result.similarity)}.`),
        matchNote("Bars show the change in cosine when one event is omitted. Each test keeps the original query layout. Effects can overlap."),
        matchBars("Event deletion sensitivity", eventChanges.map(({ label, focus, date, change }) => ({ name: label, value: change, note: focus ? `${date} · focus` : date })), { signed: true }),
        eventChanges.length < data.events.length && matchNote(`Compared the focus and ${eventChanges.length - 1} of ${data.events.length - 1} history events. Counterfactuals can edit any event.`),
        h("details", {}, h("summary", {}, "Focus, history and event-type groups"),
          matchNote("Each group is omitted together. Event types come from the journey."),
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
        try { experiment.replaceChildren(...semanticShapley(await post({ experiment: true }))); }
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
      box.replaceChildren(h("p", { class: "error" }, error.message),
        h("button", { type: "button", class: "semantic-retry", onclick: load }, "Retry"));
    }
  };
  const disclosure = h("details", { class: "semantic-advanced", ontoggle: () => {
    if (disclosure.open && !started) load();
  } }, h("summary", {}, "Advanced statistics"), box);
  return disclosure;
}
