import type { MatchResult } from "@matcher/mcp-server/contract";
import { getBenchmark, reasonOf } from "./api.ts";
import { APPROACH_NAMES, duration, verdict } from "./format.ts";
import { byId, h } from "./page.ts";

const number = new Intl.NumberFormat("en-GB").format;

/** A bar from 0 to `max`, with its value at the end. */
function bar(value: number, max: number, text: string) {
  const fill = h("span", { class: "fill" });
  fill.style.setProperty("--share", String(value / max));
  return h("td", {}, h("div", {}, fill, h("span", {}, text)));
}

/**
 * Shows how the approaches compare, from `research/approach-comparison/`: how well each ranks
 * and how long it takes. `inUse`: the approach of the sources on the page.
 */
export async function showBenchmark(inUse?: MatchResult["algorithm"]) {
  const table = byId("benchmark-table");
  try {
    const benchmark = await getBenchmark();
    const { approaches, journeys, points, judges, rankedOn, timedOn } =
      benchmark;
    const slowest = Math.max(...approaches.map(({ seconds }) => seconds));
    byId("benchmark-lede").textContent = verdict(benchmark);
    byId("benchmark-timed").textContent =
      `median on ${number(timedOn)} documents, lower is better`;
    byId("benchmark-rows").replaceChildren(
      ...approaches.map(({ algorithm, quality, seconds }, place) =>
        h(
          "tr",
          { class: place === 0 && "best" },
          h(
            "th",
            { scope: "row" },
            APPROACH_NAMES[algorithm],
            algorithm === inUse && h("small", {}, "in use"),
          ),
          bar(quality, 1, quality.toFixed(2)),
          bar(seconds, slowest, duration(seconds)),
        ),
      ),
    );
    byId("benchmark-note").textContent =
      `${journeys} synthetic journeys, ${points} points in time, ${number(rankedOn)} documents. ` +
      `The first 10 results were graded by ${judges} LLM judges, from 0, a wrong disease or ` +
      "situation, to 3, a fit for the latest event; not yet by a clinician. " +
      "AI summary with the model Qwen. Details in research/approach-comparison.md.";
    table.hidden = false;
  } catch (error) {
    byId("benchmark-lede").textContent = reasonOf(
      error,
      "The comparison cannot be read.",
    );
    byId("benchmark-note").textContent = "";
    table.hidden = true;
  }
  const dialog = byId<HTMLDialogElement>("benchmark");
  if (!dialog.open) dialog.showModal();
}
