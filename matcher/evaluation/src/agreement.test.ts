import { expect, test } from "vitest";
import { krippendorffOrdinal, weightedKappa } from "./agreement.ts";

const a = [0, 1, 2, 3, 3, 2, 1, 0, 2, 3, 1, 1];
const b = [0, 1, 2, 3, 2, 2, 1, 1, 2, 3, 0, 1];
const c = [1, 1, 2, 3, 3, 1, 1, 0, 2, 2, 1, 2];

// Reference values from scikit-learn (cohen_kappa_score, weights="quadratic")
// and the krippendorff package (level_of_measurement="ordinal").
test("weighted kappa matches scikit-learn", () => {
  expect(weightedKappa(a, b)).toBeCloseTo(0.875, 6);
});

test("ordinal alpha matches the krippendorff package", () => {
  const units = a.map((grade, i) => [grade, b[i], c[i]]);
  expect(krippendorffOrdinal(units)).toBeCloseTo(0.810478199718706, 6);
});

test("judges who always agree score 1", () => {
  expect(weightedKappa(a, a)).toBe(1);
  expect(krippendorffOrdinal(a.map((grade) => [grade, grade, grade]))).toBe(1);
});
