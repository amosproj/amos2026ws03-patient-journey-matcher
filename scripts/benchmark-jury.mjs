// Benchmark v1 (#90): the grades of the pooled documents from three judges. `blind` writes what
// the judges see, `combine` turns their votes into one grade per point and document, `alone`
// keeps the votes of one judge for variants that came after the jury. The rule and how the
// judges ran: research/benchmark-dataset.md.
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  krippendorffOrdinal,
  weightedKappa,
} from "../matcher/evaluation/src/agreement.ts";
import {
  benchmarkPath,
  loadBenchmark,
} from "../matcher/evaluation/src/benchmark.ts";
import { judgeFlags } from "../matcher/evaluation/src/votes.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const json = async (file) => JSON.parse(await readFile(file, "utf8"));
const write = async (file, data) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    typeof data === "string" ? data : `${JSON.stringify(data, null, 2)}\n`,
  );
};
const key = (point, source) =>
  createHash("sha256")
    .update(`benchmark-v1:${point}:${source}`)
    .digest("hex")
    .slice(0, 10);

const [command, out, ...judgeFiles] = process.argv.slice(2);
if (!["blind", "combine", "alone"].includes(command) || !out)
  throw Error(
    "Usage: DATABASE_URL=... node scripts/benchmark-jury.mjs blind OUT | combine OUT JUDGE.json... [--adjudication FILE] | alone OUT JUDGE.json",
  );
const benchmark = await loadBenchmark();

// OUT/pairs.json: per point the journey up to as_of and every pooled document
// (OUT/pool/<algorithm>/<point>.json), with title and abstract only, under a
// key that hides where it came from. OUT/keys.json maps the keys back.
async function blind() {
  const { createPool } = await import(
    pathToFileURL(path.join(root, "matcher/db/src/index.ts"))
  );
  const db = createPool(process.env.DATABASE_URL);
  const pooled = new Map(benchmark.points.map(({ id }) => [id, new Set()]));
  const poolDir = path.join(out, "pool");
  for (const algorithm of await readdir(poolDir)) {
    for (const point of benchmark.points) {
      const file = path.join(poolDir, algorithm, `${point.id}.json`);
      const { results } = await json(file);
      for (const { source_id } of results) pooled.get(point.id).add(source_id);
    }
  }
  const keys = {};
  const points = [];
  try {
    for (const point of benchmark.points) {
      const ids = [...pooled.get(point.id)];
      const { rows } = await db.query(
        "SELECT id, title, coalesce(summary, '') AS summary FROM documents WHERE id = ANY($1)",
        [ids],
      );
      const { events } = await json(
        path.join(root, "patientdata", point.journey, "timeline.json"),
      );
      const candidates = rows
        .map(({ id, title, summary }) => {
          const doc = key(point.id, id);
          keys[`${point.id}/${doc}`] = id;
          return { doc, title, summary: summary.slice(0, 3000) };
        })
        .sort((a, b) => a.doc.localeCompare(b.doc));
      points.push({
        point: point.id,
        as_of: point.as_of,
        focus_event_id: point.focus_event_id,
        events: events
          .filter(({ date }) => date <= point.as_of)
          .map(({ id, date, type, label, parameters }) => ({
            id,
            date,
            type,
            label,
            parameters,
          })),
        context: point.context,
        candidates,
      });
    }
  } finally {
    await db.end();
  }
  await write(path.join(out, "pairs.json"), { points });
  await write(path.join(out, "keys.json"), keys);
  const pairs = points.reduce((n, p) => n + p.candidates.length, 0);
  console.log(`${pairs} pairs for ${points.length} points`);
}

// A vote that breaks a rule of the scale, such as a grade above 0 for a
// document the judge itself flagged as about another disease.
const breaksScale = ({ flags = {}, grade }) =>
  (flags.wrong_disease_or_population && grade > 0) ||
  ((flags.lab_only || flags.insufficient) && grade > 1);

// Each judge file: { judge, model, votes: [{ point, doc, flags, evidence, grade }] }.
// The rule: three votes within one grade of each other, none breaking the
// scale, give their median. Any other pair goes to a fourth judge, whose
// grades come with --adjudication; without them, combine lists those pairs in
// OUT/adjudicate.json and stops.
async function combine() {
  const flag = judgeFiles.indexOf("--adjudication");
  const adjudicationFile = flag === -1 ? undefined : judgeFiles[flag + 1];
  const judges = await Promise.all(
    judgeFiles.filter((_, i) => flag === -1 || i < flag).map((f) => json(f)),
  );
  if (judges.length !== 3)
    throw Error("combine needs exactly three judge files");
  const keys = await json(path.join(out, "keys.json"));
  const { points } = await json(path.join(out, "pairs.json"));
  const adjudicated = adjudicationFile
    ? new Map(
        (await json(adjudicationFile)).votes.map((v) => [
          `${v.point}/${v.doc}`,
          v,
        ]),
      )
    : new Map();
  const units = [];
  const open = [];
  const grades = new Map();
  for (const { point, candidates } of points) {
    for (const { doc, title } of candidates) {
      const id = `${point}/${doc}`;
      const votes = judges.map(({ votes }) => {
        const vote = votes.find((v) => v.point === point && v.doc === doc);
        if (!vote) throw Error(`A judge has no vote for ${id}`);
        return vote;
      });
      const values = votes.map(({ grade }) => grade);
      units.push(values);
      const sorted = values.toSorted((a, b) => a - b);
      const agreed = sorted[2] - sorted[0] <= 1 && !votes.some(breaksScale);
      const ruling = adjudicated.get(id);
      if (!agreed && !ruling) {
        open.push({
          point,
          doc,
          title,
          votes: votes.map(({ grade, flags, evidence }) => ({
            grade,
            flags,
            evidence,
          })),
        });
        continue;
      }
      grades.set(id, {
        point,
        source_id: keys[id],
        title,
        grade: agreed ? sorted[1] : ruling.grade,
        votes: Object.fromEntries(
          judges.map(({ model }, i) => [model, values[i]]),
        ),
        ...(agreed
          ? {}
          : {
              adjudicated: true,
              adjudicator: ruling.adjudicator,
              reason: ruling.reason,
            }),
      });
    }
  }
  if (open.length > 0) {
    await write(path.join(out, "adjudicate.json"), { pairs: open });
    console.log(
      `${open.length} pairs need the fourth judge: ${path.join(out, "adjudicate.json")}`,
    );
    return;
  }
  // The expected ranking: by grade, then by the mean vote, then by id.
  const mean = (g) => Object.values(g.votes).reduce((s, v) => s + v, 0) / 3;
  for (const point of benchmark.points) {
    point.judgments = [...grades.values()]
      .filter((g) => g.point === point.id)
      .sort(
        (a, b) =>
          b.grade - a.grade ||
          mean(b) - mean(a) ||
          a.source_id.localeCompare(b.source_id),
      )
      .map(({ point: _, ...g }, index) => ({ ...g, rank: index + 1 }));
  }
  const pairs = units.length;
  const models = judges.map(({ model }) => model);
  const kappas = [
    [0, 1],
    [0, 2],
    [1, 2],
  ].map(([i, j]) => ({
    judges: `${models[i]} / ${models[j]}`,
    kappa: weightedKappa(
      units.map((u) => u[i]),
      units.map((u) => u[j]),
    ),
  }));
  benchmark.agreement = {
    pairs,
    judges: models,
    all_three_equal:
      units.filter((u) => u[0] === u[1] && u[1] === u[2]).length / pairs,
    adjudicated: [...grades.values()].filter((g) => g.adjudicated).length,
    krippendorff_alpha_ordinal: krippendorffOrdinal(units),
    weighted_kappa: kappas,
  };
  await write(fileURLToPath(benchmarkPath), benchmark);
  console.log(JSON.stringify(benchmark.agreement, null, 2));
}

// A judge that agrees with its own earlier grades less than two judges of the jury agree with
// each other (`agreement` in benchmark.json) does not count as the same judge.
const MIN_KAPPA = 0.88;

// The votes of one judge of the jury alone, for the pairs of OUT: kept in votes-<model>.json
// next to benchmark.json, so that a variant the jury never saw can be scored by this judge
// (research/approach-comparison.md). JUDGE.json is the judge's file as for `combine`, with a
// vote for every pair of OUT, which holds the whole pool of each point: a pair the judge graded
// before, in that file or else in the jury, shows how far it agrees with itself. Under MIN_KAPPA
// nothing is written. A vote that is already in the file stays; the other votes are added.
async function alone() {
  if (judgeFiles.length !== 1)
    throw Error("alone needs exactly one judge file");
  const { model, votes } = await json(judgeFiles[0]);
  if (!benchmark.agreement?.judges.includes(model))
    throw Error(`${model} is not a judge of the jury`);
  const keys = await json(path.join(out, "keys.json"));
  const { points } = await json(path.join(out, "pairs.json"));
  const file = new URL(`votes-${model}.json`, benchmarkPath);
  const stored = await readFile(file, "utf8").then(JSON.parse, () => undefined);
  const kept = new Map(
    Object.entries(stored?.points ?? {}).flatMap(([point, list]) =>
      list.map((vote) => [`${point}/${vote.source_id}`, vote]),
    ),
  );
  // What the judge said about a pair before: in its own file, else in the jury.
  const before = new Map(
    benchmark.points.flatMap(({ id, judgments }) =>
      judgments.map(({ source_id, votes }) => [
        `${id}/${source_id}`,
        votes[model],
      ]),
    ),
  );
  for (const [pair, { grade }] of kept) before.set(pair, grade);
  const again = [];
  const added = new Map(benchmark.points.map(({ id }) => [id, []]));
  for (const { point, candidates } of points) {
    for (const { doc } of candidates) {
      const vote = votes.find((v) => v.point === point && v.doc === doc);
      if (!vote) throw Error(`The judge has no vote for ${point}/${doc}`);
      const pair = `${point}/${keys[`${point}/${doc}`]}`;
      if (before.has(pair)) again.push([vote.grade, before.get(pair)]);
      if (kept.has(pair)) continue;
      added.get(point).push({
        source_id: keys[`${point}/${doc}`],
        grade: vote.grade,
        flags: judgeFlags.filter((flag) => vote.flags?.[flag]).join(" "),
        evidence: vote.evidence,
      });
    }
  }
  const agreement = {
    pairs: again.length,
    same_grade: again.filter(([a, b]) => a === b).length / again.length,
    within_one_grade:
      again.filter(([a, b]) => Math.abs(a - b) <= 1).length / again.length,
    weighted_kappa: weightedKappa(
      again.map(([a]) => a),
      again.map(([, b]) => b),
    ),
  };
  console.log(JSON.stringify(agreement, null, 2));
  if (!(agreement.weighted_kappa >= MIN_KAPPA))
    throw Error(
      `The judge agrees with its earlier grades at a weighted kappa under ${MIN_KAPPA}: nothing written`,
    );
  await write(fileURLToPath(file), {
    version: 1,
    benchmark: "v1",
    judge: model,
    about:
      stored?.about ??
      `The grades of the judge ${model} alone, with the flags it set, for the sources of benchmark v1 and of variants that came after its jury. How they were made: research/approach-comparison.md.`,
    // Of the first round, against the votes the judge gave in the jury.
    agreement: stored?.agreement ?? agreement,
    points: Object.fromEntries(
      benchmark.points.map(({ id }) => [
        id,
        [...(stored?.points[id] ?? []), ...added.get(id)].sort(
          (a, b) => b.grade - a.grade || a.source_id.localeCompare(b.source_id),
        ),
      ]),
    ),
  });
  const count = [...added.values()].reduce((n, list) => n + list.length, 0);
  console.log(`${count} votes added to ${fileURLToPath(file)}`);
}

if (command === "blind") await blind();
else if (command === "alone") await alone();
else await combine();
