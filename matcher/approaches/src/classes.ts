import type { JourneyState, Matcher, MatchOptions } from "@matcher/core";
import type { Queryable } from "@matcher/db";
import { conceptOf, patientDiagnoses } from "@matcher/graph";
import classDiagnoses from "../data/class-diagnoses.json" with { type: "json" };

/** Codes and MeSH IDs, separated by spaces. `not`: a disease that has a class of its own. */
type ClassDiagnoses = { icd: string; mesh: string; not?: string };
const CLASSES = Object.entries<ClassDiagnoses>(classDiagnoses);
/** The classes of a MeSH disease, by its ID: those whose MeSH diseases are or include it. */
const BY_MESH = new Map<string, string[]>();
for (const [name, { mesh, not }] of CLASSES) {
  const ids = new Set(mesh.split(" ").map((id) => `mesh:${id}`));
  // a Set also visits what is added on the way: the narrower diseases of the narrower ones
  for (const id of ids)
    for (const narrower of conceptOf(id)?.narrower ?? []) ids.add(narrower);
  for (const id of ids)
    if (id !== `mesh:${not}`)
      BY_MESH.set(id, [...(BY_MESH.get(id) ?? []), name]);
}

/**
 * The disease classes (`document_classes`) of all diagnoses of a patient: of those the graph
 * approach reads, which also come from text, and of the ICD-10 codes recorded.
 */
export function patientClasses(state: JourneyState): string[] {
  const { ids, codes } = patientDiagnoses(state);
  const found = new Set(ids.flatMap((id) => BY_MESH.get(id) ?? []));
  for (const [name, { icd }] of CLASSES)
    if (
      icd
        .split(" ")
        .some((prefix) => codes.some((code) => code.startsWith(prefix)))
    )
      found.add(name);
  return [...found].sort();
}

/** `CLASS_FILTER`: 1 searches only the documents of the patient's classes; 0, the default, all. */
export function readClassFilter(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const value = env.CLASS_FILTER?.trim() || "0";
  if (value !== "0" && value !== "1")
    throw new RangeError("CLASS_FILTER must be 0 or 1");
  return value === "1";
}

/**
 * The classes to search for a patient: those that documents have. None, so all documents, if the
 * patient has no class or no document has one of them.
 */
export async function searchedClasses(
  db: Queryable,
  state: JourneyState,
  trace?: MatchOptions["trace"],
): Promise<Pick<MatchOptions, "classes">> {
  const patient = patientClasses(state);
  const { rows } = await db.query<{ class: string }>(
    `SELECT class FROM unnest($1::text[]) AS class
      WHERE EXISTS (SELECT FROM document_classes AS c WHERE c.class = class.class)`,
    [patient],
  );
  const classes = rows.map((row) => row.class);
  trace?.("classes", { patient, searched: classes });
  return classes.length > 0 ? { classes } : {};
}

/** `matcher` on the documents of the patient's classes (`searchedClasses`). Traces `classes`. */
export function createClassMatcher(db: Queryable, matcher: Matcher): Matcher {
  return {
    match: async (state, options) =>
      matcher.match(state, {
        ...options,
        ...(await searchedClasses(db, state, options.trace)),
      }),
  };
}
