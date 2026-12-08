import { createHash } from "node:crypto";
import { request } from "node:http";
import type { JourneyEvent, JourneyState } from "@matcher/core";
import catalog from "../models.json" with { type: "json" };

/** The encoders, shared with their worker (scripts/semantic.py): a new one is an entry there. */
const models = catalog.encoders.models;
export type Model = keyof typeof models;
export const instruction =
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

/** The history in the order of the query. */
export const newestFirst = (events: readonly JourneyEvent[]) =>
  events.toSorted((a, b) => b.date.localeCompare(a.date));

export function queryText(
  state: JourneyState,
  include = (_event: JourneyEvent) => true,
): string {
  return [
    "Current situation",
    ...(include(state.focus) ? [eventText(state.focus)] : []),
    "Medical history (newest first)",
    ...newestFirst(state.context.filter(include)).map(eventText),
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

// the worker refuses longer texts and half character pairs
export const cut = (text: string) =>
  text.slice(0, MAX_CHARACTERS).toWellFormed();

/** Why a request to the worker failed. */
export type WorkerFailure = "unreachable" | "timeout" | "http" | "invalid";

/** A failed worker request; `kind`, `status` and `timeoutMs` describe it without the address. */
export class WorkerError extends Error {
  readonly kind: WorkerFailure;
  readonly status?: number;
  readonly timeoutMs?: number;

  constructor(
    message: string,
    kind: WorkerFailure,
    status?: number,
    timeoutMs?: number,
  ) {
    super(message);
    this.name = "WorkerError";
    this.kind = kind;
    this.status = status;
    this.timeoutMs = timeoutMs;
  }
}

/** The code of a network error, such as ECONNREFUSED. */
function networkCode(error: unknown): string | undefined {
  const { code, errors } = (error ?? {}) as {
    code?: unknown;
    errors?: unknown[];
  };
  // localhost: one error per address it tried
  const found = code ?? (errors?.[0] as { code?: unknown } | undefined)?.code;
  return typeof found === "string" ? found : undefined;
}

/** POSTs JSON by node:http, as fetch gives up on an answer that has not started after 300 s. */
function postJson(url: URL, body: string, signal: AbortSignal) {
  return new Promise<{ status: number; statusText: string; text: string }>(
    (resolve, reject) => {
      const sent = request(
        url,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
          signal,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("error", reject);
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              statusText: response.statusMessage ?? "",
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      sent.on("error", reject);
      sent.end(body);
    },
  );
}

/** POSTs JSON to the worker's `path` (loopback only); errors are WorkerErrors about `name`. */
export function createWorkerPost(
  path: string,
  name: string,
  url = process.env.SEMANTIC_URL || "http://127.0.0.1:8766",
) {
  const endpoint = new URL(path, url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) {
    throw new Error("SEMANTIC_URL must use a loopback host");
  }
  const Name = name.charAt(0).toUpperCase() + name.slice(1);
  return async (body: object, timeoutMs: number): Promise<unknown> => {
    const signal = AbortSignal.timeout(timeoutMs);
    const answer = await postJson(endpoint, JSON.stringify(body), signal).catch(
      (error: unknown) => {
        if (signal.aborted) {
          throw new WorkerError(
            `${Name} did not answer within ${timeoutMs / 1000} s`,
            "timeout",
            undefined,
            timeoutMs,
          );
        }
        const code = networkCode(error);
        throw new WorkerError(
          code === "ECONNREFUSED"
            ? `Nothing answers at ${endpoint.origin}: ${name} is not running`
            : code === "ECONNRESET"
              ? `${Name} at ${endpoint.origin} closed the connection before it answered (${code})`
              : `${Name} at ${endpoint.origin} could not be reached (${code ?? String(error)})`,
          "unreachable",
        );
      },
    );
    if (answer.status < 200 || answer.status > 299) {
      // the worker's reasons are fixed texts, such as that the model is not downloaded
      const reason = answer.statusText ? `: ${answer.statusText}` : "";
      throw new WorkerError(
        `${Name} answered HTTP ${answer.status}${reason}`,
        "http",
        answer.status,
      );
    }
    try {
      return JSON.parse(answer.text);
    } catch {
      throw new WorkerError(`The answer of ${name} is no JSON`, "invalid");
    }
  };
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
