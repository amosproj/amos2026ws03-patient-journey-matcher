import type {
  MatchResult,
  SourceDownloads,
} from "@matcher/mcp-server/contract";
import type { Benchmark } from "../benchmark.ts";
import type { PatientInput } from "../input.ts";
import type { Patient, PatientSummary } from "../patients.ts";

export type Source = MatchResult["results"][number];

/** An answer of the matcher or the reason why there is none, and how long it took. */
export type Reply<Answer> = { seconds: number } & (
  | { answer: Answer; error?: undefined }
  | { answer?: undefined; error: { code: string; message: string } }
);

/** The demo server refused a request; the message is for the visitor. */
class Refusal extends Error {}

/** What the visitor reads about a failure. An error of the page itself goes to the console. */
export function reasonOf(error: unknown, otherwise = ""): string {
  if (error instanceof Refusal) return error.message;
  console.error(error);
  return otherwise;
}

async function ask<Answer>(path: string, init?: RequestInit): Promise<Answer> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new Refusal("The demo server does not answer. Is it still running?");
  }
  const body = await response.json();
  if (!response.ok) throw new Refusal(body.message);
  return body;
}

const post = (body: string, signal?: AbortSignal): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body,
  signal,
});

export const listPatients = () => ask<PatientSummary[]>("/api/patients");
export const openPatient = (id: string) =>
  ask<Patient>(`/api/patient?id=${encodeURIComponent(id)}`);
/** Checks a file of the visitor and prepares it like a stored patient. */
export const readFile = (text: string) =>
  ask<PatientInput>("/api/read", post(text));
export const match = (request: object, signal: AbortSignal) =>
  ask<Reply<MatchResult>>("/api/match", post(JSON.stringify(request), signal));
export const getBenchmark = () => ask<Benchmark>("/api/benchmark");
export const getSource = (id: string) =>
  ask<Reply<SourceDownloads>>(`/api/source?id=${encodeURIComponent(id)}`);
