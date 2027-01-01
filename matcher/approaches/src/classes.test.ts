import { readdirSync, readFileSync } from "node:fs";
import type { JourneyEvent, Matcher, MatchOptions } from "@matcher/core";
import { createTestDatabase, testDatabaseUrl } from "@matcher/db/testing";
import { describe, expect, test, vi } from "vitest";
import classDiagnoses from "../data/class-diagnoses.json" with { type: "json" };
import {
  createClassMatcher,
  patientClasses,
  readClassFilter,
} from "./classes.ts";

function event(label: string, parameters?: JourneyEvent["parameters"]) {
  return { id: label, type: "finding", label, date: "2026-01-01", parameters };
}

/** The classes of a whole journey of patientdata/. */
function classesOf(journey: string) {
  const { events } = JSON.parse(
    readFileSync(
      new URL(`../../../patientdata/${journey}/timeline.json`, import.meta.url),
      "utf8",
    ),
  );
  return patientClasses({ focus: events.at(-1), context: events.slice(0, -1) });
}

test.each([
  [
    "Bench-AFib-Diabetes-Kidney",
    [
      "atrial_fibrillation",
      "chronic_kidney_disease",
      "hypertension",
      "type2_diabetes",
    ],
  ],
  ["Bench-Depression-Recurrent", ["depression"]],
  ["Bench-HIV-New-Diagnosis", ["hiv"]],
  ["Bench-Asthma-Biologic", ["asthma"]],
  // codes in parentheses, beside other diagnoses
  [
    "Stroke",
    [
      "atrial_fibrillation",
      "epilepsy",
      "hypercholesterolemia",
      "hypertension",
      "stroke",
    ],
  ],
  // secondary diagnoses in text only
  [
    "Holdout-Colorectal",
    ["colorectal_cancer", "hypertension", "type2_diabetes"],
  ],
  // diagnoses in text only, without a code
  ["Patient-1", ["prostate_cancer"]],
  ["Crohn", ["inflammatory_bowel_disease"]],
  // no topic file on it
  ["Bench-Wilson-Disease", []],
])("finds the classes of all diagnoses of %s", (journey, classes) => {
  expect(classesOf(journey)).toEqual(classes);
});

const classesOfEvent = (
  label: string,
  parameters?: JourneyEvent["parameters"],
) => patientClasses({ focus: event(label, parameters), context: [] });

test.each([
  [
    "with side and certainty",
    { icd_10: ["C50.4 L", "E11.20 G"] },
    ["breast_cancer", "type2_diabetes"],
  ],
  ["certainty before the side", { icd_code: "C50.4 G L" }, ["breast_cancer"]],
  [
    "with a mark, without the dot",
    { icd_codes: ["U07.1!", "C504"] },
    ["breast_cancer", "covid_19"],
  ],
  [
    "several in one text",
    { icd_secondary: "F41.1, I10.00" },
    ["anxiety_disorders", "hypertension"],
  ],
  [
    "before the name",
    { secondary_diagnoses: ["I10.00 Arterielle Hypertonie"] },
    ["hypertension"],
  ],
  [
    "suspected and past ones, as in text",
    { icd_10: ["C61 V", "F41.1 Z"] },
    ["anxiety_disorders", "prostate_cancer"],
  ],
  ["none that is excluded", { icd_10: "C61 A" }, []],
  [
    "none marked as excluded beside it",
    { icd_code: "F41.1", icd_certainty: "A" },
    [],
  ],
  [
    "in fields of other names",
    { ICD_10: "c61", primary_icd_code: "C50.4LG" },
    ["breast_cancer", "prostate_cancer"],
  ],
  [
    "in parentheses",
    { known_conditions: ["Hypertonie seit 2024 (I10.00)"] },
    ["hypertension"],
  ],
  ["nothing else", { icd_10: [61, null, "Befund"], icd_o: "8500/3" }, []],
])("reads codes %s", (_, parameters, classes) => {
  expect(classesOfEvent("Befund", parameters)).toEqual(classes);
});

test.each([
  ["Kein Prostatakarzinom", "C61"],
  ["Prostatakarzinom ausgeschlossen", "C61"],
  ["Vater mit Prostatakarzinom", "C61"],
  ["Keine Pneumonie", "J18.9"],
])("does not read the code of what the text rules out: %s", (label, code) => {
  expect(classesOfEvent(label, { icd_code: code })).toEqual([]);
});

test("a later exclusion also ends a class found by code", () => {
  const code = { ...event("Befund", { icd_10: "C61" }), date: "2025-01-01" };
  expect(
    patientClasses({
      focus: event("Prostatakarzinom ausgeschlossen"),
      context: [code],
    }),
  ).toEqual([]);
});

test.each([
  ["K50.9", "Colitis ulcerosa ausgeschlossen", "inflammatory_bowel_disease"],
  ["G44.2", "Migräne ausgeschlossen", "migraine"],
  ["C18.9", "Rektumkarzinom ausgeschlossen", "colorectal_cancer"],
])("keeps %s when a later event says: %s", (icd_code, label, name) => {
  const earlier = { ...event("Befund", { icd_code }), date: "2025-01-01" };
  expect(patientClasses({ focus: event(label), context: [earlier] })).toEqual([
    name,
  ]);
});

test.each<[string, string, JourneyEvent["parameters"], string[]]>([
  [
    "only the one ruled out of several",
    "Kein Prostatakarzinom",
    { icd_codes: ["C61", "I10"] },
    ["hypertension"],
  ],
  [
    "one ruled out beside a confirmed one",
    "Asthma gesichert; Prostatakarzinom ausgeschlossen",
    { icd_codes: ["C61", "J45.9"] },
    ["asthma"],
  ],
  [
    "one excluded by a field",
    "Befund",
    { icd_code: "C61", icd_certainty: "A" },
    [],
  ],
  [
    "one of a relative in the diagnosis",
    "Befund",
    { icd_code: "C61", diagnosis: "Vater mit Prostatakarzinom" },
    [],
  ],
  [
    "one excluded in any order",
    "Befund",
    { icd_10: ["C50.4 A L", "C61 A ausgeschlossen"] },
    [],
  ],
  [
    "one ruled out in its own text",
    "Befund",
    { assessment: "Keine Pneumonie (J18.9), Hypertonie (I10.00)" },
    ["hypertension"],
  ],
])("drops %s", (_, label, parameters, classes) => {
  expect(classesOfEvent(label, parameters)).toEqual(classes);
});

test.each<[string, string, JourneyEvent["parameters"], string[]]>([
  [
    "the code left beside an excluded one",
    "Kein Prostatakarzinom",
    { icd_codes: ["C61 A", "I10 G"] },
    ["hypertension"],
  ],
  [
    "secondary diagnoses without a dot",
    "Befund",
    { secondary_diagnoses: ["I10", "E11 Diabetes"] },
    ["hypertension", "type2_diabetes"],
  ],
  [
    "a code beside an empty diagnosis",
    "Befund",
    { diagnosis: "", icd_code: "I10" },
    ["hypertension"],
  ],
  [
    "each sentence alone",
    "Befund",
    {
      assessment:
        "Keine Pneumonie (J18.9). Kein Asthma (J45.9). Hypertonie (I10.00)",
    },
    ["hypertension"],
  ],
  [
    "a code after a negated sentence",
    "Befund",
    { assessment: "Keine Pneumonie (J18.9). I10.00" },
    ["hypertension"],
  ],
  [
    "a code without a dot in parentheses after the diagnosis",
    "Befund",
    { comorbidities: ["Hypertonie (I10)", "Diabetes (E11, F41)"] },
    ["anxiety_disorders", "hypertension", "type2_diabetes"],
  ],
  [
    "a code in the line after a negated or a relative's one",
    "Befund",
    {
      assessment:
        "Keine Pneumonie (J18.9);Asthma (J45.9)\nMutter: Mammakarzinom (C50.4)\nHypertonie (I10.00)",
    },
    ["asthma", "hypertension"],
  ],
  [
    "comorbidities beside an excluded diagnosis",
    "Befund",
    { icd_code: "C61", icd_certainty: "A", comorbid_icd_codes: ["I10 G"] },
    ["hypertension"],
  ],
  [
    "the diagnosis of the label if only one of its codes is excluded",
    "Mammakarzinom",
    { icd_codes: ["C61 A", "C50.4 G"] },
    ["breast_cancer"],
  ],
])("keeps %s", (_, label, parameters, classes) => {
  expect(classesOfEvent(label, parameters)).toEqual(classes);
});

test.each<[string, JourneyEvent["parameters"]]>([
  ["a relative", { assessment: "Mutter: Mammakarzinom (C50.4)" }],
  ["a field on what was excluded", { excluded: "Pneumonie (J18.9)" }],
  ["a field on something else", { notes: "Vater (I10.00)" }],
  ["a negated disease", { assessment: "Kein Asthma (J45.9)" }],
  ["an excluded secondary diagnosis", { secondary_diagnoses: ["C50.4 A"] }],
  [
    "a relative named in the line above",
    { assessment: "Mutter:\nMammakarzinom (C50.4)" },
  ],
  [
    "a code ruled out in another field",
    {
      diagnosis: "Mammakarzinom (C50.4)",
      icd_code: "C50.4",
      icd_certainty: "A",
    },
  ],
  [
    "words that look like codes",
    { assessment: "Vitamin D50 erhöht, Variante E11 und G43 im Labor" },
  ],
])("does not read the code of %s", (_, parameters) => {
  expect(classesOfEvent("Befund", parameters)).toEqual([]);
});

test("does not read the label of a code that is excluded", () => {
  const excluded = event("Mammakarzinom", { icd_code: "C50.4 A" });
  expect(
    patientClasses({ focus: { ...excluded, type: "diagnosis" }, context: [] }),
  ).toEqual([]);
});

test("does not read the codes of a family history", () => {
  const relative = {
    ...event("Befund", { icd_code: "C61" }),
    type: "family_history",
  };
  expect(
    patientClasses({ focus: event("Befund"), context: [relative] }),
  ).toEqual([]);
  expect(
    classesOfEvent("Befund", { family_history: "Mutter (C50.4)" }),
  ).toEqual([]);
});

test.each<
  [string, JourneyEvent["parameters"], string, JourneyEvent["parameters"]]
>([
  ["a text", { icd_code: "C61" }, "Prostatakarzinom ausgeschlossen", {}],
  ["its code", { icd_code: "C61" }, "Befund", { icd_code: "C61 A" }],
  ["a wider code", { icd_code: "C61.9" }, "Befund", { icd_code: "C61 A" }],
  [
    "one of several codes",
    { icd_codes: ["C61"] },
    "Befund",
    { icd_codes: ["C61 A", "R52 G"] },
  ],
])(
  "%s ends a code of the same or an earlier day",
  (_, code, label, parameters) => {
    const exclusion = event(label, parameters);
    for (const date of ["2025-01-01", exclusion.date]) {
      const recorded = { ...event("Kontrolle", code), date };
      expect(patientClasses({ focus: exclusion, context: [recorded] })).toEqual(
        [],
      );
    }
  },
);

test("a code of the same day in the event that rules out another disease stays", () => {
  expect(
    classesOfEvent("Asthma (DD COPD ausgeschlossen)", {
      diagnosis: "Asthma bronchiale",
      icd_code: "J45.15",
    }),
  ).toEqual(["asthma"]);
});

test("a diagnosis confirmed after its exclusion counts", () => {
  const excluded = {
    ...event("Befund", { icd_code: "C61 A" }),
    date: "2025-01-01",
  };
  expect(
    patientClasses({
      focus: event("Kontrolle", { icd_code: "C61" }),
      context: [excluded],
    }),
  ).toEqual(["prostate_cancer"]);
});

test("diagnosis_status also excludes a code in the diagnosis, not the comorbidities", () => {
  expect(
    classesOfEvent("Befund", {
      diagnosis: "F41.1",
      diagnosis_status: "excluded",
      comorbidities: ["I10"],
    }),
  ).toEqual(["hypertension"]);
});

test("a relative's code says nothing about the patient's diagnosis", () => {
  const parameters = {
    diagnosis: "Mammakarzinom",
    family_icd_code: "C61 A",
  };
  expect(classesOfEvent("Befund", parameters)).toEqual(["breast_cancer"]);
});

test.each<[string, JourneyEvent["parameters"], string[]]>([
  ["the other side", { icd_code: "C50.4 R A" }, ["breast_cancer"]],
  [
    "the other side in a field",
    { icd_code: "C50.4 R", icd_certainty: "A" },
    ["breast_cancer"],
  ],
  ["the same side", { icd_code: "C50.4 L A" }, []],
  ["both sides", { icd_code: "C50.4 B A" }, []],
  ["no side", { icd_code: "C50.4 A" }, []],
])("ruling out %s of a code of the left side", (_, parameters, classes) => {
  const left = {
    ...event("Befund", { icd_code: "C50.4 L" }),
    date: "2025-01-01",
  };
  expect(
    patientClasses({ focus: event("Kontrolle", parameters), context: [left] }),
  ).toEqual(classes);
});

test("keeps the confirmed side beside the excluded one", () => {
  expect(
    classesOfEvent("Befund", { icd_codes: ["C50.4 L G", "C50.4 R A"] }),
  ).toEqual(["breast_cancer"]);
});

test.each([
  { icd_certainty: "a" },
  { icd_certainty: "ausgeschlossen" },
  { icd_certainty: "ruled_out" },
  { diagnosis_status: "ausgeschlossen" },
  { diagnosis_status: "refuted" },
])("reads %o as excluded", (parameters) => {
  expect(classesOfEvent("Befund", { icd_code: "C61", ...parameters })).toEqual(
    [],
  );
});

test.each(["father_icd_code", "relative_icd_code", "familienanamnese_icd"])(
  "does not read %s as the patient's",
  (name) => {
    for (const code of ["C61", "C61 A"])
      expect(
        classesOfEvent("Befund", { diagnosis: "Mammakarzinom", [name]: code }),
      ).toEqual(["breast_cancer"]);
  },
);

test.each<[string, JourneyEvent["parameters"]]>([
  ["Befund", { icd_code: "C61" }],
  ["Befund", { diagnosis: "Prostatakarzinom" }],
  ["Prostatakarzinom", {}],
])(
  "a planned diagnosis is none, but keeps an earlier one: %s %o",
  (label, parameters) => {
    const planned = {
      ...event(label, {
        ...parameters,
        diagnosis_status: "planned",
        comorbidities: ["I10"],
      }),
      type: "diagnosis",
    };
    const earlier = {
      ...event("Befund", { icd_code: "C61" }),
      date: "2025-01-01",
    };
    const later = { ...event("Kontrolle"), date: "2026-02-01" };
    expect(patientClasses({ focus: planned, context: [] })).toEqual([
      "hypertension",
    ]);
    for (const state of [
      { focus: planned, context: [earlier] },
      { focus: later, context: [earlier, planned] },
    ])
      expect(patientClasses(state)).toEqual([
        "hypertension",
        "prostate_cancer",
      ]);
  },
);

test("the code of a field on what was excluded ends an earlier one, not a relative's", () => {
  const earlier = {
    ...event("Befund", { icd_codes: ["C61", "I10"] }),
    date: "2025-01-01",
  };
  const classes = (name: string) =>
    patientClasses({
      focus: event("Kontrolle", { [name]: "C61" }),
      context: [earlier],
    });
  expect(classes("excluded_icd_code")).toEqual(["hypertension"]);
  expect(classes("family_excluded_icd_code")).toEqual([
    "hypertension",
    "prostate_cancer",
  ]);
});

test.each([
  ["Kein Hinweis auf Progress des Lungenkarzinoms", "C34.1", "lung_cancer"],
  ["No evidence of recurrent breast cancer", "C50.4", "breast_cancer"],
  ["Mammakarzinom, Rezidiv ausgeschlossen", "C50.4", "breast_cancer"],
  [
    "Kein Anhalt für einen Schub des Morbus Crohn",
    "K50.9",
    "inflammatory_bowel_disease",
  ],
])("a good follow-up keeps the disease: %s", (label, icd_code, name) => {
  const earlier = { ...event("Befund", { icd_code }), date: "2025-01-01" };
  for (const parameters of [{ icd_code }, {}])
    expect(
      patientClasses({ focus: event(label, parameters), context: [earlier] }),
    ).toEqual([name]);
});

test.each<[string, JourneyEvent["parameters"], string[]]>([
  [
    "a list",
    { comorbidities: ["Arterielle Hypertonie", "Epilepsie"] },
    ["epilepsy", "hypertension"],
  ],
  [
    "those not negated",
    { secondary_diagnoses: "Arterielle Hypertonie, keine Epilepsie" },
    ["hypertension"],
  ],
  [
    "none of a relative",
    { secondary_diagnoses: "Vater mit Prostatakarzinom" },
    [],
  ],
  ["none of a relative's field", { family_conditions: "Epilepsie" }, []],
  ["no differential diagnoses", { differential_diagnoses: ["Epilepsie"] }, []],
  ["no metastases as a cancer", { secondary_diagnoses: "Lebermetastasen" }, []],
  [
    "none whose code is excluded",
    { secondary_diagnoses: ["Mammakarzinom C50.4 A"] },
    [],
  ],
])("reads secondary diagnoses by name: %s", (_, parameters, classes) => {
  expect(classesOfEvent("Befund", parameters)).toEqual(classes);
});

test.each<[string, JourneyEvent["parameters"]]>([
  ["Epilepsie ausgeschlossen", {}],
  ["Befund", { icd_code: "G40 A" }],
  ["Befund", { comorbidities: "Keine Epilepsie" }],
])("a later %s %o ends a secondary diagnosis", (label, parameters) => {
  const earlier = {
    ...event("Aufnahme", { comorbidities: "Epilepsie, Hypertonie" }),
    date: "2025-01-01",
  };
  const exclusion = event(label, parameters);
  expect(patientClasses({ focus: exclusion, context: [earlier] })).toEqual([
    "hypertension",
  ]);
  // and counts again when it is recorded after that
  const again = {
    ...event("Kontrolle", { comorbidities: "Epilepsie" }),
    date: "2026-02-01",
  };
  expect(
    patientClasses({ focus: again, context: [earlier, exclusion] }),
  ).toEqual(["epilepsy", "hypertension"]);
});

test.each<[string, JourneyEvent["parameters"]]>([
  ["Diabetes mellitus Typ 2", {}],
  ["Aufnahme", { comorbidities: "Diabetes mellitus Typ 2" }],
])(
  "ruling out one form in another event keeps the disease: %s %o",
  (label, parameters) => {
    const earlier = {
      ...event(label, parameters),
      type: "diagnosis",
      date: "2025-01-01",
    };
    const classes = (exclusion: JourneyEvent["parameters"]) =>
      patientClasses({
        focus: event("Befund", exclusion),
        context: [earlier],
      });
    for (const form of [
      { icd_code: "E11.20 A" },
      { icd_code: "E11.20", icd_certainty: "A" },
      { icd_codes: ["E11.20 A", "R52 G"] },
    ])
      expect(classes(form)).toEqual(["type2_diabetes"]);
    expect(classes({ icd_code: "E11 A" })).toEqual([]);
  },
);

test.each([
  ["E14.90", ["type1_diabetes", "type2_diabetes"]],
  ["I15.0", ["hypertension"]],
  ["K29.5", ["peptic_ulcer_disease"]],
  ["K30", ["peptic_ulcer_disease"]],
  ["M48.06", ["low_back_pain"]],
  ["M54.3", ["low_back_pain"]],
  ["N87.1", ["cervical_cancer"]],
  ["K22.7", ["gerd"]],
  ["E79.0", ["gout"]],
])("knows the code %s", (icd_code, classes) => {
  expect(classesOfEvent("Befund", { icd_code })).toEqual(classes);
});

test("has the diagnoses of every disease with a topic file", () => {
  const topics = readdirSync(
    new URL("../../../crawler/topics", import.meta.url),
  )
    .filter((file) => file.endsWith(".yaml") && !file.startsWith("general_"))
    .map((file) => file.slice(0, -".yaml".length));
  expect(Object.keys(classDiagnoses).sort()).toEqual(topics.sort());
});

test("keeps atrial fibrillation out of the arrhythmias other than it", () => {
  expect(classesOfEvent("Vorhofflimmern", { icd_code: "I48.0" })).toEqual([
    "atrial_fibrillation",
  ]);
});

test.each([
  ["reads", {}, {}, ["anxiety_disorders"]],
  ["skips a future", { valid_at: "2027-01-01" }, {}, []],
  ["skips an ended", { invalid_at: "2025-06-01" }, {}, []],
  ["skips a not yet confirmed", {}, { date_confirmed: "2027-01-01" }, []],
  ["skips a relative's", { fact: "Der Vater hat eine Angststörung" }, {}, []],
])("%s diagnosis code of a patient graph", (_, edge, attributes, classes) => {
  const graph = {
    nodes: [
      {
        uuid: "p",
        name: "Patient",
        labels: ["Entity", "Patient"],
        attributes: { icd_code: "C61" },
      },
      {
        uuid: "d",
        name: "Befund",
        labels: ["Entity", "Diagnosis"],
        attributes: { icd_code: "F41.1", ...attributes },
      },
    ],
    edges: [
      {
        uuid: "e",
        name: "HAS_DIAGNOSIS",
        source_node_uuid: "p",
        target_node_uuid: "d",
        fact: "Der Patient hat eine Diagnose",
        valid_at: "2025-01-01",
        ...edge,
      },
    ],
  };
  expect(
    patientClasses({ focus: event("Kontrolle"), context: [], graph }),
  ).toEqual(classes);
});

test("CLASS_FILTER is off unless it is 1; Make passes an unset variable as empty", () => {
  expect(readClassFilter({})).toBe(false);
  expect(readClassFilter({ CLASS_FILTER: "" })).toBe(false);
  expect(readClassFilter({ CLASS_FILTER: "0" })).toBe(false);
  expect(readClassFilter({ CLASS_FILTER: " 1 " })).toBe(true);
  expect(() => readClassFilter({ CLASS_FILTER: "yes" })).toThrow(
    "CLASS_FILTER",
  );
});

const url = testDatabaseUrl();
describe.skipIf(!url)("with a database", () => {
  test("passes on the patient's classes that documents have, else none", async () => {
    const database = await createTestDatabase(url ?? "");
    try {
      const match = vi.fn<Matcher["match"]>(async () => []);
      const matcher = createClassMatcher(database.pool, { match });
      const options: MatchOptions = { limit: 5, publishedFrom: "2020-01-01" };
      const searched = async (icd: string) => {
        const state = { focus: event("Befund", { icd }), context: [] };
        await matcher.match(state, options);
        expect(match).toHaveBeenLastCalledWith(
          state,
          expect.objectContaining(options),
        );
        return match.mock.lastCall?.[1].classes;
      };
      expect(await searched("C61")).toBeUndefined();

      await database.pool.query(
        `INSERT INTO documents (id, source, native_id, content_type, title, canonical_url, retrieved_at)
         VALUES ('pubmed:1', 'pubmed', '1', 'journal_article', 'Prostate', 'https://example.org/1', now())`,
      );
      await database.pool.query(
        `INSERT INTO document_classes (document_id, class, probability, classifier)
         VALUES ('pubmed:1', 'prostate_cancer', 0.9, 'test'), ('pubmed:1', 'gout', 0.1, 'test')`,
      );
      expect(await searched("C61, F41.1")).toEqual(["prostate_cancer"]);
      expect(await searched("F41.1")).toBeUndefined();
      expect(await searched("R52")).toBeUndefined();
    } finally {
      await database.drop();
    }
  });
});
