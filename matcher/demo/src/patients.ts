import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type PatientInput, readInput } from "./input.ts";
import titles from "./patients.json" with { type: "json" };

/** A synthetic patient in the list of the start screen. */
export interface PatientSummary {
  id: string;
  title: string;
  /** The heading it stands under. */
  area: string;
  /** What the start screen draws of its journey. */
  events: { date: string; type: string }[];
}

export interface Patient {
  id: string;
  title: string;
  timeline?: PatientInput;
  graph?: PatientInput;
}

export interface Patients {
  list(): Promise<PatientSummary[]>;
  /** `undefined` if there is no such patient. */
  open(id: string): Promise<Patient | undefined>;
}

const TITLES = new Map(
  Object.entries(titles).flatMap(([area, patients]) =>
    Object.entries(patients).map(([id, title]) => [id, { area, title }]),
  ),
);
const ORDER = [...TITLES.keys()];

/**
 * The patients of `patientdata/`, read again on every call. Their titles are in
 * `patients.json`; a new folder without one is listed last under its own name.
 */
export function createPatients(folder: string): Patients {
  const names = async () => {
    const entries = await readdir(folder, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map(({ name }) => name);
  };
  const read = async (id: string, file: string) => {
    try {
      const text = await readFile(join(folder, id, file), "utf8");
      return readInput(JSON.parse(text));
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") return undefined;
      throw error;
    }
  };
  const place = (id: string) => {
    const place = ORDER.indexOf(id);
    return place === -1 ? ORDER.length : place;
  };
  return {
    async list() {
      const ids = await names();
      const patients = await Promise.all(
        ids.map(async (id) => {
          const input =
            (await read(id, "timeline.json")) ?? (await read(id, "graph.json"));
          if (!input) return [];
          const { area = "More journeys", title = id } = TITLES.get(id) ?? {};
          const events = input.journey.events.map(({ date, type }) => ({
            date,
            type,
          }));
          return [{ id, title, area, events }];
        }),
      );
      return patients
        .flat()
        .sort((a, b) => place(a.id) - place(b.id) || a.id.localeCompare(b.id));
    },
    async open(id) {
      if (!(await names()).includes(id)) return undefined;
      const [timeline, graph] = await Promise.all([
        read(id, "timeline.json"),
        read(id, "graph.json"),
      ]);
      if (!timeline && !graph) return undefined;
      const title = TITLES.get(id)?.title ?? id;
      return {
        id,
        title,
        ...(timeline && { timeline }),
        ...(graph && { graph }),
      };
    },
  };
}
