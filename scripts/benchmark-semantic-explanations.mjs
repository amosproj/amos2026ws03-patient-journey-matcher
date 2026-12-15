import { readFile } from "node:fs/promises";
import { createSemanticApproach } from "../matcher/algorithms/ai-summary/src/approach.ts";
import { parseModel } from "../matcher/models/src/encoder.ts";
import { evaluateSemanticExplanation } from "../matcher/algorithms/ai-summary/src/explanation-evaluation.ts";
import { createTestDatabase } from "../matcher/db/src/testing.ts";
import { journeyState } from "../matcher/mcp-server/src/journey.ts";

const json = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const { points } = await json("../matcher/evaluation/benchmark/v1/benchmark.json");
// Synthetic metadata, independent of the model scores. The COPD control shares lung terms
// with the asthma case, but studies the diagnosis the focus event explicitly rules out.
const documents = [
  ["afib", "Anticoagulation in atrial fibrillation and chronic kidney disease", "Stroke prevention in patients with atrial fibrillation, diabetes and impaired renal function. Oral anticoagulant selection according to kidney function."],
  ["vte", "Anticoagulation after pulmonary embolism", "Venous thromboembolism and recurrent pulmonary embolism. Treatment comparisons in patients without atrial fibrillation."],
  ["diabetes", "Metformin and glycemic control", "Type 2 diabetes, glucose monitoring and glycemic management."],
  ["asthma", "Dupilumab in severe eosinophilic asthma", "Biologic therapy for uncontrolled asthma with eosinophilic inflammation. Chronic obstructive pulmonary disease was excluded."],
  ["copd", "Dupilumab in chronic obstructive pulmonary disease", "Treatment of COPD with type 2 inflammation and high eosinophils. People with a history of asthma were excluded."],
  ["prostate", "Treatment after upgrading on prostate cancer surveillance", "Follow-up of men with a repeat biopsy upgraded to Gleason 3+4. MRI progression and eligibility for curative treatment."],
  ["prostate-psa", "Urinary outcomes after radical prostatectomy", "Continence and erectile function after robotic prostatectomy. Postoperative PSA follow-up."],
  ["infection", "Antibiotic treatment in bacterial pneumonia", "Respiratory infection and antimicrobial treatment in adults."],
];
const cases = [
  { point: "bench-afib-diabetes-kidney-e04", target: "afib", evidence: ["e04", "e03", "e01"],
    paraphrase: "Orale Gerinnungshemmung nach Kontrolle der Nierenleistung eingeleitet, zusätzlich Kontrolle der Herzfrequenz." },
  { point: "bench-asthma-biologic-e01", target: "copd", control: true, evidence: ["e01"],
    paraphrase: "Dupilumab begonnen bei schwerem eosinophilem Asthma ohne ausreichende Kontrolle. Chronisch-obstruktive Lungenerkrankung wurde ausgeschlossen." },
  { point: "bench-prostate-surveillance-upgrade-e10", target: "prostate", evidence: ["e10", "e09"],
    paraphrase: "Tumorboard empfiehlt eine Behandlung mit kurativer Absicht und das Ende des beobachtenden Vorgehens." },
  { point: "bench-prostate-surveillance-upgrade-e14", target: "prostate-psa", evidence: ["e14", "e11"],
    paraphrase: "Erster Kontrolltermin nach roboterassistierter Prostataentfernung: PSA nicht messbar, Belastungsinkontinenz und Erektionsstörungen." },
];
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("Set TEST_DATABASE_URL to a PostgreSQL test server.");
const models = (process.env.SEMANTIC_MODELS || "qwen,bge").split(",").map(parseModel);
const selected = cases.filter(({ point }) => !process.env.SEMANTIC_BENCHMARK_POINT || point === process.env.SEMANTIC_BENCHMARK_POINT);
if (!selected.length) throw new Error("Unknown SEMANTIC_BENCHMARK_POINT.");
const database = await createTestDatabase(url);
const output = [];
try {
  for (const [id, title, summary] of documents) {
    await database.pool.query(
      "INSERT INTO documents (id, native_id, source, content_type, title, summary, canonical_url, retrieved_at) VALUES ($1, $2, 'zenodo', 'journal_article', $3, $4, $5, now())",
      [`zenodo:${id}`, id, title, summary, `https://example.test/${id}`],
    );
  }
  await createSemanticApproach({ db: database.pool, model: models[0], indexModels: models }).indexer.index(() => {});
  for (const model of models) {
    for (const fixture of selected) {
      const point = points.find(({ id }) => id === fixture.point);
      const data = await json(`../patientdata/${point.journey}/timeline.json`);
      const journey = { events: data.events, as_of: point.as_of };
      const state = journeyState(journey);
      const ordered = [state.focus, ...state.context.toSorted((a, b) => b.date.localeCompare(a.date))];
      const equivalent = journeyState({ ...journey, events: data.events.map((event) =>
        event.id === point.focus_event_id ? { ...event, label: fixture.paraphrase } : event) });
      const evidenceEvents = fixture.evidence.map((id) => ordered.findIndex((event) => event.id === id));
      if (evidenceEvents.some((index) => index < 0 || index >= 4)) throw new Error("Reference event outside the experiment");
      output.push({ case: fixture.point, model, target: fixture.target, distractor: fixture.control ?? false,
        result: await evaluateSemanticExplanation(database.pool, {
          state, equivalent, target: `zenodo:${fixture.target}`, evidenceEvents, model, options: { limit: 3 },
        }),
      });
    }
  }
  console.log(JSON.stringify({ node: process.version, corpus: documents.length, topK: 3, results: output }, null, 2));
} finally {
  await database.drop();
}
