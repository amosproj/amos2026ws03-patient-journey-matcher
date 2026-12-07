import { createHash } from "node:crypto";
import type { JourneyEvent, JourneyState } from "@matcher/core";
import catalog from "../models.json" with { type: "json" };

/** The encoders, shared with their worker (scripts/semantic.py): a new one is an entry there. */
const models = catalog.encoders.models;
export type Model = keyof typeof models;
const instruction =
  "Given a patient's current medical situation and history, retrieve resources relevant to the current situation.";
/** The start of a text that is sent: several times what the encoder reads of it (`maxTokens`). */
const MAX_CHARACTERS = 20_000;
// CPU and MPS encode texts in sequence. Short explanation batches can report progress sooner.
const SERIAL_BATCH_SIZE = 4;
// The worker can switch to CPU during inference, so refresh its device periodically.
const DEVICE_CACHE_MS = 10_000;
export type EncodedBatch = (vectors: number[][], start: number) => void;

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

export function eventText(event: JourneyEvent): string {
  const parameters = Object.entries(event.parameters ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
  return [event.date, event.type, event.label, ...parameters].join("\n");
}

export function queryText(
  state: JourneyState,
  include = (_event: JourneyEvent) => true,
): string {
  return [
    "Current situation",
    ...(include(state.focus) ? [eventText(state.focus)] : []),
    "Medical history (newest first)",
    ...state.context
      .filter(include)
      .toSorted((a, b) => b.date.localeCompare(a.date))
      .map(eventText),
  ].join("\n");
}

export interface Encoder {
  encode(
    model: Model,
    mode: "query" | "document",
    texts: string[],
    onBatch?: EncodedBatch,
  ): Promise<number[][]>;
  visibleDocumentEnd?(model: Model, text: string): Promise<number | undefined>;
}

export function createEncoder(
  url = process.env.SEMANTIC_URL || "http://127.0.0.1:8766",
): Encoder {
  const endpoint = new URL("/encode", url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) {
    throw new Error("SEMANTIC_URL must use a loopback host");
  }
  let cachedDevice: { cuda: boolean; expiresAt: number } | undefined;
  let healthCheck: Promise<boolean> | undefined;

  async function checkCuda(): Promise<boolean> {
    try {
      const response = await fetch(new URL("/health", endpoint), {
        redirect: "error",
        signal: AbortSignal.timeout(1_000),
      });
      if (!response.ok) return false;
      const health = (await response.json()) as { device?: unknown } | null;
      const device = health?.device;
      if (device !== "cuda" && device !== "cpu" && device !== "mps") {
        return false;
      }
      const cuda = device === "cuda";
      cachedDevice = { cuda, expiresAt: performance.now() + DEVICE_CACHE_MS };
      return cuda;
    } catch {
      return false;
    }
  }

  async function usesCuda(): Promise<boolean> {
    if (cachedDevice && performance.now() < cachedDevice.expiresAt) {
      return cachedDevice.cuda;
    }
    healthCheck ??= checkCuda().finally(() => {
      healthCheck = undefined;
    });
    return healthCheck;
  }

  async function request(
    model: Model,
    mode: "query" | "document",
    texts: string[],
    offsets = false,
  ) {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...configuration(model),
        mode,
        ...(offsets && { offsets: true }),
        // The worker refuses a longer text, and one with half a character pair after the cut.
        texts: texts.map((text) =>
          text.slice(0, MAX_CHARACTERS).toWellFormed(),
        ),
      }),
      signal: AbortSignal.timeout(mode === "document" ? 180_000 : 45_000),
    });
    if (!response.ok) throw new Error("Semantic encoder unavailable");
    return (await response.json()) as {
      vectors?: unknown;
      visibleEnd?: unknown;
    };
  }
  async function encodeBatch(
    model: Model,
    mode: "query" | "document",
    texts: string[],
  ): Promise<number[][]> {
    const data = await request(model, mode, texts);
    if (!Array.isArray(data.vectors) || data.vectors.length !== texts.length) {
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
  }

  return {
    async visibleDocumentEnd(model, document) {
      const { visibleEnd } = await request(model, "document", [document], true);
      return typeof visibleEnd === "number" &&
        Number.isSafeInteger(visibleEnd) &&
        visibleEnd >= 0 &&
        visibleEnd <= document.length
        ? visibleEnd
        : undefined;
    },
    async encode(model, mode, texts, onBatch) {
      if (
        (mode === "document" && !onBatch) ||
        texts.length <= SERIAL_BATCH_SIZE ||
        (await usesCuda())
      ) {
        const vectors = await encodeBatch(model, mode, texts);
        onBatch?.(vectors, 0);
        return vectors;
      }
      const vectors: number[][] = [];
      for (let start = 0; start < texts.length; start += SERIAL_BATCH_SIZE) {
        const batch = texts.slice(start, start + SERIAL_BATCH_SIZE);
        const encoded = await encodeBatch(model, mode, batch);
        vectors.push(...encoded);
        onBatch?.(encoded, start);
      }
      return vectors;
    },
  };
}
