import { type Evidence, markTerms } from "./evidence.ts";
import { capitalized, detailsOf, fullDate, shortDate } from "./format.ts";
import type { OpenJourney } from "./journey.ts";
import { TREATMENT } from "./line.ts";
import { byId, h } from "./page.ts";

const FIGURES = 3;
const REPORTS = 1;
/** A longer value is a report, not a figure to read at a glance. */
const SHORT = 48;
const CONTEXT = 3;
/** Longer labels, and words that do not fit into a line, take the smaller size. */
const LONG_LABEL = 60;
const LONG_WORD = 20;

/** Leaves out the last entries of a list that its section has no room for. */
function fit(entries: Element) {
  const section = entries.parentElement;
  if (!section) return;
  while (section.scrollHeight > section.clientHeight + 1) {
    if (!entries.lastElementChild) return;
    entries.lastElementChild.remove();
  }
}

/** The text below the line: the current event and the earlier ones that matter for it. */
export function createEventPanel() {
  const when = byId("when");
  const label = byId("label");
  const figures = byId("figures");
  const heading = byId("context-heading");
  const context = byId("context");

  function showContext(
    { track }: OpenJourney,
    entries: Pick<Evidence, "event" | "label" | "terms">[],
  ) {
    context.replaceChildren(
      ...entries
        .toSorted((a, b) => a.event - b.event)
        .map(({ event, label, terms }) =>
          h(
            "li",
            {},
            h("time", {}, shortDate(track.dates[event])),
            h("span", { lang: "de" }, label),
            // a node of the graph can be the term itself
            terms.join() !== label.toLowerCase() &&
              h("small", {}, terms.join(", ")),
          ),
        ),
    );
    fit(context);
    context.classList.remove("old");
  }

  /** The values of the event, or what the graph says about the day. */
  function describe({ input, track, now, nodes }: OpenJourney): Node[] {
    if (nodes) {
      const texts = nodes.flatMap(({ facts }) =>
        facts.flatMap(({ day, text }) =>
          day === track.dates[now] && text ? [text] : [],
        ),
      );
      return [...new Set(texts)]
        .slice(0, FIGURES)
        .map((text) => h("div", { class: "fact" }, h("dd", {}, text)));
    }
    const { parameters, specialist } = input.journey.events[now];
    const details = detailsOf(parameters);
    const isShort = ({ value }: { value: string }) => value.length <= SHORT;
    const shown = [
      ...details.filter(isShort).slice(0, FIGURES),
      ...details.filter((detail) => !isShort(detail)).slice(0, REPORTS),
    ];
    if (specialist) {
      const value = capitalized(specialist.replaceAll("_", " "));
      shown.push({ name: "Seen by", value });
    }
    return shown.map(({ name, value }) =>
      h("div", {}, h("dt", {}, name), h("dd", { lang: "de" }, value)),
    );
  }

  /** The latest turning points and treatments before the current event. */
  function showImportant(journey: OpenJourney) {
    const { track, now } = journey;
    const events = track.rows.map((row, event) => ({
      event,
      row,
      label: track.labels[event],
      terms: [],
    }));
    const important = events
      .slice(0, now)
      .filter(({ row }) => row <= TREATMENT)
      .slice(-CONTEXT);
    heading.textContent = important.length > 0 ? "Earlier in the journey" : "";
    showContext(journey, important);
  }

  return {
    /** The current event as it is in the file; what the sources add comes with `match`. */
    show(journey: OpenJourney) {
      const { track, now } = journey;
      const text = track.labels[now];
      const isLong =
        text.length > LONG_LABEL ||
        text.split(/[\s-]/).some((word) => word.length > LONG_WORD);
      when.textContent = fullDate(track.dates[now]);
      label.textContent = text;
      label.classList.toggle("long", isLong);
      figures.replaceChildren(...describe(journey));
      fit(figures);
      if (now === 0 || context.childElementCount === 0) showImportant(journey);
      else context.classList.add("old");
    },
    /** What the sources found in the journey; returns the earlier events it lists. */
    match(journey: OpenJourney, evidence: Evidence[]): number[] {
      const { input, track, now, nodes } = journey;
      const matched = new Set(evidence.flatMap(({ found }) => found));
      label.replaceChildren(
        ...markTerms(track.labels[now], input.terms[now].label, matched).map(
          ({ text, marked }) => (marked ? h("mark", {}, text) : text),
        ),
      );
      const earlier = evidence
        .filter(({ event }) => event < now)
        .slice(0, CONTEXT);
      if (earlier.length === 0) {
        // the first event, or an approach that compares meaning and names no terms
        showImportant(journey);
        return [];
      }
      heading.textContent = `Earlier ${nodes ? "facts" : "events"} the sources build on`;
      showContext(journey, earlier);
      return earlier.map(({ event }) => event);
    },
    clear() {
      context.replaceChildren();
    },
  };
}
