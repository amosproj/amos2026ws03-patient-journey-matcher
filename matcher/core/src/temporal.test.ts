import { expect, test } from "vitest";
import { historyBonus, readTemporalWeight } from "./temporal.ts";

test("the bonus is off unless TEMPORAL_WEIGHT is set; Make passes an unset variable as empty", () => {
  expect(readTemporalWeight({})).toBe(0);
  expect(readTemporalWeight({ TEMPORAL_WEIGHT: "" })).toBe(0);
  expect(readTemporalWeight({ TEMPORAL_WEIGHT: " 0.3 " })).toBe(0.3);
});

test.each(["NaN", "-1", "1.1", "20", "true"])(
  "rejects TEMPORAL_WEIGHT=%s",
  (value) => {
    expect(() => readTemporalWeight({ TEMPORAL_WEIGHT: value })).toThrow(
      "TEMPORAL_WEIGHT",
    );
  },
);

test("the bonus halves every 365 days before the focus and is 0 without a past date", () => {
  expect(historyBonus("2026-04-01", "2026-04-01", 0.3)).toBe(0.3);
  expect(historyBonus("2026-04-01", "2025-04-01", 0.3)).toBeCloseTo(0.15);
  expect(historyBonus("2026-04-01", "2026-04-02", 0.3)).toBe(0);
  expect(historyBonus("2026-04-01", undefined, 0.3)).toBe(0);
  expect(historyBonus("2026-04-01", "2025-04-01", 0)).toBe(0);
  // without a weight: the one the tests run with (vitest.config.ts)
  expect(historyBonus("2026-04-01", "2025-04-01")).toBeCloseTo(0.1);
});
