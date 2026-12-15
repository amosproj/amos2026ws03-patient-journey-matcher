// The figures of research/approach-comparison.md, drawn from the result files next to that page:
//   node scripts/comparison-figures.mjs [folder with the result files] [figure...]
// Only comparison.json must be in the folder: a figure whose result file is missing is left out,
// and named figures are drawn alone. Every figure is one SVG with a surface of its own, and its
// colors follow the light or dark mode of the reader. A new variant in the result files is one
// more row, column or panel, under its name in NAMES or, without one, under its id.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadBenchmark } from "../matcher/evaluation/src/benchmark.ts";

const dir = process.argv[2]
  ? pathToFileURL(`${path.resolve(process.argv[2])}/`)
  : new URL("../research/approach-comparison/", import.meta.url);
const read = async (name) =>
  JSON.parse(await readFile(new URL(name, dir), "utf8"));

// Colors by the job they do, light and dark: one blue for magnitude with a soft second shade,
// orange for a second series, red as the opposite pole, gray for what is neutral.
const LIGHT = {
  surface: "#ffffff",
  border: "rgba(11,11,11,0.10)",
  ink: "#191919",
  ink2: "#666666",
  grid: "#e7e7e7",
  axis: "#c2c2c2",
  s1: "#257de0",
  soft: "#84b9f3",
  s2: "#f47230",
  neg: "#ec4647",
  neutral: "#8f8f8f",
};
const DARK = {
  surface: "#191919",
  border: "rgba(255,255,255,0.10)",
  ink: "#efefef",
  ink2: "#9c9c9c",
  grid: "#303030",
  axis: "#474747",
  s1: "#338ced",
  soft: "#1757ac",
  s2: "#e76624",
  neg: "#eb6263",
  neutral: "#474747",
};
// One hue from light to dark for the heatmap; in dark mode the steps run the other way, so that
// a low value recedes towards the surface in both.
const RAMP = [
  "#cce3fd",
  "#b6d5f8",
  "#9dc8f7",
  "#84b9f3",
  "#6aabf1",
  "#519ced",
  "#338ced",
  "#257de0",
  "#2370cd",
  "#1b64be",
  "#1757ac",
  "#0f4a96",
  "#0e3d7e",
];
const luminance = (hex) =>
  [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
// The ink on a filled cell: white where it is readable, near black on the light steps.
const inkOn = (hex) =>
  1.05 / (luminance(hex) + 0.05) >= 3 ? "#ffffff" : "#0b0b0b";
const variables = (colors, ramp) =>
  [
    ...Object.entries(colors).map(([name, value]) => `--${name}:${value}`),
    ...ramp.flatMap((hex, i) => [`--q${i}:${hex}`, `--on${i}:${inkOn(hex)}`]),
  ].join(";");
const STYLE = `svg{${variables(LIGHT, RAMP)};font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
@media (prefers-color-scheme:dark){svg{${variables(DARK, RAMP.toReversed())}}}
.surface{fill:var(--surface)}.border{fill:none;stroke:var(--border)}
.t{fill:var(--ink)}.t2{fill:var(--ink2)}
.title{font-size:15px;font-weight:600}.sub{font-size:12.5px}.lab{font-size:12.5px}.head{font-size:12.5px;font-weight:600}.dense{font-size:11px}.denser{font-size:10px}
.small{font-size:11.5px}.val{font-size:12px;font-weight:600;font-variant-numeric:tabular-nums}.tick{font-size:11px;font-variant-numeric:tabular-nums}
.grid{stroke:var(--grid)}.axis{stroke:var(--axis)}.link{stroke:var(--axis);stroke-width:2;stroke-linecap:round}
.s1{fill:var(--s1)}.soft{fill:var(--soft)}.s2{fill:var(--s2)}.neg{fill:var(--neg)}.neutral{fill:var(--neutral)}.ink{fill:var(--ink)}
.ring{stroke:var(--surface);stroke-width:2}.hollow{fill:var(--surface);stroke:var(--ink);stroke-width:1.5}.onfill{fill:#ffffff}
.halo{stroke:var(--surface);stroke-width:4px;paint-order:stroke;stroke-linejoin:round}
${RAMP.map((_, i) => `.q${i}{fill:var(--q${i})}.on${i}{fill:var(--on${i})}`).join("")}`;

const W = 760;
const LEFT = 28;
const esc = (text) =>
  String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
const px = (value) => Math.round(value * 10) / 10;
// The font of the reader's system draws the text, and no font is measured here: about the width a
// wide font such as Verdana or DejaVu Sans gives a text, so that what is placed by it holds for
// the narrower ones too.
const textWidth = (text, size, bold = false) =>
  [...String(text)].reduce(
    (width, ch) =>
      width +
      (" il.,:;'|!·()".includes(ch)
        ? 0.3
        : "mwMW".includes(ch)
          ? 0.88
          : /[A-Z0-9−+]/.test(ch)
            ? 0.64
            : 0.55),
    0,
  ) *
  size *
  (bold ? 1.25 : 1.1);
// A label cut to a width, with an ellipsis for what is left out.
function clipped(label, size, width, bold = false) {
  if (textWidth(label, size, bold) <= width) return label;
  let kept = label;
  while (kept.length > 1 && textWidth(`${kept}…`, size, bold) > width)
    kept = kept.slice(0, -1);
  return `${kept}…`;
}
// A label in at most `most` lines of a width: broken at its spaces, and a word that is still too
// wide after its hyphens. What fits in no line is cut.
function wrapped(label, size, width, most, bold = false) {
  const fits = (part) => textWidth(part, size, bold) <= width;
  const fill = (tokens, glue) =>
    tokens.reduce((lines, token) => {
      const joined = `${lines.at(-1)}${glue}${token}`;
      if (lines.length > 0 && fits(joined)) lines[lines.length - 1] = joined;
      else lines.push(token);
      return lines;
    }, []);
  const lines = fill(label.split(" "), " ").flatMap((line) =>
    fits(line) ? [line] : fill(line.split(/(?<=-)/), ""),
  );
  if (lines.length > most) {
    // The last line takes all that the lines before it leave.
    const taken = lines
      .slice(0, most - 1)
      .reduce((from, line) => label.indexOf(line, from) + line.length, 0);
    lines.splice(most - 1, lines.length, label.slice(taken).trim());
  }
  return lines.map((line) => clipped(line, size, width, bold));
}
const text = (x, y, content, cls, anchor = "start") =>
  `<text x="${px(x)}" y="${px(y)}" class="${cls}"${anchor === "start" ? "" : ` text-anchor="${anchor}"`}>${esc(content)}</text>`;
const line = (x1, y1, x2, y2, cls) =>
  `<line x1="${px(x1)}" y1="${px(y1)}" x2="${px(x2)}" y2="${px(y2)}" class="${cls}"/>`;
const dot = (x, y, cls, r = 5) =>
  `<circle cx="${px(x)}" cy="${px(y)}" r="${r}" class="${cls} ring"/>`;
// A bar that grows from x to the right, or to the left for a negative width: square at its
// baseline, rounded at its data end.
function bar(x, y, width, height, cls) {
  const sign = Math.sign(width) || 1;
  const w = Math.abs(width);
  const r = Math.min(4, w, height / 2);
  const sweep = sign > 0 ? 1 : 0;
  return `<path class="${cls}" d="M${px(x)},${px(y)}h${px(sign * (w - r))}a${r},${r} 0 0 ${sweep} ${sign * r},${r}v${px(height - 2 * r)}a${r},${r} 0 0 ${sweep} ${-sign * r},${r}H${px(x)}z"/>`;
}
// A column that grows from the baseline y, up for a positive height.
function column(x, y, height, width, cls) {
  const sign = Math.sign(height) || 1;
  const h = Math.abs(height);
  const r = Math.min(3, width / 2, h);
  const sweep = sign > 0 ? 1 : 0;
  return `<path class="${cls}" d="M${px(x)},${px(y)}v${px(-sign * (h - r))}a${r},${r} 0 0 ${sweep} ${r},${-sign * r}h${px(width - 2 * r)}a${r},${r} 0 0 ${sweep} ${r},${sign * r}V${px(y)}z"/>`;
}
// Swatches with their names in one row; returns the markup and where the row ends.
function legend(x, y, items) {
  let at = x;
  const parts = items.map(({ cls, label, round, r = 5 }) => {
    const mark = round
      ? `<circle cx="${px(at + 5)}" cy="${px(y - 4)}" r="${r}" class="${cls}"/>`
      : `<rect x="${px(at)}" y="${px(y - 9)}" width="10" height="10" rx="2" class="${cls}"/>`;
    const part = mark + text(at + 16, y, label, "t2 small");
    at += 16 + textWidth(label, 11.5) + 18;
    return part;
  });
  return parts.join("");
}
function figure({ id, title, subtitle, desc, height, body }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" role="img" aria-labelledby="${id}-title ${id}-desc">
<title id="${id}-title">${esc(title)}</title>
<desc id="${id}-desc">${esc(desc)}</desc>
<style>${STYLE}</style>
<rect x="0.5" y="0.5" width="${W - 1}" height="${height - 1}" rx="10" class="surface"/>
<rect x="0.5" y="0.5" width="${W - 1}" height="${height - 1}" rx="10" class="border"/>
${text(LEFT, 36, title, "t title")}
${subtitle.map((row, i) => text(LEFT, 57 + 17 * i, row, "t2 sub")).join("\n")}
${body}
</svg>
`;
}

const NAMES = {
  "ai_summary-qwen": "AI summary (Qwen)",
  "ai_summary-bge": "AI summary (BGE-M3)",
  "ai_summary-qwen-rerank4b": "AI summary (Qwen) + reranker 4B",
  "ai_summary-qwen-rerank8b": "AI summary (Qwen) + reranker 8B",
  "ai_summary-qwen8b": "AI summary (Qwen 8B)",
  "ai_summary_rerank-qwen": "AI summary (Qwen) + reranker",
  "ai_summary_rerank-bge": "AI summary (BGE-M3) + reranker",
  graph_keyword_rerank: "Graph + keyword + reranker",
  graph_keyword: "Graph + keyword",
  "keyword-proximity": "Keyword + term proximity",
  keyword: "Keyword",
  graph: "Graph",
  "graph_keyword_rerank-temporal": "Graph + keyword + reranker, temporal bonus",
  "graph_keyword-temporal": "Graph + keyword, temporal bonus",
  "keyword-temporal": "Keyword, temporal bonus",
  "graph-temporal": "Graph, temporal bonus",
};
const name = (variant) =>
  NAMES[variant] ?? variant.replace(/^ai_summary-(.+)$/, "AI summary ($1)");
const AREAS = {
  oncology_prostate: "Prostate cancer",
  oncology_other: "Other cancers",
  cardiology: "Heart",
  diabetes_metabolic: "Diabetes and metabolism",
  neurology: "Neurology",
  mental_health: "Mental health",
  pulmonology: "Lung",
  autoimmune: "Autoimmune",
  infections: "Infections",
};
const JUDGES = {
  "claude-opus-5-5": "Claude Opus 5.5",
  "gpt-6.1-sol": "GPT-6.1 Sol",
  "gemini-4-neon": "Gemini 4 Neon",
};
const judgeName = (judge) => JUDGES[judge] ?? judge;
const score = (value) => value.toFixed(3);
const signed = (value) => (value < 0 ? "−" : "+") + score(Math.abs(value));
const chance = (p) => (p < 0.001 ? "p < 0.001" : `p ${p.toFixed(3)}`);
const ranked = ({ variants }) =>
  variants.toSorted((a, b) => b.all.ndcg_10_fixed - a.all.ndcg_10_fixed);
const NAME_COLUMN = 198;

// The name of a row in the column left of the plot, in two lines when it is too wide for one.
function rowLabel(y, label) {
  const parts = wrapped(label, 12.5, NAME_COLUMN - 14, 2);
  return parts
    .map((part, n) =>
      text(LEFT, y + 4 + 16 * n - 8 * (parts.length - 1), part, "t lab"),
    )
    .join("");
}

// Horizontal axis with its gridlines and tick labels under the plot; bars stand on the first.
function axis(scale, ticks, top, bottom, format, baseline = true) {
  return ticks
    .map(
      (tick) =>
        line(
          scale(tick),
          top,
          scale(tick),
          bottom,
          baseline && tick === ticks[0] ? "axis" : "grid",
        ) + text(scale(tick), bottom + 17, format(tick), "t2 tick", "middle"),
    )
    .join("");
}

// The jury's score of every variant with the score of each judge alone. A variant that came after
// the jury and has the grades of one judge only gets that judge's dot and no bar, so that it
// stands next to nothing but the same judge's dots of the others.
function quality(jury, juryFirst) {
  const one = juryFirst?.judges[0];
  const known = one !== undefined && jury.judges.includes(one);
  const again = new Map(
    (juryFirst?.variants ?? []).map((row) => [row.name, row.all.ndcg_10_fixed]),
  );
  const rows = ranked(jury).map((row) => ({
    name: row.name,
    jury: row.all.ndcg_10_fixed,
    judges: Object.fromEntries(
      jury.judges.map((judge) => [judge, row.judge[judge].ndcg_10_fixed]),
    ),
  }));
  if (
    known &&
    rows.some(
      (row) =>
        again.has(row.name) &&
        Math.abs(again.get(row.name) - row.judges[one]) > 1e-9,
    )
  )
    throw new Error(
      `The scores of ${one} differ between comparison.json and the reading with the jury first. Write the comparison files again (research/approach-comparison.md, add a variant).`,
    );
  const later = known
    ? juryFirst.variants
        .filter((row) => !rows.some(({ name }) => name === row.name))
        .map((row) => ({
          name: row.name,
          judges: { [one]: row.all.ndcg_10_fixed },
        }))
        .sort((a, b) => b.judges[one] - a.judges[one])
    : [];
  // A later variant stands above the first variant that its judge scores lower.
  for (const row of later) {
    const below = rows.findIndex(
      (other) => other.judges[one] < row.judges[one],
    );
    rows.splice(below < 0 ? rows.length : below, 0, row);
  }
  // Only next to a later variant does its judge get a dot of its own; otherwise all dots are alike.
  const alone = later.length > 0;
  const others = alone ? jury.judges.filter((judge) => judge !== one) : [];
  const leads =
    rows[0].jury !== undefined &&
    jury.judges.every((judge) =>
      rows.every(
        (row) =>
          !(judge in row.judges) || row.judges[judge] <= rows[0].judges[judge],
      ),
    );
  // A lead the test does not carry is no lead: then the first two are named together.
  const second = rows.slice(1).find((row) => row.jury !== undefined);
  const tie =
    second &&
    jury.pairs.find(
      ({ a, b }) =>
        (a === rows[0].name && b === second.name) ||
        (a === second.name && b === rows[0].name),
    )?.ndcg_10_fixed;
  const level = leads && tie && tie.q >= 0.05;
  const top = (alone ? 120 : 100) + (level ? 17 : 0);
  const step = 46;
  const bottom = top + step * rows.length;
  const x0 = LEFT + NAME_COLUMN;
  const highest = Math.max(
    ...rows.flatMap((row) => [row.jury ?? 0, ...Object.values(row.judges)]),
  );
  const limit = Math.ceil(highest * 10 + 0.5) / 10;
  const scale = (value) => x0 + (value / limit) * (W - 90 - x0);
  const ticks = [];
  for (let tick = 0; tick < limit - 0.05; tick += 0.2) ticks.push(tick);
  const body = rows
    .map((row, i) => {
      const y = top + step * i + step / 2;
      const end = scale(Math.max(row.jury ?? 0, ...Object.values(row.judges)));
      return (
        rowLabel(y, name(row.name)) +
        (row.jury === undefined
          ? ""
          : bar(x0, y - 10, scale(row.jury) - x0, 20, "s1")) +
        others
          .filter((judge) => judge in row.judges)
          .map(
            (judge) =>
              `<circle cx="${px(scale(row.judges[judge]))}" cy="${y}" r="3.5" class="hollow"/>`,
          )
          .join("") +
        (alone
          ? dot(scale(row.judges[one]), y, "ink", 4)
          : jury.judges
              .map((judge) => dot(scale(row.judges[judge]), y, "ink", 4))
              .join("")) +
        (row.jury === undefined
          ? text(
              end + 12,
              y + 4,
              `one judge: ${score(row.judges[one])}`,
              "t2 small halo",
            )
          : text(end + 12, y + 4, score(row.jury), "t val halo"))
      );
    })
    .join("\n");
  // Named where one line holds it; several later variants, or a long name, are not.
  const named = `${name(later[0]?.name ?? "")} came after the jury: only ${judgeName(one)} graded it, so it has no bar.`;
  const came =
    later.length === 1 && textWidth(named, 12.5) <= W - 2 * LEFT
      ? named
      : `A variant without a bar came after the jury: only ${judgeName(one)} graded it.`;
  return figure({
    id: "quality",
    title: level
      ? `${name(rows[0].name)} and ${name(second.name)} score highest`
      : leads
        ? `${name(rows[0].name)} ranks best, for the jury and for each judge alone`
        : "Ranking quality by variant",
    subtitle: [
      `nDCG@10 on the ${jury.points} points of benchmark v1; 1 would be ten sources of grade 3.`,
      alone
        ? came
        : "Bar and number: the grades of the jury. Dots: the same score with the votes of one judge alone.",
      ...(level
        ? [
            `The first two cannot be told apart: ${chance(tie.q)}, corrected, over the journeys.`,
          ]
        : []),
    ],
    desc: rows
      .map((row) =>
        row.jury === undefined
          ? `${name(row.name)} ${score(row.judges[one])} for ${judgeName(one)} alone, not graded by the jury`
          : `${name(row.name)} ${score(row.jury)} (${jury.judges.map((judge) => score(row.judges[judge])).join(", ")} for ${jury.judges.map(judgeName).join(", ")})`,
      )
      .join("; "),
    height: bottom + 44,
    body:
      (alone
        ? legend(LEFT, 100 + (level ? 17 : 0), [
            { cls: "s1", label: "bar and number: the jury" },
            {
              cls: "ink",
              label: `${judgeName(one)} alone`,
              round: true,
              r: 4,
            },
            ...(others.length > 0
              ? [
                  {
                    cls: "hollow",
                    label:
                      others.length > 1
                        ? "another judge alone"
                        : `${judgeName(others[0])} alone`,
                    round: true,
                    r: 3.5,
                  },
                ]
              : []),
          ])
        : "") +
      axis(scale, ticks, top - 6, bottom + 4, (t) => t.toFixed(1)) +
      body,
  });
}

// Each variant against the next one in the ranking: the difference of every journey.
function journeys(jury, benchmark) {
  const rows = ranked(jury);
  const byJourney = Map.groupBy(benchmark.points, ({ journey }) => journey);
  const panels = rows.slice(0, -1).map((first, i) => {
    const second = rows[i + 1];
    const differences = [...byJourney.values()]
      .map(
        (points) =>
          points.reduce(
            (sum, { id }) =>
              sum +
              first.by_point[id].ndcg_10_fixed -
              second.by_point[id].ndcg_10_fixed,
            0,
          ) / points.length,
      )
      .sort((a, b) => b - a);
    const pair = jury.pairs.find(
      ({ a, b }) =>
        (a === first.name && b === second.name) ||
        (a === second.name && b === first.name),
    );
    const test = pair.ndcg_10_fixed;
    return {
      first,
      second,
      differences,
      q: test.q,
      mean: pair.a === first.name ? test.difference : -test.difference,
      higher:
        pair.a === first.name ? test.journeys_higher : test.journeys_lower,
    };
  });
  const all = panels.flatMap(({ differences }) => differences);
  const low = Math.floor(Math.min(...all, 0) / 0.2) * 0.2;
  const high = Math.ceil(Math.max(...all) / 0.2) * 0.2;
  const plot = 190;
  const rowHeight = plot + 86;
  const top = 152;
  const x0 = LEFT + 40;
  const gap = 28;
  const room = (count) => (W - LEFT - x0 - gap * (count - 1)) / count;
  const widest = Math.max(
    ...panels.flatMap(({ first, second }) => [
      textWidth(name(first.name), 12.5, true),
      textWidth(`against ${name(second.name)}`, 11.5),
    ]),
  );
  // Three panels side by side, or two where that fills the rows evenly or the names above a
  // panel need the room; a name too wide for that is cut.
  const wanted = [1, 2, 4].includes(panels.length) ? 2 : 3;
  const across = wanted === 3 && room(3) >= widest ? 3 : 2;
  const width = room(across);
  const ticks = [];
  for (let tick = low; tick < high + 0.01; tick += 0.2) ticks.push(tick);
  const bottom =
    top + rowHeight * (Math.ceil(panels.length / across) - 1) + plot;
  const body = panels
    .map(({ first, second, differences, q, mean, higher }, n) => {
      const i = n % across;
      const base = top + rowHeight * Math.floor(n / across);
      const y = (value) => base + ((high - value) / (high - low)) * plot;
      const left = x0 + i * (width + gap);
      const slot = Math.min(16, width / differences.length);
      return (
        text(
          left,
          base - 48,
          clipped(name(first.name), 12.5, width, true),
          "t head",
        ) +
        text(
          left,
          base - 31,
          clipped(`against ${name(second.name)}`, 11.5, width),
          "t2 small",
        ) +
        text(
          left,
          base - 14,
          `${signed(mean)} · ${chance(q)} · ${higher} of ${jury.journeys} higher`,
          "t2 small",
        ) +
        ticks
          .map(
            (tick) =>
              line(
                left,
                y(tick),
                left + width,
                y(tick),
                Math.abs(tick) < 1e-9 ? "axis" : "grid",
              ) +
              (i === 0
                ? text(
                    left - 8,
                    y(tick) + 4,
                    tick === 0 ? "0" : signed(tick).slice(0, 4),
                    "t2 tick",
                    "end",
                  )
                : ""),
          )
          .join("") +
        differences
          .map((d, k) =>
            Math.abs(d) < 1e-9
              ? ""
              : column(
                  left + k * slot + 1.5,
                  y(0),
                  y(0) - y(d),
                  slot - 3,
                  d > 0 ? "s1" : "neg",
                ),
          )
          .join("")
      );
    })
    .join("\n");
  return figure({
    id: "journeys",
    title: "Is a lead shared by the journeys?",
    subtitle: [
      "Difference in nDCG@10, each variant against the next one in the ranking. One column per journey,",
      "sorted. A lead counts when chance alone would rarely give it over the journeys (p, corrected).",
    ],
    desc: panels
      .map(
        ({ first, second, q, higher }) =>
          `${name(first.name)} against ${name(second.name)}: higher in ${higher} of ${jury.journeys} journeys, ${chance(q)}`,
      )
      .join("; "),
    height: bottom + 50,
    body:
      body +
      legend(x0, bottom + 30, [
        { cls: "s1", label: "the first variant is higher" },
        { cls: "neg", label: "the second is higher" },
      ]),
  });
}

function areas(jury) {
  const rows = ranked(jury);
  const keys = [
    ...Object.keys(AREAS).filter((area) => area in rows[0].disease_area),
    ...Object.keys(rows[0].disease_area).filter((area) => !(area in AREAS)),
  ];
  const value = (row, area) => row.disease_area[area].ndcg_10_fixed;
  const best = keys.map((area) =>
    rows.reduce((a, b) => (value(b, area) > value(a, area) ? b : a)),
  );
  const most = rows.reduce((a, b) =>
    best.filter((row) => row === b).length >
    best.filter((row) => row === a).length
      ? b
      : a,
  );
  const x0 = LEFT + NAME_COLUMN;
  const cell = (W - LEFT - x0 - 2 * (rows.length - 1)) / rows.length;
  // Many columns are narrow: the largest head in which every word of every name fits, and one
  // more line at the smallest.
  const sizes = { 12.5: "t head", 11: "t head dense", 10: "t head denser" };
  const size =
    [12.5, 11].find((candidate) =>
      rows.every((row) =>
        name(row.name)
          .split(" ")
          .every((word) => textWidth(word, candidate, true) <= cell),
      ),
    ) ?? 10;
  const heads = rows.map((row) =>
    wrapped(name(row.name), size, cell, size === 10 ? 5 : 4, true),
  );
  const top = 92 + 16 * Math.max(...heads.map((head) => head.length));
  const height = 30;
  const limit =
    Math.ceil(
      Math.max(...rows.flatMap((row) => keys.map((area) => value(row, area)))) *
        5,
    ) / 5;
  const stepOf = (v) => Math.round((v / limit) * (RAMP.length - 1));
  const body = [
    ...heads.flatMap((head, c) =>
      head.map((part, n) =>
        text(
          x0 + c * (cell + 2) + cell / 2,
          top - 12 - 16 * (head.length - 1 - n),
          part,
          sizes[size],
          "middle",
        ),
      ),
    ),
    ...keys.flatMap((area, r) => {
      const y = top + r * (height + 2);
      return [
        text(
          LEFT,
          y + 20,
          `${AREAS[area] ?? area} (${rows[0].disease_area[area].points})`,
          "t lab",
        ),
        ...rows.map((row, c) => {
          const step = stepOf(value(row, area));
          const x = x0 + c * (cell + 2);
          return (
            `<rect x="${px(x)}" y="${y}" width="${px(cell)}" height="${height}" rx="3" class="q${step}"/>` +
            (row === best[r]
              ? text(
                  x + cell / 2,
                  y + 20,
                  score(value(row, area)),
                  `val on${step}`,
                  "middle",
                )
              : "")
          );
        }),
      ];
    }),
  ];
  const bottom = top + keys.length * (height + 2) + 26;
  const strip = RAMP.map(
    (_, i) =>
      `<rect x="${x0 + i * 18}" y="${bottom - 9}" width="16" height="10" rx="2" class="q${i}"/>`,
  ).join("");
  return figure({
    id: "areas",
    title: `${name(most.name)} leads in ${best.filter((row) => row === most).length} of ${keys.length} disease areas`,
    subtitle: [
      "nDCG@10 by disease area, with the points of each area in brackets. The number marks the best",
      "variant of an area; with three to six points per area this describes and cannot carry a test.",
    ],
    desc: keys
      .map(
        (area) =>
          `${AREAS[area] ?? area}: ${rows.map((row) => `${name(row.name)} ${score(value(row, area))}`).join(", ")}`,
      )
      .join("; "),
    height: bottom + 22,
    body:
      body.join("\n") +
      text(x0 - 10, bottom, "0", "t2 tick", "end") +
      strip +
      text(
        x0 + RAMP.length * 18 + 6,
        bottom,
        `${limit.toFixed(1)} nDCG@10`,
        "t2 tick",
      ),
  });
}

// The first 10 of every point by grade: what fits to the right of the middle, the rest to the left.
function grades(jury) {
  const rows = ranked(jury);
  const count = (row, grade) => row.grades[grade];
  const reach = Math.max(
    ...rows.flatMap((row) => [
      count(row, 0) + count(row, 1),
      count(row, 2) + count(row, 3),
    ]),
  );
  const limit = Math.ceil(reach / 50) * 50;
  const top = 116;
  const step = 44;
  const bottom = top + step * rows.length;
  const x0 = LEFT + NAME_COLUMN;
  const middle = (x0 + W - LEFT) / 2;
  const unit = (W - LEFT - x0) / 2 / limit;
  const ticks = [];
  for (let tick = -Math.floor(limit / 100) * 100; tick <= limit; tick += 100)
    ticks.push(tick);
  const body = rows
    .map((row, i) => {
      const y = top + step * i + step / 2 - 10;
      const inner = { right: count(row, 2) * unit, left: count(row, 1) * unit };
      const outer = { right: count(row, 3) * unit, left: count(row, 0) * unit };
      return [
        rowLabel(y + 10, name(row.name)),
        `<rect x="${px(middle + 1)}" y="${y}" width="${px(Math.max(0, inner.right - 2))}" height="20" class="soft"/>`,
        bar(middle + inner.right + 1, y, outer.right, 20, "s1"),
        `<rect x="${px(middle - inner.left + 1)}" y="${y}" width="${px(Math.max(0, inner.left - 2))}" height="20" class="neutral"/>`,
        bar(middle - inner.left - 1, y, -outer.left, 20, "neg"),
        outer.right > 34
          ? text(
              middle + inner.right + outer.right - 7,
              y + 14,
              count(row, 3),
              "val onfill",
              "end",
            )
          : "",
        outer.left > 34
          ? text(
              middle - inner.left - outer.left + 7,
              y + 14,
              count(row, 0),
              "val onfill",
            )
          : "",
      ].join("");
    })
    .join("\n");
  const total = jury.points * 10;
  return figure({
    id: "grades",
    title: "What the first 10 hold, by grade",
    subtitle: [
      `The results in the first 10 of all ${jury.points} points, at most ${total} per variant, by the grade of the jury.`,
      "Fitting sources (grades 2 and 3) grow to the right, the others to the left.",
    ],
    desc: rows
      .map(
        (row) =>
          `${name(row.name)}: ${[3, 2, 1, 0].map((grade) => `grade ${grade} ${count(row, grade)}`).join(", ")}`,
      )
      .join("; "),
    height: bottom + 44,
    body:
      legend(LEFT, 96, [
        { cls: "neg", label: "0 wrong disease or phase" },
        { cls: "neutral", label: "1 right disease, generic" },
        { cls: "soft", label: "2 fits the context" },
        { cls: "s1", label: "3 fits the focus" },
      ]) +
      ticks
        .map(
          (tick) =>
            line(
              middle + tick * unit,
              top - 4,
              middle + tick * unit,
              bottom + 4,
              tick === 0 ? "axis" : "grid",
            ) +
            text(
              middle + tick * unit,
              bottom + 21,
              Math.abs(tick),
              "t2 tick",
              "middle",
            ),
        )
        .join("") +
      body,
  });
}

// Two values per row on one axis, joined by a line: `strong` is the one the row is read for and
// carries its number. A row without the other value gets its one dot.
function dumbbell({
  id,
  title,
  subtitle,
  rows,
  scale,
  ticks,
  format,
  labels,
  note,
  above,
}) {
  const top = 124;
  const step = 42;
  const bottom = top + step * rows.length;
  const body = rows
    .map(({ label, strong, soft }, i) => {
      const y = top + step * i + step / 2;
      const b = scale(strong);
      const a = soft === undefined ? b : scale(soft);
      const outside = b >= a ? 1 : -1;
      return (
        rowLabel(y, label) +
        (soft === undefined
          ? ""
          : line(a, y, b, y, "link") + dot(a, y, "soft")) +
        dot(b, y, "s1") +
        (above
          ? text(b, y - 12, format(strong), "t val halo", "middle")
          : text(
              b + outside * 12,
              y + 4,
              format(strong),
              "t val halo",
              outside > 0 ? "start" : "end",
            ))
      );
    })
    .join("\n");
  return figure({
    id,
    title,
    subtitle,
    desc: rows
      .map(
        ({ label, strong, soft }) =>
          `${label}: ${labels[0]} ${format(strong)}${soft === undefined ? "" : `, ${labels[1]} ${format(soft)}`}`,
      )
      .join("; "),
    height: bottom + 44,
    body:
      legend(LEFT + NAME_COLUMN, 104, [
        { cls: "s1", label: labels[0], round: true },
        { cls: "soft", label: labels[1], round: true },
      ]) +
      axis(scale, ticks, top - 4, bottom + 4, note ?? format, false) +
      body,
  });
}

function responseTime(snapshot, full) {
  const time = (ms) =>
    ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
  // A variant without an index on the snapshot has its time on the full database only.
  const names = Object.keys(full.variants);
  const x0 = LEFT + NAME_COLUMN;
  // Whole powers of ten around every time.
  const decades = names
    .flatMap((variant) => [
      snapshot.variants[variant]?.p50_ms,
      full.variants[variant].p50_ms,
    ])
    .filter((ms) => ms !== undefined)
    .map(Math.log10);
  const low = Math.floor(Math.min(...decades));
  const high = Math.max(low + 1, Math.ceil(Math.max(...decades)));
  const scale = (ms) =>
    x0 + ((Math.log10(ms) - low) / (high - low)) * (W - 80 - x0);
  const documents = (file) =>
    Math.max(
      ...Object.values(file.variants).map(
        ({ conditions }) => conditions.documents,
      ),
    ).toLocaleString("en-US");
  return dumbbell({
    id: "response-time",
    title: "Response time on the snapshot and on the full database",
    subtitle: [
      "Median time of a match_journey call, on a logarithmic scale: each step is ten times as long.",
      `At ${Math.max(...Object.values(full.variants).map(({ conditions }) => conditions.statement_timeout_ms)) / 1000} s the server stops a search.${names.some((variant) => !(variant in snapshot.variants)) ? " A variant with one dot has no index on the snapshot." : ""}`,
    ],
    rows: names
      .map((variant) => ({
        label: name(variant),
        strong: full.variants[variant].p50_ms,
        soft: snapshot.variants[variant]?.p50_ms,
      }))
      .sort((a, b) => a.strong - b.strong),
    scale,
    ticks: Array.from({ length: high - low + 1 }, (_, i) => 10 ** (low + i)),
    format: time,
    note: (ms) => (ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`),
    labels: [
      `full database, ${documents(full)} documents`,
      `snapshot, ${documents(snapshot)} documents`,
    ],
  });
}

function controlledPairs(file) {
  const groups = Object.values(file).filter(
    (group) => typeof group === "object",
  );
  const variants = Object.keys(groups[0]).filter((key) => key !== "not_passed");
  const sum = (variant, field) =>
    groups.reduce((total, group) => total + group[variant][field], 0);
  const x0 = LEFT + NAME_COLUMN;
  const limit =
    Math.ceil(
      Math.max(...variants.map((variant) => sum(variant, "titles_with_fact"))) /
        50,
    ) * 50;
  const scale = (value) => x0 + (value / limit) * (W - 70 - x0);
  const ticks = [];
  for (let tick = 0; tick <= limit; tick += 50) ticks.push(tick);
  return dumbbell({
    id: "controlled-pairs",
    title: "A fact the journey denies: what stays in the first 10",
    subtitle: [
      `Titles that name the fact, summed over the ${sum(variants[0], "pairs")} pairs of a journey and its copy with one fact changed.`,
      "The fewer stay when the journey denies the fact or does not have it, the better.",
    ],
    rows: variants
      .map((variant) => ({
        label: name(variant),
        strong: sum(variant, "titles_without"),
        soft: sum(variant, "titles_with_fact"),
      }))
      .sort((a, b) => a.strong - b.strong),
    scale,
    ticks,
    format: (value) => String(value),
    above: true,
    labels: [
      "the journey denies the fact or does not have it",
      "the journey has the fact",
    ],
  });
}

function flags(regrade) {
  const rows = ranked(regrade);
  const series = [
    {
      key: "wrong_disease_or_population",
      cls: "s1",
      label: "wrong disease or population",
    },
    {
      key: "wrong_phase_or_setting",
      cls: "s2",
      label: "wrong phase or setting",
    },
  ];
  const top = 124;
  const step = 46;
  const bottom = top + step * rows.length;
  const x0 = LEFT + NAME_COLUMN;
  const limit =
    Math.ceil(
      Math.max(
        ...rows.flatMap((row) => series.map(({ key }) => row.flags[key] ?? 0)),
      ) / 20,
    ) * 20;
  const scale = (value) => x0 + (value / limit) * (W - 80 - x0);
  const ticks = [];
  for (let tick = 0; tick <= limit; tick += 20) ticks.push(tick);
  const body = rows
    .map((row, i) => {
      const y = top + step * i + step / 2;
      return (
        rowLabel(y, name(row.name)) +
        series
          .map(({ key, cls }, k) => {
            const value = row.flags[key] ?? 0;
            const at = y - 13 + k * 14;
            return (
              bar(x0, at, scale(value) - x0, 12, cls) +
              text(scale(value) + 8, at + 10, value, "t val halo")
            );
          })
          .join("")
      );
    })
    .join("\n");
  return figure({
    id: "flags",
    title: "What the judge flagged in the first 10",
    subtitle: [
      `Results in the first 10 of all ${regrade.points} points that ${regrade.judges.map(judgeName).join(", ")} marked before it graded them,`,
      `of at most ${regrade.points * 10} per variant.`,
    ],
    desc: rows
      .map(
        (row) =>
          `${name(row.name)}: ${series.map(({ key, label }) => `${label} ${row.flags[key] ?? 0}`).join(", ")}`,
      )
      .join("; "),
    height: bottom + 44,
    body:
      legend(x0, 104, series) +
      axis(scale, ticks, top - 4, bottom + 4, (tick) => String(tick)) +
      body,
  });
}

// A result file that is not in the folder leaves out the figures that need it.
const maybe = (name) =>
  read(name).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
const [jury, regrade, juryFirst, snapshot, full, pairs, benchmark] =
  await Promise.all([
    read("comparison.json"),
    maybe("comparison-claude-opus-5-5.json"),
    maybe("comparison-claude-opus-5-5-jury-first.json"),
    maybe("latency-benchmark_v1.json"),
    maybe("latency-patient_journey_matcher.json"),
    maybe("controlled-pairs.json"),
    loadBenchmark(),
  ]);
const drawings = {
  quality: () => quality(jury, juryFirst),
  journeys: () => journeys(jury, benchmark),
  areas: () => areas(jury),
  grades: () => grades(jury),
  flags: regrade && (() => flags(regrade)),
  "response-time": snapshot && full && (() => responseTime(snapshot, full)),
  "controlled-pairs": pairs && (() => controlledPairs(pairs)),
};
const wanted = process.argv.slice(3);
for (const name of wanted)
  if (!drawings[name])
    throw new Error(
      `${name}: no such figure, or its result file is not in the folder`,
    );
const figures = Object.fromEntries(
  Object.entries(drawings)
    .filter(([name, draw]) => draw && (!wanted.length || wanted.includes(name)))
    .map(([name, draw]) => [name, draw()]),
);
await mkdir(new URL("figures/", dir), { recursive: true });
for (const [file, svg] of Object.entries(figures)) {
  await writeFile(new URL(`figures/${file}.svg`, dir), svg);
}
console.log(
  `${Object.keys(figures).length} figures written to ${fileURLToPath(new URL("figures/", dir))}`,
);
