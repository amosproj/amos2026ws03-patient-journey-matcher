import { expect, test } from "vitest";
import { benjaminiHochberg, signFlipTest } from "./significance.ts";

test("the sign-flip test counts the sign patterns at least as far from 0", () => {
  // 16 patterns; only all plus and all minus reach a sum of 4.
  expect(signFlipTest([1, 1, 1, 1])).toBe(2 / 16);
  // Sums 4, 2, -2, -4: two of four reach the observed 4.
  expect(signFlipTest([3, 1])).toBe(0.5);
  // The same test whichever variant is subtracted from the other.
  expect(signFlipTest([-3, -1])).toBe(0.5);
});

test("differences that cancel out are what chance gives", () => {
  expect(signFlipTest([0.2, -0.2])).toBe(1);
  expect(signFlipTest([0, 0, 0])).toBe(1);
  expect(signFlipTest([])).toBe(1);
});

test("the sign-flip test is exact for the 19 journeys of the benchmark", () => {
  const differences = Array.from({ length: 19 }, () => 0.1);
  expect(signFlipTest(differences)).toBe(2 / 2 ** 19);
  expect(() => signFlipTest(Array.from({ length: 26 }, () => 1))).toThrow(
    "at most 25",
  );
});

test("Benjamini-Hochberg corrects for the number of comparisons", () => {
  const adjusted = benjaminiHochberg([0.01, 0.04, 0.03, 0.005]);
  [0.02, 0.04, 0.04, 0.02].forEach((expected, index) => {
    expect(adjusted[index]).toBeCloseTo(expected);
  });
  expect(benjaminiHochberg([0.6, 0.9])).toEqual([0.9, 0.9]);
  expect(benjaminiHochberg([])).toEqual([]);
});
