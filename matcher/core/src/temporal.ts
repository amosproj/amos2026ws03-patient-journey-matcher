/** Read once at startup. Make exports unset variables as empty strings. */
export function readTemporalSettings(env: NodeJS.ProcessEnv) {
  const enabled = env.TEMPORAL_BONUS_ENABLED?.trim().toLowerCase() || "true";
  const weight = Number(env.TEMPORAL_WEIGHT?.trim() || "0.2");
  if (enabled !== "true" && enabled !== "false")
    throw new RangeError("TEMPORAL_BONUS_ENABLED must be true or false");
  if (!(weight >= 0 && weight <= 1))
    throw new RangeError("TEMPORAL_WEIGHT must be between 0 and 1");
  return { enabled: enabled === "true", weight };
}

export const temporalSettings = readTemporalSettings(process.env);

/** Age in the patient's timeline, independent of the wall clock. */
export function historyBonus(
  focus: string,
  date?: string,
  weight = temporalSettings.weight,
): number {
  if (!temporalSettings.enabled || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date))
    return 0;
  const days = (Date.parse(focus) - Date.parse(date)) / 86_400_000;
  return days >= 0 ? weight * 2 ** (-days / 365) : 0;
}
