// The contracts between the matching approaches and the rest of the matcher: the MCP server and
// the indexer job know approaches only through these interfaces.

/** An event of a patient journey, as the matchers read it; the MCP contract validates it. */
export interface JourneyEvent {
  id: string;
  type: string;
  label: string;
  /** ISO date. */
  date: string;
  parameters?: Record<string, unknown>;
}

/** What every matcher gets for one journey: the event to match and the older events that still matter. */
export interface JourneyState {
  focus: JourneyEvent;
  context: JourneyEvent[];
  /** Original Graphiti nodes and edges, when the request supplied a graph. */
  graph?: {
    as_of?: string;
    nodes: {
      uuid: string;
      name: string;
      labels: string[];
      [field: string]: unknown;
    }[];
    edges: {
      uuid: string;
      source_node_uuid: string;
      target_node_uuid: string;
      valid_at?: string | null;
      [field: string]: unknown;
    }[];
  };
}

export interface MatchOptions {
  limit: number;
  /** `content_type` values to keep; all if left out. */
  contentTypes?: readonly string[];
  /** Inclusive ISO dates; either one drops undated documents. */
  publishedFrom?: string;
  publishedTo?: string;
  /**
   * Other values for the approach's ranking constants, by the names its `settings` step lists;
   * for experiments (debug UI, #11).
   */
  tuning?: Readonly<Record<string, number>>;
  /** Gets what the matcher works out on the way; only the debug UI passes one. */
  trace?: Trace;
  /** A reranked candidate to score again without the history and each event; debug UI only. */
  explainDocument?: string;
  /** Told when a matcher made of others answers without the part `part`, which failed. */
  partFailed?: (part: string, error: unknown) => void;
}

/** Receives the steps of a match: a name and its data, which must be JSON values. */
type Trace = (step: string, data: unknown) => void;

/** A stored document a matcher found for a journey. */
export interface Hit {
  documentId: string;
  /** From 0 to 1, relative to the best hit of the same list. */
  score: number;
  /** The query terms found in the document, for approaches that match terms. */
  matchedTerms?: string[];
  explanation?: string;
}

/** Ranks the documents an approach indexed for a journey. */
export interface Matcher {
  /** The best hits for the journey, best first. */
  match(state: JourneyState, options: MatchOptions): Promise<Hit[]>;
}

/** Brings an approach's index up to date with `documents`; run by the indexer job after each crawl. */
export interface Indexer {
  /** Indexes the new and changed documents; `log` gets progress lines. */
  index(log: (line: string) => void): Promise<void>;
}

/**
 * A matching approach as a plug-in (keyword #8, AI summary #9, graph #10): its index and the
 * matcher that reads it. Approaches are interchangeable; `match_journey` picks one by name.
 */
export interface Approach {
  /** Its `algorithm` value in `match_journey`. */
  readonly name: string;
  readonly indexer: Indexer;
  readonly matcher: Matcher;
}

export {
  createFusedMatcher,
  RANK_CONSTANT,
  reciprocalRankFusion,
} from "./fusion.ts";

/** History gains up to 20%, halved every 365 days before the focus. */
export function historyBonus(focus: string, date?: string): number {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return 0;
  const days = (Date.parse(focus) - Date.parse(date)) / 86_400_000;
  return days >= 0 ? 0.2 * 2 ** (-days / 365) : 0;
}
