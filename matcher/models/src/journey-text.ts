import type { JourneyEvent, JourneyState } from "@matcher/core";

// the journey as the models read it: query of the encoder and of the reranker
export function eventText(event: JourneyEvent): string {
  const parameters = Object.entries(event.parameters ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
  return [event.date, event.type, event.label, ...parameters].join("\n");
}

/** The history in the order of the query. */
export const newestFirst = (events: readonly JourneyEvent[]) =>
  events.toSorted((a, b) => b.date.localeCompare(a.date));

export function queryText(
  state: JourneyState,
  include = (_event: JourneyEvent) => true,
): string {
  return [
    "Current situation",
    ...(include(state.focus) ? [eventText(state.focus)] : []),
    "Medical history (newest first)",
    ...newestFirst(state.context.filter(include)).map(eventText),
  ].join("\n");
}
