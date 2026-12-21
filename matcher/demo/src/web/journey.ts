import type { PatientInput } from "../input.ts";
import type { Patient } from "../patients.ts";
import type { Passage } from "./evidence.ts";
import {
  type GraphNode,
  nameOfDay,
  readNodes,
  rowsOfDays,
  shortName,
} from "./graph.ts";
import { rowOf } from "./line.ts";

export type View = "timeline" | "graph";

/** What the line shows of a journey, one entry for each event. */
export interface Track {
  dates: string[];
  labels: string[];
  /** The row of each event on the line. */
  rows: number[];
}

/** A patient in one view, on one event. */
export interface OpenJourney {
  patient: Patient;
  view: View;
  /** What the matcher gets. */
  input: PatientInput;
  track: Track;
  /** Where the terms of the sources can come from. */
  passages: Passage[];
  /** Of a patient graph. */
  nodes?: GraphNode[];
  /** The place of the current event. */
  now: number;
}

/** What the matcher gets in a view. A graph alone has a line too, made of its days. */
const inputOf = ({ timeline, graph }: Patient, view: View) =>
  view === "graph" ? graph : (timeline ?? graph);

/** Opens a patient on the event with the ID `event`, else on the latest one. */
export function openJourney(
  patient: Patient,
  view: View,
  event?: string | null,
): OpenJourney | undefined {
  const input = inputOf(patient, view);
  if (!input) return undefined;
  const { as_of, events } = input.journey;
  const nodes = input.graph && readNodes(input.graph);
  const dates = events.map(({ date }) => date);
  const track = nodes
    ? {
        dates,
        labels: dates.map((day) => nameOfDay(nodes, day)),
        rows: rowsOfDays(nodes, dates),
      }
    : {
        dates,
        labels: events.map(({ label }) => label),
        rows: events.map(({ type }) => rowOf(type)),
      };
  const asked = events.findIndex(({ id }) => id === event);
  // a file can name its own "now"
  const latest = as_of
    ? dates.findLastIndex((date) => date <= as_of)
    : dates.length - 1;
  return {
    patient,
    view,
    input,
    track,
    passages: nodes
      ? nodePassages(input, nodes, dates)
      : eventPassages(input, track),
    nodes,
    now: asked === -1 ? latest : asked,
  };
}

/** The same patient in the other view, on the same day as far as it has one. */
export function switchView(
  { patient, track, now }: OpenJourney,
  view: View,
): OpenJourney | undefined {
  const event = inputOf(patient, view)?.journey.events.findLast(
    ({ date }) => date <= track.dates[now],
  );
  return openJourney(patient, view, event?.id);
}

const eventPassages = ({ terms }: PatientInput, { labels, rows }: Track) =>
  terms.map((terms, event) => ({
    event,
    label: labels[event],
    row: rows[event],
    terms,
  }));

const nodePassages = (
  { nodeTerms = {} }: PatientInput,
  nodes: GraphNode[],
  dates: string[],
) =>
  nodes.map(({ id, name, row, facts }) => ({
    event: dates.indexOf(facts[0].day),
    label: shortName(name),
    row,
    terms: { label: nodeTerms[id] ?? [], details: [] },
  }));

/**
 * The patient in the arguments of `match_journey`, up to the current event. Events are cut off
 * instead of using `as_of`, which cannot tell apart two events on one day.
 */
export function requestOf({ input, now }: OpenJourney) {
  const { journey, graph } = input;
  return graph
    ? { graph: { ...graph, as_of: journey.events[now].date } }
    : {
        journey: {
          patient_id: journey.patient_id,
          events: journey.events.slice(0, now + 1),
        },
      };
}
