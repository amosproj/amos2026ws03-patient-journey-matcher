import { request } from "node:http";

/** The start of a text that is sent: several times what the encoder reads of it (`maxTokens`). */
const MAX_CHARACTERS = 20_000;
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
