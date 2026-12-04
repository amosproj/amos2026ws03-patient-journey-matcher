// Controlled pairs: a journey and a copy with one fact changed, matched at the date of that event,
// and copies that must change nothing (research/benchmarking-metrics/without-expert-grades.md).
// Needs an indexed database and no grades. All journeys, or the named ones:
//   node --env-file=.env scripts/controlled-pairs.mjs [Patient-11 Patient-12]
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApproaches, createFusions } from "../matcher/approaches/src/registry.ts";
import { createDocumentStore, createPool } from "../matcher/db/src/index.ts";
import { createDownloader } from "../matcher/download/src/downloader.ts";
import { matchJourneyInputSchema } from "../matcher/mcp-server/src/contract.ts";
import { createMatchService } from "../matcher/mcp-server/src/match.ts";

const data = path.join(fileURLToPath(new URL("../", import.meta.url)), "patientdata");
const chosen = process.argv.slice(2);
const journeys = chosen.length
  ? chosen
  : (await readdir(data))
      .filter((name) => /^Patient-\d+$/.test(name))
      .sort((a, b) => a.slice(8) - b.slice(8));

// The facts a script can change, the copy of the event without (or with) the fact, and the
// words by which a title names the fact.
function changes(event, earlier) {
  const { finding, genetics, psa_event, ...rest } = event.parameters ?? {};
  const found = [];
  if (/metast/i.test(finding ?? "") && !genetics) {
    const { bone_mets, lymph_node_mets, liver_mets, lymph_nodes, ...other } = rest;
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
              finding: "Multiple Knochenmetastasen (Wirbelsäule, Becken, Rippen)",
              bone_mets: true,
              lymph_node_mets: true,
            }
          : { ...other, finding: "Kein Nachweis von Fernmetastasen", lymph_nodes: "negative" },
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
        parameters: { ...rest, finding: "Keine pathogene Mutation nachgewiesen" },
      },
    });
  if (psa_event === "castration_resistance")
    found.push({
      kind: "fact",
      original_has_fact: true,
      names: /castrat\w*.resistan|CRPC|hormone.refractory|androgen.independent/i,
      event: {
        ...event,
        type: "followup",
        label: earlier.findLast(({ type }) => type === "followup")?.label ?? "Verlaufskontrolle unter ADT",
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
// Every matcher the server offers: the AI summary approach only with SEMANTIC_MODEL set.
const approaches = createApproaches({ db: pool, downloader: createDownloader() });
const matchers = [...approaches, ...createFusions(approaches)];
const algorithms = matchers.map(({ name }) => name);
const summary = Object.fromEntries(
  algorithms.map((algorithm) => [
    algorithm,
    { pairs: 0, passed: 0, titles_with_fact: 0, titles_without: 0, events: 0, same_other_id: 0, same_reversed: 0 },
  ]),
);
const failed = [];
try {
  const service = createMatchService(matchers, createDocumentStore(pool));
  const first10 = async (journey, as_of, algorithm) => {
    const answer = await service.matchJourney(
      matchJourneyInputSchema.parse({ journey: { ...journey, as_of }, algorithm, limit: 10 }),
    );
    if (answer.degraded) throw new Error(algorithm + " failed: " + answer.degraded_reason);
    return answer.results.map(({ source_id, title }) => ({ source_id, title }));
  };
  const ids = (results) => results.map(({ source_id }) => source_id).join(" ");
  for (const name of journeys) {
    const journey = JSON.parse(await readFile(path.join(data, name, "timeline.json"), "utf8"));
    const otherId = { ...journey, patient_id: journey.patient_id + "-copy" };
    const reversed = { ...journey, events: journey.events.toReversed() };
    for (const [index, event] of journey.events.entries()) {
      const pairs = changes(event, journey.events.slice(0, index));
      for (const algorithm of algorithms) {
        const total = summary[algorithm];
        const original = await first10(journey, event.date, algorithm);
        total.events++;
        if (ids(await first10(otherId, event.date, algorithm)) === ids(original)) total.same_other_id++;
        if (ids(await first10(reversed, event.date, algorithm)) === ids(original)) total.same_reversed++;
        for (const pair of pairs) {
          const copy = { ...journey, events: journey.events.with(index, pair.event) };
          const count = (results) => results.filter(({ title }) => pair.names.test(title ?? "")).length;
          const [there, changed] = [count(original), count(await first10(copy, event.date, algorithm))];
          const [withFact, without] = pair.original_has_fact ? [there, changed] : [changed, there];
          total.pairs++;
          total.titles_with_fact += withFact;
          total.titles_without += without;
          if (withFact > without) total.passed++;
          else failed.push(name + " " + event.id + " " + pair.kind + " " + algorithm);
        }
      }
    }
  }
} finally {
  await pool.end();
}
console.table(summary);
if (failed.length) console.log("Not passed:", failed.join(", "));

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
