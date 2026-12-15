/** `TEMPORAL_WEIGHT`: the bonus for an event on the focus date, from 0 (off, the default) to 1. */
export function readTemporalWeight(env: NodeJS.ProcessEnv): number {
  // Make exports an unset variable as an empty string.
  const weight = Number(env.TEMPORAL_WEIGHT?.trim() || "0");
  if (!(weight >= 0 && weight <= 1))
    throw new RangeError("TEMPORAL_WEIGHT must be between 0 and 1");
  return weight;
}

let configured: number | undefined;

/** Read on first use: a wrong value stops a program that ranks, not each one that loads this package. */
export function temporalWeight(): number {
  configured ??= readTemporalWeight(process.env);
  return configured;
}

/** Age in the patient's timeline, independent of the wall clock. */
export function historyBonus(
  focus: string,
  date?: string,
  weight = temporalWeight(),
): number {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return 0;
  const days = (Date.parse(focus) - Date.parse(date)) / 86_400_000;
  return days >= 0 ? weight * 2 ** (-days / 365) : 0;
}
