import type { JourneyEvent, JourneyState } from "@matcher/core";
import { normalizeName } from "@matcher/terminology";
import { parseDay } from "./patient.ts";
import { diagnosisRole, latest, type Reading } from "./reading.ts";
import { conceptOf, defaultTerminology, resolveIcd } from "./resolve.ts";
import {
  diseaseMentions,
  patientText,
  statusFromAttribute,
  statusFromText,
} from "./status.ts";
import { clip } from "./text.ts";

/** An ICD-10 code with its side (R, L, B or none). */
interface SidedCode {
  code: string;
  side: string;
}

/** An ICD-10 code with the event or edge and the day it was recorded. */
export interface DatedCode extends SidedCode {
  ref: string;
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
const RELATIVES =
  /famil(?:y|ial_icd|ien)|relative|mother|father|maternal|paternal|sibling|sister|brother|mutter|vater|schwester|bruder/i;
const EXCLUDED_FIELD = /exclu/i;
const isPatients = (name: string) =>
  !RELATIVES.test(name) && !EXCLUDED_FIELD.test(name);
/** `icd_certainty` and `diagnosis_status` of a ruled out diagnosis. */
const isExcluded = (value: unknown) =>
  typeof value === "string" &&
  (/^\s*a\s*$/i.test(value) || statusFromAttribute(value) === "negated");

/** A field's codes, each with whether its own sentence or its certainty rules it out. */
function readCodes(
  name: string,
  value: unknown,
): (SidedCode & { out: boolean })[] {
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
      return matches.map(([written, category, subcode, flags]) => ({
        code: subcode ? `${category}.${subcode}` : category,
        side: flags.match(/[RLB]/)?.[0] ?? "",
        out:
          flags.includes("A") ||
          allNegated(named) ||
          statusFromText(text, [written])?.status === "negated",
      }));
    });
}

type Mentions = ReturnType<typeof diseaseMentions>;
const allNegated = (mentions: Mentions) =>
  mentions.length > 0 && mentions.every(({ status }) => status === "negated");

/** Whether ruling out the diagnosis `id` rules out another: it or a narrower one. */
export const includesDisease = (id: string, other: string) =>
  other === id || (conceptOf(id)?.narrower ?? []).includes(other);

/** Whether ruling out the diagnosis `id` rules out the disease of a code: it or a wider one. */
export function rulesOut(id: string, code: string): boolean {
  const coded = resolveIcd(code)?.id;
  return coded !== undefined && includesDisease(id, coded);
}

/** Whether ruling out one side rules out the other: not the left one if only the right one is. */
export const coversSide = (out: SidedCode, { side }: SidedCode) =>
  !out.side || out.side === "B" || !side || out.side === side;

const isOwnCode = (name: string) =>
  CODE_FIELD.test(name) &&
  isPatients(name) &&
  !/secondary|comorbid|condition/i.test(name);

/**
 * The event with what its other fields say about its own code: none if the diagnosis is a
 * relative's, a ruled out diagnosis if the certainty is A, in a field or after each own code.
 */
export function withCodeStatus(event: JourneyEvent): JourneyEvent {
  const { diagnosis, icd_certainty, ...parameters } = event.parameters ?? {};
  const { diagnosis_status, icd_code } = parameters;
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
  if (
    isExcluded(icd_certainty) ||
    isExcluded(diagnosis_status) ||
    (own.length > 0 && own.every(({ out }) => out))
  )
    return {
      ...event,
      parameters: {
        ...event.parameters,
        // Only as a code with its side: the reader would rule out the disease on both sides.
        ...(typeof icd_code === "string" &&
        own.some(({ side }) => /[RL]/.test(side))
          ? { icd_code: `${icd_code} A` }
          : {}),
        diagnosis_status: "excluded",
      },
    };
  return event;
}

/**
 * The codes an event of `withCodeStatus` records as diagnoses of the patient, and those it rules
 * out. One that is ruled out anywhere in the event is no diagnosis.
 */
export function eventCodes(
  event: JourneyEvent,
): (DatedCode & { ruledOut: boolean })[] {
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
      isPatients(name),
  );
  const own = fields
    .filter(([name]) => isOwnCode(name))
    .flatMap(([name, value]) => readCodes(name, value));
  const status = statusFromAttribute(parameters.diagnosis_status);
  const notHeld = status === "negated" || status === "planned";
  // The only code of an event that only rules something out is the code of that, known or not.
  const ownRuledOut = notHeld || (own.length === 1 && allNegated(mentions));
  const excluded = Object.entries(parameters)
    .filter(
      ([name]) =>
        CODE_FIELD.test(name) &&
        EXCLUDED_FIELD.test(name) &&
        !RELATIVES.test(name),
    )
    .flatMap(([name, value]) => readCodes(name, value))
    .map((it) => ({ ...it, out: true }));
  const codes = [
    ...fields.flatMap(([name, value]) => readCodes(name, value)),
    ...excluded,
  ];
  const ruledOut = [
    ...codes.filter(({ out }) => out),
    ...(ownRuledOut ? own : []),
    // the status is that of the field `diagnosis` too
    ...(notHeld ? readCodes("diagnosis", parameters.diagnosis) : []),
  ];
  return (
    codes
      .map(({ code, side }) => ({
        code,
        side,
        ref: event.id,
        date,
        ruledOut:
          ruledOut.some(
            (it) => it.code === code && coversSide(it, { code, side }),
          ) || negated.some((id) => rulesOut(id, code)),
      }))
      // a planned diagnosis is none yet, but does not end an earlier one
      .filter((it) => !(it.ruledOut && status === "planned"))
  );
}

const ownNames = ({ label, parameters }: JourneyEvent) =>
  [label, parameters?.diagnosis]
    .flatMap((text) =>
      typeof text === "string" ? diseaseMentions(text, defaultTerminology) : [],
    )
    .filter(({ code }) => !code);

/** The diseases an event of `withCodeStatus` names in its label and `diagnosis`. */
export const namedDiagnoses = (event: JourneyEvent) =>
  ownNames(event)
    .filter(({ status }) => status !== "negated")
    .map(({ concept }) => ({ id: concept.id, ref: event.id }));

/** Whether an event of `withCodeStatus` rules out only a form of a disease: E11.20 A, no name. */
export function rulesOutForm(event: JourneyEvent): boolean {
  const { parameters = {} } = event;
  if (statusFromAttribute(parameters.diagnosis_status) !== "negated")
    return false;
  const codes = Object.entries(parameters)
    .filter(([name]) => isOwnCode(name) || name === "diagnosis")
    .flatMap(([name, value]) => readCodes(name, value));
  return (
    codes.length > 0 &&
    codes.every(({ code }) => code.includes(".")) &&
    ownNames(event).length === 0
  );
}

/** The diseases an event names in its fields on further diagnoses, such as `comorbidities`. */
export function secondaryDiagnoses(
  event: JourneyEvent,
): { id: string; ref: string; date: string; ruledOut: boolean }[] {
  const { label, type, date, parameters = {} } = event;
  if (normalizeName(type) === "family history" || !patientText(label))
    return [];
  return Object.entries(parameters)
    .filter(
      ([name]) =>
        DIAGNOSIS_FIELD.test(name) &&
        !CODE_FIELD.test(name) &&
        !/^diagnosis(?:_status)?$|differential/i.test(name) &&
        isPatients(name),
    )
    .flatMap(([, value]) => (Array.isArray(value) ? value : [value]))
    .flatMap((value) =>
      typeof value === "string"
        ? diseaseMentions(patientText(clip(value)), defaultTerminology)
        : [],
    )
    .filter(
      // liver metastases have the MeSH ID of liver cancer
      ({ code, concept, mention }) =>
        !code && diagnosisRole(concept, mention) === "diagnosis",
    )
    .map(({ concept, status }) => ({
      id: concept.id,
      ref: event.id,
      date,
      ruledOut: status === "negated",
    }));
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
              ? readCodes(name, value).filter(({ out }) => !out)
              : [];
          }),
        )
        .map(({ code, side }) => ({ code, side, ref, date: validAt }));
    });
}
