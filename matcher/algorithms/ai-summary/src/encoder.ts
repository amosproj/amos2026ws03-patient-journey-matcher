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

/** Why a request to the worker failed. */
export type WorkerFailure = "unreachable" | "timeout" | "http" | "invalid";

/**
 * A failed request to the worker. The message is for the developer and can name the worker's
 * address; `kind`, `status` and `timeoutMs` say what happened without it.
 */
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

/**
 * POSTs `body` as JSON and resolves the answer's status and text. By node:http, not fetch: fetch
 * gives up when the answer has not started after 300 s, and a reranker without an NVIDIA GPU can
 * take longer.
 */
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

/**
 * Posts JSON to the worker's `path` and resolves its answer; loopback hosts only. Fails with a
 * WorkerError that tells a worker that is not running from one that took too long, refused the
 * request or answered with something that is not JSON. `name` is the worker's part, such as
 * "the reranker".
 */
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

export function createEncoder(url?: string): Encoder {
  const post = createWorkerPost("/encode", "the encoder", url);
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
