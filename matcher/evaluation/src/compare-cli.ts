import { readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadBenchmark } from "./benchmark.ts";
import { compare, type Metric, TESTED } from "./compare.ts";
import { loadRun } from "./runs.ts";
import {
  gradedBy,
  judgeFlags,
  loadRulings,
  loadVotes,
  withLaterGrades,
} from "./votes.ts";

// Strict: an unknown flag, or a flag without its value, is an error and not a variant name.
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: "string" },
    benchmark: { type: "string" },
    rulings: { type: "string" },
    votes: { type: "string", multiple: true, default: [] },
    "jury-first": { type: "boolean", default: false },
  },
});
const {
  json: jsonFile,
  benchmark: benchmarkFile,
  rulings: rulingsFile,
  votes: votesFiles,
  "jury-first": juryFirst,
} = values;
const [votesFile] = votesFiles;
const [runsDir, ...chosen] = positionals;
// One votes file is one judge alone; three are the jury again, for what it never saw.
const laterJury = votesFiles.length === 3;
if (
  runsDir === undefined ||
  ![0, 1, 3].includes(votesFiles.length) ||
  (juryFirst && votesFiles.length !== 1) ||
  (rulingsFile !== undefined && !laterJury)
) {
  console.error(
    "Usage: pnpm compare <runs-dir> [variant...] [--votes FILE [--jury-first]] [--votes A --votes B --votes C [--rulings FILE]] [--json FILE] [--benchmark FILE]",
  );
  console.error(
    "<runs-dir> holds one folder per variant, each with one match_journey result per point;",
  );
  console.error(
    "all folders are compared, or the named ones in that order. The tables are Markdown.",
  );
  console.error(
    "--votes FILE scores with the grades of one judge alone, as votes-<judge>.json holds them;",
  );
  console.error(
    "with --jury-first a source the judge graded in the jury keeps the vote it gave there.",
  );
  console.error(
    "With the votes files of all three judges the jury's grades count, and a source the jury never",
  );
  console.error(
    "saw gets its grade by the rule of the jury; --rulings FILE holds what the fourth judge decided.",
  );
  process.exit(2);
}
const cwd = process.env.INIT_CWD ?? process.cwd();
const base = path.resolve(cwd, runsDir);
const benchmark = await loadBenchmark(
  benchmarkFile && path.resolve(cwd, benchmarkFile),
);
const names =
  chosen.length > 0
    ? chosen
    : (await readdir(base, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
const pointIds = benchmark.points.map(({ id }) => id);
const runs = new Map<string, Map<string, string[]>>();
for (const name of names) {
  runs.set(name, await loadRun(path.join(base, name), pointIds));
}
// The jury's grades, or those of one judge alone, which can cover variants the jury never saw,
// or the jury's grades with those its three judges gave later to what it never saw.
const votes = await Promise.all(
  votesFiles.map((file) => loadVotes(path.resolve(cwd, file))),
);
const result = compare(
  laterJury
    ? withLaterGrades(
        benchmark,
        votes,
        rulingsFile === undefined
          ? undefined
          : await loadRulings(path.resolve(cwd, rulingsFile)),
      )
    : votesFile === undefined
      ? benchmark
      : gradedBy(benchmark, votes[0], juryFirst),
  runs,
);
const oneJudge = votesFiles.length === 1;

const number = (value: number) => value.toFixed(3);
const signed = (value: number) =>
  (value < 0 ? "−" : "+") + number(Math.abs(value));
const chance = (p: number) => (p < 0.001 ? "<0.001" : p.toFixed(3));
function table(title: string, head: string[], rows: (string | number)[][]) {
  console.log(`\n**${title}**\n`);
  console.log(`| ${head.join(" | ")} |`);
  console.log(`|${head.map((_, i) => (i === 0 ? "---" : "---:")).join("|")}|`);
  for (const row of rows) console.log(`| ${row.join(" | ")} |`);
}

console.log(
  `${result.points} points of ${result.journeys} journeys, graded by ${result.judges.join(", ")}${oneJudge ? " alone" : ""}${laterJury ? ", with their later grades for the sources the jury never saw" : ""}`,
);
table(
  "Scores",
  [
    "Variant",
    "nDCG@10",
    ...Object.keys(result.variants[0]?.split ?? {}),
    "nDCG@10, best graded order",
    "Precision@5",
    "Off-target@10",
    "Judged@10",
    "Points without a fitting source",
  ],
  result.variants.map((v) => [
    v.name,
    number(v.all.ndcg_10_fixed),
    ...Object.values(v.split).map((s) => number(s.ndcg_10_fixed)),
    number(v.all.ndcg_10),
    number(v.all.precision_5),
    number(v.all.off_target_10),
    number(v.all.judged_10),
    v.without_fit,
  ]),
);
const labels: Record<(typeof TESTED)[number], string> = {
  ndcg_10_fixed: "nDCG@10",
  precision_5: "Precision@5",
  off_target_10: "Off-target@10",
};
for (const metric of TESTED) {
  table(
    `Difference in ${labels[metric]}, tested over the journeys`,
    [
      "First − second",
      "Difference",
      ...Object.keys(result.variants[0]?.split ?? {}),
      "Journeys higher / lower",
      "p",
      "p, corrected",
    ],
    result.pairs.map((pair) => {
      const test = pair[metric];
      return [
        `${pair.a} − ${pair.b}`,
        signed(test.difference),
        ...Object.values(test.split).map(signed),
        `${test.journeys_higher} / ${test.journeys_lower}`,
        chance(test.p),
        chance(test.q),
      ];
    }),
  );
}
if (!oneJudge) {
  table(
    "nDCG@10 with the votes of one judge alone",
    ["Variant", "Jury", ...result.judges],
    result.variants.map((v) => [
      v.name,
      number(v.all.ndcg_10_fixed),
      ...result.judges.map((judge) => number(v.judge[judge].ndcg_10_fixed)),
    ]),
  );
  table(
    "Difference in nDCG@10 with the votes of one judge alone (corrected p)",
    ["First − second", ...result.judges],
    result.pairs.map((pair) => [
      `${pair.a} − ${pair.b}`,
      ...result.judges.map(
        (judge) =>
          `${signed(pair.judge[judge].difference)} (${chance(pair.judge[judge].q)})`,
      ),
    ]),
  );
}
const groups = (
  title: string,
  key: "disease_area" | "edge_case",
  metric: Metric,
) =>
  table(
    title,
    ["Group (points)", ...result.variants.map((v) => v.name)],
    Object.entries(result.variants[0]?.[key] ?? {}).map(([group, first]) => [
      `${group} (${first.points})`,
      ...result.variants.map((v) => number(v[key][group][metric])),
    ]),
  );
groups("nDCG@10 by disease area", "disease_area", "ndcg_10_fixed");
groups("Off-target@10 by disease area", "disease_area", "off_target_10");
groups("nDCG@10 by edge case of the journey", "edge_case", "ndcg_10_fixed");
table(
  "The first 10 of all points by grade",
  ["Variant", "3", "2", "1", "0", "No grade", "Empty lists"],
  result.variants.map((v) => [
    v.name,
    ...["3", "2", "1", "0", "none"].map((grade) => v.grades[grade]),
    v.empty,
  ]),
);
if (oneJudge) {
  table(
    "The first 10 of all points by what the judge flagged",
    ["Variant", ...judgeFlags],
    result.variants.map((v) => [
      v.name,
      ...judgeFlags.map((flag) => v.flags[flag] ?? 0),
    ]),
  );
}
const sources = [
  ...new Set(result.variants.flatMap((v) => Object.keys(v.sources))),
].sort();
table(
  "The first 10 of all points by data source: results (mean grade)",
  ["Variant", ...sources],
  result.variants.map((v) => [
    v.name,
    ...sources.map((source) =>
      v.sources[source]
        ? `${v.sources[source].results} (${v.sources[source].mean_grade.toFixed(2)})`
        : "0",
    ),
  ]),
);
table(
  "Sources no other variant has in its first 10",
  ["Variant", "Grade 2 or 3", "Grade 3"],
  result.variants.map((v) => [v.name, v.alone.fitting, v.alone.grade_3]),
);
table(
  "Overlap of two first 10 (Jaccard, mean over the points)",
  ["Variants", "Overlap"],
  result.pairs.map((pair) => [`${pair.a}, ${pair.b}`, number(pair.overlap)]),
);
for (const v of result.variants) {
  if (v.all.judged_10 < 1) {
    console.log(
      `\n${v.name}: ${v.grades.none} results in a first 10 have no grade and count as 0. Grade them before comparing.`,
    );
  }
}

if (jsonFile !== undefined) {
  const rounded = (_: string, value: unknown) =>
    typeof value === "number" ? Math.round(value * 1e6) / 1e6 : value;
  await writeFile(
    path.resolve(cwd, jsonFile),
    `${JSON.stringify(result, rounded, 2)}\n`,
  );
}
