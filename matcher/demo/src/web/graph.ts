import type { PatientInput } from "../input.ts";
import { branches } from "./branches.ts";
import { type Point, TREATMENT, TURNING_POINT, VISIT } from "./line.ts";

// A patient graph as the page shows it: the patient in the middle, what was found on the left,
// what was done on the right. The more recent a fact, the closer it is to the patient.

type Graph = NonNullable<PatientInput["graph"]>;
export type Side = "found" | "done";

export interface GraphNode {
  id: string;
  name: string;
  /** What it is, such as "Diagnosis". */
  kind: string;
  side: Side;
  /** The row of the line it raises on the day it is first mentioned. */
  row: number;
  /** What the graph says about it, by day. */
  facts: { day: string; text: string }[];
}

const TEST = 3;
// the labels of tools/patient-graph/workers/pipeline/graph/medical_schema.py, most telling first
const KINDS: Record<string, { name: string; side: Side; row: number }> = {
  Diagnosis: { name: "Diagnosis", side: "found", row: TURNING_POINT },
  PathologyResult: { name: "Pathology", side: "found", row: TEST },
  ImagingResult: { name: "Imaging", side: "found", row: TEST },
  TumorMarker: { name: "Tumour marker", side: "found", row: TEST },
  LabTest: { name: "Lab test", side: "found", row: TEST },
  Symptom: { name: "Symptom", side: "found", row: TEST },
  Allergy: { name: "Allergy", side: "found", row: TEST },
  VitalSigns: { name: "Vital signs", side: "found", row: TEST },
  Procedure: { name: "Procedure", side: "done", row: TREATMENT },
  Medication: { name: "Medicine", side: "done", row: TREATMENT },
  TreatmentPlan: { name: "Treatment plan", side: "done", row: 2 },
  Appointment: { name: "Appointment", side: "done", row: VISIT },
  Referral: { name: "Referral", side: "done", row: VISIT },
};
const ORDER = Object.values(KINDS).map(({ name }) => name);
const OTHER = { side: "done", row: VISIT } as const;

/**
 * The nodes with dated facts. Like the matcher it leaves out who treated the patient and where,
 * which says nothing about the literature.
 */
export function readNodes({ nodes, edges }: Graph): GraphNode[] {
  const labels = new Map(nodes.map(({ uuid, labels }) => [uuid, labels]));
  const isA = (uuid: string, label: string) =>
    labels.get(uuid)?.includes(label) ?? false;
  const facts = new Map<string, GraphNode["facts"]>();
  for (const edge of edges) {
    const { source_node_uuid, target_node_uuid, valid_at, fact } = edge;
    const ends = [source_node_uuid, target_node_uuid];
    if (!valid_at || ends.some((end) => isA(end, "Provider"))) continue;
    for (const end of ends) {
      if (isA(end, "Patient")) continue;
      const known = facts.get(end) ?? [];
      const text = typeof fact === "string" ? fact : "";
      known.push({ day: valid_at.slice(0, 10), text });
      facts.set(end, known);
    }
  }
  return nodes
    .flatMap(({ uuid, name, labels }): GraphNode[] => {
      const known = facts.get(uuid);
      if (!known) return [];
      known.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
      const label = labels.find((label) => label in KINDS);
      const other = labels.find((label) => label !== "Entity") ?? "Fact";
      const kind = label ? KINDS[label] : { name: other, ...OTHER };
      return [
        {
          id: uuid,
          name,
          kind: kind.name,
          side: kind.side,
          row: kind.row,
          facts: known,
        },
      ];
    })
    .sort(
      (a, b) =>
        place(a) - place(b) || (a.facts[0].day < b.facts[0].day ? -1 : 1),
    );
}

const place = ({ kind }: GraphNode) => {
  const index = ORDER.indexOf(kind);
  return index === -1 ? ORDER.length : index;
};

/** The rows of the days: a day stands out by what the graph first mentions on it. */
export function rowsOfDays(
  nodes: readonly GraphNode[],
  days: readonly string[],
): number[] {
  return days.map((day) =>
    Math.min(
      VISIT,
      ...nodes
        .filter(({ facts }) => facts[0].day === day)
        .map(({ row }) => row),
    ),
  );
}

/** A short name for a day: what is new on it, else what it is about. */
export function nameOfDay(nodes: readonly GraphNode[], day: string): string {
  const about = nodes.filter(({ facts }) =>
    facts.some((fact) => fact.day === day),
  );
  const fresh = about.filter(({ facts }) => facts[0].day === day);
  const named = fresh.length > 0 ? fresh : about;
  return named
    .slice(0, 2)
    .map(({ name }) => withoutBrackets(name))
    .join(", ");
}

const withoutBrackets = (name: string) =>
  name.replace(/\s*\(.*\)\s*$/, "") || name;

const NAME = 31;

/** A name that fits next to its node: without brackets and, if it is long, without an addition. */
export function shortName(name: string): string {
  let short = withoutBrackets(name);
  if (short.length > NAME) short = short.split(/ [–-] /)[0];
  return short.length > NAME ? `${short.slice(0, NAME - 1).trimEnd()}…` : short;
}

export interface Spot {
  node: GraphNode;
  /** The side of the patient it is drawn on. */
  side: Side;
  /** From the patient to the node, always six points. */
  way: Point[];
  /** How many facts name it up to the current day. */
  count: number;
  /** From 0 for today to 1 for the first day of the journey. */
  age: number;
}

export interface GraphSpace {
  center: Point;
  /** Without room for two sides, every node stands to the right of the patient. */
  oneSided: boolean;
  /** The room on each side of the patient, and above and below. */
  width: number;
  height: number;
  /** The room for a name. */
  names: number;
  unit: number;
}

/** The most nodes on one side, and the least room for each; older ones make room for newer ones. */
const MOST = 11;
const LEAST_STEP = 1.45;
const days = (from: string, to: string) =>
  (Date.parse(to) - Date.parse(from)) / 86_400_000;

/** Where the nodes known on `day` stand. */
export function placeNodes(
  nodes: readonly GraphNode[],
  day: string,
  firstDay: string,
  { center, oneSided, width, height, names, unit }: GraphSpace,
): { spots: Spot[]; left: Record<Side, number> } {
  const span = Math.max(1, days(firstDay, day));
  const spots: Spot[] = [];
  const left: Record<Side, number> = { found: 0, done: 0 };
  for (const side of ["found", "done"] as const) {
    const known = nodes.flatMap((node) => {
      if ((oneSided ? "done" : node.side) !== side) return [];
      const facts = node.facts.filter((fact) => fact.day <= day);
      const last = facts.at(-1);
      if (!last) return [];
      return [{ node, count: facts.length, age: days(last.day, day) / span }];
    });
    const shown = new Set(
      known
        .toSorted((a, b) => a.age - b.age || b.count - a.count)
        .slice(
          0,
          Math.min(MOST, Math.floor((2 * height) / (LEAST_STEP * unit))),
        ),
    );
    left[side] = known.length - shown.size;
    const placed = known.filter((entry) => shown.has(entry));
    const step = Math.min(
      2.2 * unit,
      (2 * height) / Math.max(1, placed.length),
    );
    const top = center.y - ((placed.length - 1) * step) / 2;
    const nearest = 5.6 * unit;
    const farthest = Math.max(nearest, width - names);
    const ways = branches(
      placed.map((_, index) => top + index * step),
      {
        from: { x: 1.4 * unit, y: center.y },
        to: nearest,
        spacing: 0.5 * unit,
        bend: 0.7 * unit,
      },
    );
    const sign = side === "found" ? -1 : 1;
    placed.forEach((entry, index) => {
      // the last months take as much room as the years before
      const x = nearest + (farthest - nearest) * Math.sqrt(entry.age);
      const way = ways[index].map((point, step) => ({
        x: center.x + sign * (step === ways[index].length - 1 ? x : point.x),
        y: point.y,
      }));
      spots.push({ ...entry, side, way });
    });
  }
  return { spots, left };
}
