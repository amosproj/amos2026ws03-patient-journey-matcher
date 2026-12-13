import {
  historyBonus,
  type JourneyState,
  temporalSettings,
} from "@matcher/core";
import type { DocumentRow } from "@matcher/db";

const phrase = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Count only the most recent matching event. Match complete labels to avoid partial words. */
export function eventBonus({ focus, context }: JourneyState) {
  if (!context.length || !temporalSettings.enabled || !temporalSettings.weight)
    return;
  const events = [focus, ...context].flatMap(({ label, date, parameters }) => {
    const bonus = historyBonus(focus.date, date);
    const names = [
      label,
      parameters?.diagnosis,
      parameters?.drug,
      parameters?.drugs,
      parameters?.procedure,
      parameters?.test,
    ].flat();
    return names
      .filter((name): name is string => typeof name === "string")
      .map((name) => ({ label: phrase(name), bonus }))
      .filter(({ label }) => label.length >= 3 && /\p{L}/u.test(label));
  });
  return ({ title, subjects }: Pick<DocumentRow, "title" | "subjects">) => {
    const text = [title, ...subjects.map((s) => s.label)]
      .map((field) => ` ${phrase(field)} `)
      .join("\n");
    let best = 0;
    for (const { label, bonus } of events)
      if (bonus > best && text.includes(` ${label} `)) best = bonus;
    return best;
  };
}
