import {
  conditionTerm,
  type EventWord,
  eventWords,
  isGeneric,
} from "@matcher/approaches";
import {
  type MatchJourneyInput,
  matchJourneyInputSchema,
} from "@matcher/mcp-server/contract";

/** A word of the journey and the English term that sources are found by. */
export interface FoundTerm {
  word: string;
  term: string;
}

/** The terms of an event, from its label and from its details. */
export interface EventTerms {
  label: FoundTerm[];
  details: FoundTerm[];
}

/** A timeline or a graph as the matcher reads it. */
export interface PatientInput {
  /** Its events by date; of a graph, one for each day. */
  journey: MatchJourneyInput["journey"];
  /** For each event of `journey`. */
  terms: EventTerms[];
  graph?: NonNullable<MatchJourneyInput["graph"]>;
  /** The terms in the name of each node of `graph`, by its `uuid`. */
  nodeTerms?: Record<string, FoundTerm[]>;
}

/** The file is no input of the matcher; the message says what is wrong with it. */
export class InputError extends Error {}

const SHOWN_ISSUES = 3;

/**
 * Reads the content of a `timeline.json`, a `graph.json` or the arguments of `match_journey`
 * with the schema of the MCP server, so what the page draws is what the matcher gets.
 */
export function readInput(file: unknown): PatientInput {
  const request = matchJourneyInputSchema.safeParse(asArguments(file));
  if (!request.success) {
    const issues = request.error.issues
      .slice(0, SHOWN_ISSUES)
      .map(({ path, message }) =>
        path.length > 0 ? `${path.join(".")}: ${message}` : message,
      );
    throw new InputError(issues.join("\n"));
  }
  const { journey, graph } = request.data;
  // stable: of several events on one day, the matcher takes the one listed last
  const events = journey.events.toSorted((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
  );
  const terms = events.map(({ label, parameters }) => ({
    label: foundTerms({ label }),
    details: foundTerms({ label: "", parameters }),
  }));
  return {
    journey: { ...journey, events },
    terms,
    ...(graph && {
      graph,
      nodeTerms: Object.fromEntries(
        graph.nodes.map(({ uuid, name }) => [
          uuid,
          foundTerms({ label: name }),
        ]),
      ),
    }),
  };
}

function asArguments(file: unknown): unknown {
  if (typeof file === "object" && file !== null) {
    if ("journey" in file || "graph" in file) return file;
    if ("events" in file) return { journey: file };
    if ("nodes" in file && "edges" in file) return { graph: file };
  }
  throw new InputError(
    "It is neither a timeline with events nor a graph with nodes and edges.",
  );
}

/**
 * The words of an event that say something about the patient, as the matcher translates them. A
 * health problem or medicine also under its MeSH heading, which the graph approach matches by.
 */
function foundTerms(event: Parameters<typeof eventWords>[0]): FoundTerm[] {
  return eventWords(event).flatMap(({ word, term }: EventWord) => {
    if (term === null || isGeneric(term)) return [];
    const heading = conditionTerm(term);
    return heading && heading !== term
      ? [
          { word, term },
          { word, term: heading },
        ]
      : [{ word, term }];
  });
}
