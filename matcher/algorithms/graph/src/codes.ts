import type { JourneyEvent, JourneyState } from "@matcher/core";
import { normalizeName } from "@matcher/terminology";
import { parseDay } from "./patient.ts";
import { latest, type Reading } from "./reading.ts";
import { conceptOf, defaultTerminology, resolveIcd } from "./resolve.ts";
import {
  diseaseMentions,
  patientText,
  statusFromAttribute,
  statusFromText,
} from "./status.ts";
import { clip } from "./text.ts";

/** An ICD-10 code with the day it was recorded. */
export interface DatedCode {
  code: string;
  date: string;
}

// As ICD-10-GM writes codes: the mark of an additional code (U07.1!), then side (R, L, B) and
// certainty (G, V, Z, A) in any order. Without the dot only in a code field or at the start or in
// parentheses of a diagnosis ("I10 Hypertonie", "Hypertonie (I10)"): elsewhere "D50" and "G12"
// may be a lab value or a gene variant.
const FLAGS = /[!*†+]?((?:\s*[RLBGVZA])*)(?![\p{L}\p{N}])/u.source;
const IN_FIELD = new RegExp(
  `(?<![\\p{L}\\p{N}.])([A-Z]\\d{2})\\.?(\\d{1,2})?${FLAGS}`,
  "gu",
);
const IN_TEXT = new RegExp(
  `(?<![\\p{L}\\p{N}.])([A-Z]\\d{2})\\.(\\d{1,2})${FLAGS}`,
  "gu",
);
const UNDOTTED = new RegExp(
  `(?:^\\s*|\\()([A-Z]\\d{2})(?!\\.\\d)()${FLAGS}`,
  "gu",
);

const CODE_FIELD = /icd/i;
const DIAGNOSIS_FIELD = /diagnos|comorbid|condition/i;
const OTHER_FIELD = /^(?:label|assessment)$/i;
const NOT_THE_PATIENTS = /family|exclu/i;

/** A field's codes, each with whether its own sentence or its certainty rules it out. */
function readCodes(name: string, value: unknown): [string, boolean][] {
  if (Array.isArray(value))
    return value.flatMap((item) => readCodes(name, item));
  if (typeof value !== "string") return [];
  const isField = CODE_FIELD.test(name);
  // A line is a sentence of its own, unless the one before introduces it ("Mutter:").
  return patientText(clip(value).replace(/(?<=[^\s:])\s*\n\s*/g, "; "))
    .split(/;|[,.!?](?=\s|$)/)
    .flatMap((part) => {
      const text = isField ? part.toUpperCase() : part;
      const named = diseaseMentions(part, defaultTerminology).filter(
        ({ code }) => !code,
      );
      const matches = isField
        ? [...text.matchAll(IN_FIELD)]
        : [
            ...text.matchAll(IN_TEXT),
            ...(DIAGNOSIS_FIELD.test(name) ? text.matchAll(UNDOTTED) : []),
          ];
      return matches.map(
        ([written, category, subcode, flags]) =>
          [
            subcode ? `${category}.${subcode}` : category,
            flags.includes("A") ||
              allNegated(named) ||
              statusFromText(text, [written])?.status === "negated",
          ] satisfies [string, boolean],
      );
    });
}

type Mentions = ReturnType<typeof diseaseMentions>;
const allNegated = (mentions: Mentions) =>
  mentions.length > 0 && mentions.every(({ status }) => status === "negated");

/** Whether ruling out the diagnosis `id` rules out the disease of a code: it or a wider one. */
export function rulesOut(id: string, code: string): boolean {
  const coded = resolveIcd(code)?.id;
  return (
    coded !== undefined &&
    (coded === id || (conceptOf(id)?.narrower ?? []).includes(coded))
  );
}

const isOwnCode = (name: string) =>
  CODE_FIELD.test(name) && !/secondary|comorbid|condition/i.test(name);

/**
 * The event with what its other fields say about its own code: none if the diagnosis is a
 * relative's, a ruled out diagnosis if the certainty is A, in a field or after each own code.
 */
export function withCodeStatus(event: JourneyEvent): JourneyEvent {
  const { diagnosis, icd_certainty, ...parameters } = event.parameters ?? {};
  if (typeof diagnosis === "string" && diagnosis && !patientText(diagnosis))
    return {
      ...event,
      parameters: Object.fromEntries(
        Object.entries(parameters).filter(([name]) => !isOwnCode(name)),
      ),
    };
  const own = Object.entries(parameters)
    .filter(([name]) => isOwnCode(name))
    .flatMap(([name, value]) => readCodes(name, value));
  if (icd_certainty === "A" || (own.length > 0 && own.every(([, out]) => out)))
    return {
      ...event,
      parameters: { ...event.parameters, diagnosis_status: "excluded" },
    };
  return event;
}

/**
 * The codes an event of `withCodeStatus` records as diagnoses of the patient. One that is ruled
 * out anywhere in the event is left out.
 */
export function eventCodes(event: JourneyEvent): DatedCode[] {
  const { label, type, date, parameters = {} } = event;
  if (normalizeName(type) === "family history" || !patientText(label))
    return [];
  const mentions = [label, parameters.diagnosis].flatMap((text) =>
    typeof text === "string" ? diseaseMentions(text, defaultTerminology) : [],
  );
  const stated = new Set(
    mentions
      .filter(({ status }) => status !== "negated")
      .map(({ concept }) => concept.id),
  );
  const negated = mentions
    .map(({ concept }) => concept.id)
    .filter((id) => !stated.has(id));
  const fields = Object.entries({ ...parameters, label }).filter(
    ([name]) =>
      [CODE_FIELD, DIAGNOSIS_FIELD, OTHER_FIELD].some((it) => it.test(name)) &&
      !NOT_THE_PATIENTS.test(name),
  );
  const own = fields
    .filter(([name]) => isOwnCode(name))
    .flatMap(([name, value]) => readCodes(name, value));
  const status = statusFromAttribute(parameters.diagnosis_status);
  // The only code of an event that only rules something out is the code of that, known or not.
  const ownRuledOut =
    status === "negated" ||
    status === "planned" ||
    (own.length === 1 && allNegated(mentions));
  const codes = fields.flatMap(([name, value]) => readCodes(name, value));
  const ruledOut = new Set([
    ...codes.filter(([, out]) => out).map(([code]) => code),
    ...(ownRuledOut ? own.map(([code]) => code) : []),
  ]);
  return codes
    .map(([code]) => code)
    .filter(
      (code) =>
        !ruledOut.has(code) && !negated.some((id) => rulesOut(id, code)),
    )
    .map((code) => ({ code, date }));
}

/** The codes of the nodes of a patient graph whose diagnosis holds at the cutoff. */
export function graphCodes(
  { nodes, edges }: NonNullable<JourneyState["graph"]>,
  { diagnosticHistory, cutoff }: Pick<Reading, "diagnosticHistory" | "cutoff">,
): DatedCode[] {
  return latest(diagnosticHistory, ({ entity }) => entity, cutoff)
    .filter(({ status }) => status !== "negated" && status !== "planned")
    .flatMap(({ ref, validAt }) => {
      const edge = edges.find(({ uuid }) => uuid === ref);
      return nodes
        .filter(
          ({ uuid, labels }) =>
            (uuid === edge?.source_node_uuid ||
              uuid === edge?.target_node_uuid) &&
            !labels?.includes("Patient"),
        )
        .flatMap(({ attributes }) =>
          Object.entries(attributes ?? {}).flatMap(([name, value]) => {
            const confirmed = parseDay(
              (attributes as { date_confirmed?: unknown }).date_confirmed,
            );
            return CODE_FIELD.test(name) && !(confirmed && confirmed > cutoff)
              ? readCodes(name, value).flatMap(([code, out]) =>
                  out ? [] : code,
                )
              : [];
          }),
        )
        .map((code) => ({ code, date: validAt }));
    });
}
