import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { conditionTerm, eventTerms, eventWords, isGeneric } from "./terms.ts";

test("translates German words, spells out abbreviations and keeps drug names", () => {
  const terms = eventTerms({
    label: "Verlaufskontrolle unter ADT + Olaparib",
    parameters: {
      psa_trend: "rising",
      psa_value: 6.4,
      psa_display: "6,4 ng/ml",
    },
  });

  expect(terms).toEqual([
    "follow up",
    "androgen deprivation therapy",
    "olaparib",
    "rising",
  ]);
});

test("splits compounds and snake_case values, and adds true flags by name", () => {
  const terms = eventTerms({
    label: "Ganzkörper-CT: Knochenmetastasen",
    parameters: {
      decision: "adt_plus_parp_inhibitor",
      bone_mets: true,
      liver_mets: false,
    },
  });

  expect(terms).toEqual([
    "whole body",
    "ct",
    "bone metastases",
    "androgen deprivation therapy",
    "parp",
    "inhibitor",
    "bone",
    "metastases",
  ]);
});

test("passes unknown words through and drops function words and numbers", () => {
  expect(eventTerms({ label: "Kontrolle nach 3 Zyklen Lutetium" })).toEqual([
    "monitoring",
    "cycle",
    "lutetium",
  ]);
});

test("leaves out a stable PSA trend", () => {
  // found papers on stable disease under a therapy (#58)
  expect(
    eventTerms({ label: "PSA-Kontrolle", parameters: { psa_trend: "stable" } }),
  ).toEqual(["psa", "monitoring"]);
});

test("passes through words named like built-in object properties", () => {
  expect(eventTerms({ label: "constructor" })).toEqual(["constructor"]);
});

test("translates other German words to their English MeSH heading", () => {
  expect(eventTerms({ label: "Herzinsuffizienz mit Husten" })).toEqual([
    "heart failure",
    "cough",
  ]);
});

test("takes a German MeSH name of several words as one term", () => {
  expect(eventWords({ label: "Rheumatoide Arthritis" })).toEqual([
    { word: "rheumatoide arthritis", term: "arthritis rheumatoid" },
  ]);
});

test("keeps the translation of the list", () => {
  // MeSH: prostatic neoplasms
  expect(eventTerms({ label: "Prostatakarzinom" })).toEqual([
    "prostate cancer",
  ]);
});

test("standardizes abbreviations and groups compound imaging names", () => {
  // MeSH: pulmonary disease chronic obstructive
  expect(eventTerms({ label: "COPD, PET-CT" })).toEqual([
    "chronic obstructive pulmonary disease",
    "pet ct",
  ]);
});

test("does not translate a negated word", () => {
  expect(eventWords({ label: "Keine Herzinsuffizienz" })).toEqual([
    { word: "keine", term: null },
    { word: "herzinsuffizienz", term: null, negated: true },
  ]);
});

test("tells what became of each word", () => {
  expect(eventWords({ label: "Kontrolle nach 3 Zyklen Lutetium" })).toEqual([
    { word: "kontrolle", term: "monitoring" },
    { word: "nach", term: null },
    { word: "3", term: null },
    { word: "zyklen", term: "cycle" },
    { word: "lutetium", term: "lutetium" },
  ]);
});

test("leaves out negated findings, up to the end of their clause", () => {
  const terms = eventTerms({
    label: "PSMA-PET/CT",
    parameters: {
      finding: "Lokalrezidiv in der Prostataloge, keine Fernmetastasen",
      lymph_nodes: "negative",
      r_status: "R0",
    },
  });

  expect(terms).toEqual(["psma pet ct", "local recurrence", "prostate bed"]);
  expect(eventTerms({ label: "Kein Nachweis von Fernmetastasen" })).toEqual([]);
  expect(
    eventTerms({
      label: "Knochenmetastasen ohne Schmerzen (Leber unauffällig)",
    }),
  ).toEqual(["bone metastases"]);
});

test('lets "nicht" negate the next searched word, or cancel a negation', () => {
  const terms = (label: string) => eventTerms({ label });

  expect(terms("PSA nicht nachweisbar nach Prostatektomie")).toEqual([
    "psa",
    "prostatectomy",
  ]);
  expect(terms("Nicht metastasiertes Prostatakarzinom")).toEqual([
    "prostate cancer",
  ]);
  expect(terms("PSA nicht mehr nachweisbar")).toEqual(["psa"]);
  expect(terms("Prostatakarzinom nicht in den Samenblasen")).toEqual([
    "prostate cancer",
  ]);
  expect(terms("BRCA2-Mutation nicht ausgeschlossen")).toEqual([
    "brca2",
    "mutation",
  ]);
  expect(terms("Knochenmetastasen nicht sicher ausgeschlossen")).toEqual([
    "bone metastases",
  ]);
});

test("takes a listed phrase as one negation", () => {
  expect(eventTerms({ label: "Lymphknoten nicht befallen" })).toEqual([]);
  expect(
    eventTerms({ label: "Prostatakarzinom, frei von Fernmetastasen" }),
  ).toEqual(["prostate cancer"]);
});

test("marks the words of a negated finding", () => {
  expect(eventWords({ label: "Rezidiv, keine Fernmetastasen" })).toEqual([
    { word: "rezidiv", term: "recurrence" },
    { word: "keine", term: null },
    { word: "fernmetastasen", term: null, negated: true },
  ]);
});

test("does not carry a negation over to the next text", () => {
  const terms = eventTerms({
    label: "Staging",
    parameters: { finding: "kein Lymphknotenbefall", bone_mets: true },
  });

  expect(terms).toEqual(["staging", "bone", "metastases"]);
});

test("leaves out who took part in a tumor board", () => {
  expect(
    eventTerms({
      label: "Tumorkonferenz: RPE",
      parameters: { participants: ["urologie", "strahlentherapie"] },
    }),
  ).toEqual(["tumor board", "radical prostatectomy"]);
});

test("tells generic terms from medical ones", () => {
  expect(
    ["rising", "initial", "follow up", "tumor board"].map(isGeneric),
  ).toEqual([true, true, true, true]);
  expect(["psa", "radiotherapy", "bone metastases"].map(isGeneric)).toEqual([
    false,
    false,
    false,
  ]);
});

// patientdata/ words searched as they are; a new one fails: translate or skip it, or add it here
const UNCHANGED =
  "abdomen abiraterone active alt alternative ap ast bilateral biochemical bone brca2 cabazitaxel castrate castration chemotherapy concurrent ct ct1c ct2a ct2b ct3a deceased declining depot disease docetaxel eau enzalutamide expected extended flare gleason goserelin inhibitor initial intention isup latitude ldh liver lymph management molecular multiple mutation nadir node olaparib oncology open pain parp patient phosphatase primary progression propel prostatectomy psa psycho pt2 pt2c radical radiotherapy recurrence resistance retropubic rising s3 salvage screening short staging stampede suppressed surveillance terminal testing testosterone vinci".split(
    " ",
  );

test("translates or skips every German word of the synthetic journeys", () => {
  const journeys = new URL("../../../../patientdata/", import.meta.url);
  const unchanged = new Set<string>();
  for (const patient of readdirSync(journeys)) {
    if (!patient.startsWith("Patient-")) continue;
    const timeline = JSON.parse(
      readFileSync(new URL(`${patient}/timeline.json`, journeys), "utf8"),
    );
    for (const event of timeline.events) {
      for (const { word, term } of eventWords(event)) {
        if (term === word) unchanged.add(word);
      }
    }
  }

  expect([...unchanged].sort()).toEqual(
    [...UNCHANGED, "pi rads", "psma pet ct", "radium 223"].sort(),
  );
});

test("groups medical names before applying negation and respects clause boundaries", () => {
  expect(eventTerms({ label: "not radiation therapy, NSCLC" })).toEqual([
    "non small cell lung cancer",
  ]);
  expect(eventTerms({ label: "radiation, therapy" })).toEqual([
    "radiation",
    "therapy",
  ]);
  expect(
    eventTerms({ label: "non-small-cell lung carcinoma (NSCLC)" }),
  ).toEqual(["non small cell lung cancer"]);
  expect(
    eventTerms({
      label: "Brustkrebs",
      parameters: { diagnosis: "Mammakarzinom" },
    }),
  ).toEqual(["breast cancer"]);
});

test("lets a longer German MeSH name win over the lists, numbers included", () => {
  expect(eventTerms({ label: "Nichtkleinzelliges Lungenkarzinom" })).toEqual([
    "non small cell lung cancer",
  ]);
  expect(eventTerms({ label: "Ischämischer Schlaganfall" })).toEqual([
    "ischemic stroke",
  ]);
  // T-DM1, a drug of its own
  expect(eventTerms({ label: "Trastuzumab Emtansin" })).toEqual([
    "ado trastuzumab emtansine",
  ]);
  expect(eventTerms({ label: "HIV-assoziierte Nephropathie" })).toEqual([
    "aids associated nephropathy",
  ]);
  expect(eventTerms({ label: "Diabetes mellitus Typ 2" })).toEqual([
    "type 2 diabetes mellitus",
  ]);
});

test("spells a German word as its English MeSH word", () => {
  expect(eventTerms({ label: "Exazerbation, Mesalazin" })).toEqual([
    "exacerbation",
    "mesalazine",
  ]);
  // "costen" is in one MeSH name only (Costen syndrome)
  expect(eventTerms({ label: "Kosten" })).toEqual(["kosten"]);
});

test("names health problems and medicines by MeSH, and the disease of an ICD-10 code", () => {
  expect(conditionTerm("e11")).toBe("diabetes mellitus type 2");
  expect(conditionTerm("n18")).toBe("kidney failure chronic");
  expect(conditionTerm("atrial fibrillation")).toBe("atrial fibrillation");
  expect(conditionTerm("bisoprolol")).toBe("bisoprolol");
  expect(conditionTerm("prostate cancer")).toBe("prostatic neoplasms");
  expect(conditionTerm("ass")).toBe("aspirin");
  expect(conditionTerm("mmhg")).toBeUndefined();
  expect(conditionTerm("besprochen")).toBeUndefined();
});
