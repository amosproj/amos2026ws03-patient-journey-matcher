import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import titles from "./patients.json" with { type: "json" };
import { createPatients } from "./patients.ts";

const folder = fileURLToPath(new URL("../../../patientdata/", import.meta.url));
const patients = createPatients(folder);

test("every synthetic patient is listed, in the order of patients.json", async () => {
  const list = await patients.list();
  const titled = Object.values(titles).flatMap(Object.keys);
  expect(list.map(({ id }) => id)).toEqual(titled);
  const folders = readdirSync(folder, { withFileTypes: true });
  expect(titled.toSorted()).toEqual(
    folders
      .filter((entry) => entry.isDirectory())
      .map(({ name }) => name)
      .toSorted(),
  );
  expect(list[0]).toMatchObject({
    id: "Patient-5",
    title: "Prostate cancer, PSA relapse after surgery",
    area: "Prostate cancer",
  });
  expect(list[0].events).toHaveLength(24);
});

test("a patient has a timeline and, if there is one, a graph", async () => {
  const [both, one] = await Promise.all([
    patients.open("Patient-5"),
    patients.open("Stroke"),
  ]);
  expect(both?.graph?.graph?.nodes.length).toBeGreaterThan(1);
  expect(one?.timeline).toBeDefined();
  expect(one?.graph).toBeUndefined();
});

test.each([
  "Patient-99",
  "",
  "..",
  "../patientdata/Patient-5",
  "patientdata.md",
])("%j is no patient", async (id) => {
  expect(await patients.open(id)).toBeUndefined();
});
