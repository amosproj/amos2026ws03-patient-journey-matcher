import { createHash } from "node:crypto";
import type { JourneyEvent, JourneyState } from "@matcher/core";
import catalog from "../models.json" with { type: "json" };

/** The encoders, shared with their worker (scripts/semantic.py): a new one is an entry there. */
const models = catalog.encoders.models;
export type Model = keyof typeof models;
export const instruction =
  "Given a patient's current medical situation and history, retrieve resources relevant to the current situation.";
/** The start of a text that is sent: several times what the encoder reads of it (`maxTokens`). */
const MAX_CHARACTERS = 20_000;

export function parseModel(value: string): Model {
  if (Object.hasOwn(models, value)) return value as Model;
  throw new Error(
    `SEMANTIC_MODEL must be one of: ${Object.keys(models).join(", ")}`,
  );
}

/**
 * What the worker must encode with; it refuses a request that names another setting. The index
 * table is named after these values in this order, so a change here starts a new index.
 */
export function configuration(model: Model) {
  const { repository, revision, pooling, dimensions } = models[model];
  return {
    model,
    repository,
    revision,
    pooling,
    template: 1,
    maxTokens: 512,
    dimensions,
    attention: "sdpa",
    instruction,
  };
}

export function indexTable(model: Model): string {
  // One index for every device: the worker chooses its device, which changes a vector only by
  // rounding. Hashed with "cpu", so the tables keep the names they got when it was a setting.
  const hash = createHash("sha256")
    .update(JSON.stringify({ ...configuration(model), device: "cpu" }))
    .digest("hex")
    .slice(0, 16);
  return `ai_summary.${model}_${hash}`;
}

function eventText(event: JourneyEvent): string {
  const parameters = Object.entries(event.parameters ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
  return [event.date, event.type, event.label, ...parameters].join("\n");
}

export function queryText(state: JourneyState): string {
  return [
    "Current situation",
    eventText(state.focus),
    "Medical history (newest first)",
    ...state.context
      .toSorted((a, b) => b.date.localeCompare(a.date))
      .map(eventText),
  ].join("\n");
}

export interface Encoder {
  encode(
    model: Model,
    mode: "query" | "document",
    texts: string[],
  ): Promise<number[][]>;
}

// the worker refuses longer texts and half character pairs
export const cut = (text: string) =>
  text.slice(0, MAX_CHARACTERS).toWellFormed();

/** Posts JSON to the worker's `path` and resolves its answer; loopback hosts only. */
export function createWorkerPost(
  path: string,
  unavailable: string,
  url = process.env.SEMANTIC_URL || "http://127.0.0.1:8766",
) {
  const endpoint = new URL(path, url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) {
    throw new Error("SEMANTIC_URL must use a loopback host");
  }
  return async (body: object, timeoutMs: number): Promise<unknown> => {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(unavailable);
    return response.json();
  };
}

export function createEncoder(url?: string): Encoder {
  const post = createWorkerPost("/encode", "Semantic encoder unavailable", url);
  return {
    async encode(model, mode, texts) {
      const data = (await post(
        { ...configuration(model), mode, texts: texts.map(cut) },
        mode === "document" ? 180_000 : 45_000,
      )) as { vectors?: unknown };
      if (
        !Array.isArray(data.vectors) ||
        data.vectors.length !== texts.length
      ) {
        throw new Error("Invalid embedding count");
      }
      return data.vectors.map((vector: unknown) => {
        if (
          !Array.isArray(vector) ||
          vector.length !== models[model].dimensions ||
          !vector.every(
            (value) => typeof value === "number" && Number.isFinite(value),
          ) ||
          Math.abs(Math.hypot(...vector) - 1) > 0.01
        ) {
          throw new Error("Invalid embedding vector");
        }
        return vector as number[];
      });
    },
  };
}
