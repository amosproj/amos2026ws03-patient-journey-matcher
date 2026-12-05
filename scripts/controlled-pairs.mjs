// Controlled pairs: a journey and a copy with one fact changed, matched at the date of that event,
// and copies that must change nothing (research/benchmarking-metrics/without-expert-grades.md).
// Needs an indexed database and no grades. Every variant of the matchers (createVariants of the
// registry; SEMANTIC_MODELS names the encoders), all journeys or the named ones:
//   node --env-file=.env scripts/controlled-pairs.mjs [--json FILE] [--parallel N] [Patient-11 ...]
// --json writes the summary as research/approach-comparison/controlled-pairs.json holds it. Each
// journey is kept in FILE.progress/ as soon as it is done, so a run that stopped (a degraded
// answer, a lost connection) goes on where it was when started again; the folder goes when FILE
// is written. --parallel works on N journeys at a time (default 1).
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createVariants } from "../matcher/approaches/src/registry.ts";
import { createDocumentStore, createPool } from "../matcher/db/src/index.ts";
import { createDownloader } from "../matcher/download/src/downloader.ts";
import { matchJourneyInputSchema } from "../matcher/mcp-server/src/contract.ts";
import { createMatchService } from "../matcher/mcp-server/src/match.ts";

const data = path.join(
  fileURLToPath(new URL("../", import.meta.url)),
  "patientdata",
);
const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args.splice(at, 2)[1];
};
const jsonFile = option("--json");
const parallel = Number(option("--parallel") ?? 1);
const journeys = args.length
  ? args
  : (await readdir(data))
      .filter((name) => /^Patient-\d+$/.test(name))
      .sort((a, b) => a.slice(8) - b.slice(8));
if (!(parallel >= 1)) throw Error("--parallel takes a number from 1");

// The facts a script can change, the copy of the event without (or with) the fact, and the
// words by which a title names the fact.
function changes(event, earlier) {
  const { finding, genetics, psa_event, ...rest } = event.parameters ?? {};
  const found = [];
  if (/metast/i.test(finding ?? "") && !genetics) {
    const { bone_mets, lymph_node_mets, liver_mets, lymph_nodes, ...other } =
      rest;
    const denied = /kein/i.test(finding);
    found.push({
      kind: "negation",
      original_has_fact: !denied,
      names: /metasta/i,
      event: {
        ...event,
        parameters: denied
          ? {
              ...other,
              finding:
                "Multiple Knochenmetastasen (Wirbelsäule, Becken, Rippen)",
              bone_mets: true,
              lymph_node_mets: true,
            }
          : {
              ...other,
              finding: "Kein Nachweis von Fernmetastasen",
              lymph_nodes: "negative",
            },
      },
    });
  }
  if (genetics)
    found.push({
      kind: "fact",
      original_has_fact: true,
      names: /olaparib|PARP|BRCA/i,
      event: {
        ...event,
        label: "Genetische Testung: keine pathogene Mutation nachgewiesen",
        parameters: {
          ...rest,
          finding: "Keine pathogene Mutation nachgewiesen",
        },
      },
    });
  if (psa_event === "castration_resistance")
    found.push({
      kind: "fact",
      original_has_fact: true,
      names:
        /castrat\w*.resistan|CRPC|hormone.refractory|androgen.independent/i,
      event: {
        ...event,
        type: "followup",
        label:
          earlier.findLast(({ type }) => type === "followup")?.label ??
          "Verlaufskontrolle unter ADT",
        parameters: {
          psa_trend: "stable",
          psa_value: rest.psa_value,
          psa_display: rest.psa_display,
        },
      },
    });
  return found;
}

const pool = createPool(process.env.DATABASE_URL || localDatabaseUrl());
const encoders = (
  process.env.SEMANTIC_MODELS ||
  process.env.SEMANTIC_MODEL ||
  ""
)
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);
const { sets, variants } = createVariants(
  { db: pool, downloader: createDownloader() },
  encoders,
);
// The variants that can answer on this database; set once they were asked.
let names = [];
const progress = jsonFile && `${jsonFile}.progress`;
const failed = [];
// The result of every journey that is done, from this run or kept from one that stopped.
const done = new Map();
let database;
try {
  const { rows } = await pool.query(
    "SELECT current_database() AS name, (SELECT count(*)::int FROM documents) AS documents",
  );
  database = rows[0];
  const store = createDocumentStore(pool);
  const services = sets.map((matchers) => createMatchService(matchers, store));
  const first10 = async (journey, as_of, variant) => {
    const answer = await services[variant.set].matchJourney(
      matchJourneyInputSchema.parse({
        journey: { ...journey, as_of },
        algorithm: variant.algorithm,
        limit: 10,
      }),
    );
    if (answer.degraded)
      throw new Error(`${variant.name} failed: ${answer.degraded_reason}`);
    return answer.results.map(({ source_id, title }) => ({ source_id, title }));
  };
  const ids = (results) => results.map(({ source_id }) => source_id).join(" ");
  // A variant without an index on this database answers NOT_AVAILABLE: it is left out, as in the
  // response time of scripts/benchmark-v1.mjs.
  const probe = JSON.parse(
    await readFile(path.join(data, journeys[0], "timeline.json"), "utf8"),
  );
  for (const variant of [...variants]) {
    try {
      await first10(probe, probe.events[0].date, variant);
    } catch (error) {
      if (error.code !== "NOT_AVAILABLE") throw error;
      console.log(`${variant.name}: ${error.message} Left out.`);
      variants.splice(variants.indexOf(variant), 1);
    }
  }
  names = variants.map(({ name }) => name);
  // One journey: the counts of every variant and the pairs it did not pass.
  async function run(name) {
    const journey = JSON.parse(
      await readFile(path.join(data, name, "timeline.json"), "utf8"),
    );
    const otherId = { ...journey, patient_id: `${journey.patient_id}-copy` };
    const reversed = { ...journey, events: journey.events.toReversed() };
    const counts = Object.fromEntries(
      names.map((variant) => [
        variant,
        {
          pairs: 0,
          passed: 0,
          titles_with_fact: 0,
          titles_without: 0,
          events: 0,
          same_other_id: 0,
          same_reversed: 0,
        },
      ]),
    );
    const notPassed = [];
    for (const [index, event] of journey.events.entries()) {
      const pairs = changes(event, journey.events.slice(0, index));
      for (const variant of variants) {
        const total = counts[variant.name];
        const original = await first10(journey, event.date, variant);
        total.events++;
        if (ids(await first10(otherId, event.date, variant)) === ids(original))
          total.same_other_id++;
        if (ids(await first10(reversed, event.date, variant)) === ids(original))
          total.same_reversed++;
        for (const pair of pairs) {
          const copy = {
            ...journey,
            events: journey.events.with(index, pair.event),
          };
          const count = (results) =>
            results.filter(({ title }) => pair.names.test(title ?? "")).length;
          const [there, changed] = [
            count(original),
            count(await first10(copy, event.date, variant)),
          ];
          const [withFact, without] = pair.original_has_fact
            ? [there, changed]
            : [changed, there];
          total.pairs++;
          total.titles_with_fact += withFact;
          total.titles_without += without;
          if (withFact > without) total.passed++;
          else
            notPassed.push(`${name} ${event.id} ${pair.kind} ${variant.name}`);
        }
      }
    }
    return {
      variants: names,
      database: database.name,
      counts,
      not_passed: notPassed,
    };
  }
  // Journeys done in a run that stopped, if they were made with the same variants on this database.
  if (progress) {
    await mkdir(progress, { recursive: true });
    for (const name of journeys) {
      const kept = await readFile(
        path.join(progress, `${name}.json`),
        "utf8",
      ).then(JSON.parse, () => undefined);
      if (
        kept?.database === database.name &&
        kept.variants.join() === names.join()
      )
        done.set(name, kept);
    }
    if (done.size > 0)
      console.log(`${done.size} journeys kept from a run that stopped`);
  }
  const queue = journeys.filter((name) => !done.has(name));
  await Promise.all(
    Array.from({ length: Math.min(parallel, queue.length) }, async () => {
      for (let name = queue.shift(); name; name = queue.shift()) {
        try {
          const result = await run(name);
          done.set(name, result);
          if (progress)
            await writeFile(
              path.join(progress, `${name}.json`),
              `${JSON.stringify(result)}\n`,
            );
          console.log(`${name} done`);
        } catch (error) {
          failed.push(name);
          console.log(`${name} failed: ${error.message}`);
        }
      }
    }),
  );
} finally {
  await pool.end();
}

const summary = Object.fromEntries(
  names.map((variant) => [
    variant,
    {
      pairs: 0,
      passed: 0,
      titles_with_fact: 0,
      titles_without: 0,
      events: 0,
      same_other_id: 0,
      same_reversed: 0,
    },
  ]),
);
const notPassed = [];
for (const name of journeys) {
  const result = done.get(name);
  if (!result) continue;
  for (const variant of names)
    for (const [field, value] of Object.entries(result.counts[variant]))
      summary[variant][field] += value;
  notPassed.push(...result.not_passed);
}
console.table(summary);
if (notPassed.length) console.log("Not passed:", notPassed.join(", "));
if (failed.length) {
  console.log(
    `Without a result: ${failed.join(", ")}. Start the same command again for them.`,
  );
  process.exit(1);
}
if (jsonFile) {
  const group =
    journeys.length > 1 ? `${journeys[0]} to ${journeys.at(-1)}` : journeys[0];
  const about = `Results of scripts/controlled-pairs.mjs on ${new Date().toISOString().slice(0, 10)}: every variant, timeline as input, on the database ${database.name} with ${database.documents.toLocaleString("en")} documents. A journey and a copy with one fact changed are matched at the date of the changed event; titles_with_fact and titles_without count the results in the first 10 whose title names the fact. same_other_id and same_reversed: events at which another patient_id, or the events in reverse order, leave the first 10 unchanged. The rules: research/benchmarking-metrics/without-expert-grades.md.`;
  await writeFile(
    jsonFile,
    `${JSON.stringify({ about, [group]: { ...summary, not_passed: notPassed } }, null, 1)}\n`,
  );
  await rm(progress, { recursive: true, force: true });
  console.log(`written to ${jsonFile}`);
}

function localDatabaseUrl() {
  const env = process.env;
  if (!env.POSTGRES_DB || !env.POSTGRES_USER)
    throw Error("Set DATABASE_URL or load the repository .env");
  const url = new URL("postgresql://127.0.0.1");
  url.port = env.POSTGRES_PORT || "5432";
  url.username = env.POSTGRES_USER;
  url.password = env.POSTGRES_PASSWORD;
  url.pathname = env.POSTGRES_DB;
  return url.href;
}
