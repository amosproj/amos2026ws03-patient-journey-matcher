import { afterEach, expect, test, vi } from "vitest";
import { readTemporalSettings } from "./temporal.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

test("empty Make variables keep the original defaults", () => {
  expect(
    readTemporalSettings({
      TEMPORAL_BONUS_ENABLED: "",
      TEMPORAL_WEIGHT: "",
    }),
  ).toEqual({ enabled: true, weight: 0.2 });
});

test("the switch preserves configured values and overrides a per-match weight", async () => {
  vi.stubEnv("TEMPORAL_BONUS_ENABLED", "false");
  vi.stubEnv("TEMPORAL_WEIGHT", "0.3");
  vi.resetModules();
  const off = await import("./temporal.ts");
  expect(off.temporalSettings).toEqual({
    enabled: false,
    weight: 0.3,
  });
  expect(off.historyBonus("2026-04-01", "2025-04-01", 1)).toBe(0);
  vi.stubEnv("TEMPORAL_BONUS_ENABLED", "true");
  vi.resetModules();
  const on = await import("./temporal.ts");
  expect(on.historyBonus("2026-04-01", "2025-04-01")).toBeCloseTo(0.15);
  expect(on.historyBonus("2026-04-01", "2026-04-02")).toBe(0);
  expect(on.historyBonus("2026-04-01", undefined)).toBe(0);
});

test.each([
  ["TEMPORAL_BONUS_ENABLED", "maybe"],
  ["TEMPORAL_WEIGHT", "NaN"],
  ["TEMPORAL_WEIGHT", "-1"],
  ["TEMPORAL_WEIGHT", "1.1"],
])("rejects invalid %s=%s", (key, value) => {
  expect(() => readTemporalSettings({ [key]: value })).toThrow(key);
});
