import catalog from "../models.json" with { type: "json" };
import { createWorkerPost, cut, WorkerError } from "./worker.ts";

/** The encoders, shared with their worker (scripts/semantic.py): a new one is an entry there. */
const models = catalog.encoders.models;
export type Model = keyof typeof models;
export const instruction =
  "Given a patient's current medical situation and history, retrieve resources relevant to the current situation.";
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
  const post = createWorkerPost("/encode", "the encoder", url);
  const healthUrl = new URL("/health", url);
  let cachedDevice: { cuda: boolean; expiresAt: number } | undefined;
  let healthCheck: Promise<boolean> | undefined;

  async function checkCuda(): Promise<boolean> {
    try {
      const response = await fetch(healthUrl, {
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

  async function send(
    model: Model,
    mode: "query" | "document",
    texts: string[],
    offsets = false,
  ) {
    return (await post(
      {
        ...configuration(model),
        mode,
        ...(offsets && { offsets: true }),
        texts: texts.map(cut),
      },
      mode === "document" ? 180_000 : 45_000,
    )) as { vectors?: unknown; visibleEnd?: unknown };
  }
  async function encodeBatch(
    model: Model,
    mode: "query" | "document",
    texts: string[],
  ): Promise<number[][]> {
    const data = await send(model, mode, texts);
    if (!Array.isArray(data?.vectors) || data.vectors.length !== texts.length) {
      throw new WorkerError("Invalid embedding count", "invalid");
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
        throw new WorkerError("Invalid embedding vector", "invalid");
      }
      return vector as number[];
    });
  }

  return {
    async visibleDocumentEnd(model, document) {
      const { visibleEnd } = await send(model, "document", [document], true);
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
