import catalog from "../models.json" with { type: "json" };

export type SummaryModel = keyof typeof catalog.models;

export function generationConfiguration(
  value = process.env.SUMMARY_MODEL || catalog.default,
) {
  if (!Object.hasOwn(catalog.models, value)) {
    throw new Error(
      `SUMMARY_MODEL must be one of: ${Object.keys(catalog.models).join(", ")}`,
    );
  }
  const model = value as SummaryModel;
  return { model, ...catalog.models[model], template: 4 };
}

export type SummarySource = "abstract" | "full_text";

function unavailable(message: string) {
  return Object.assign(new Error(message), {
    code: "SUMMARY_GENERATION_FAILED",
  });
}

export interface AbstractGenerator {
  /** Changes with the model revision or prompt, so older summaries are not reused. */
  key: string;
  generate(
    text: string,
    source: SummarySource,
    signal: AbortSignal,
  ): Promise<string>;
}

/** Local generative worker; retrieval still uses the separate Qwen/BGE encoder. */
export function createAbstractGenerator(
  url = process.env.SUMMARY_URL ||
    process.env.SEMANTIC_URL ||
    "http://127.0.0.1:8766",
): AbstractGenerator {
  const configuration = generationConfiguration();
  const endpoint = new URL("/summarize", url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) {
    throw new Error("SUMMARY_URL must use a loopback host");
  }
  return {
    key: JSON.stringify(configuration),
    async generate(text, source, signal) {
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: "POST",
          redirect: "error",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...configuration,
            text,
            source,
            expires_at: Date.now() + 180_000,
          }),
          signal,
        });
      } catch {
        throw unavailable(
          signal.aborted
            ? "Gemma summarization exceeded the request time limit."
            : `Cannot reach the Gemma summary worker at ${endpoint.origin}.`,
        );
      }
      if (!response.ok) {
        throw unavailable(
          response.status === 404
            ? `The worker at ${endpoint.origin} does not support Gemma summaries (HTTP 404). Open the URL printed by the latest make debug-ai command.`
            : response.status === 504
              ? "Gemma summarization exceeded the worker time limit."
              : `The Gemma summary worker at ${endpoint.origin} returned HTTP ${response.status}.`,
        );
      }
      const data = (await response.json()) as { summary?: unknown };
      if (
        typeof data.summary !== "string" ||
        !data.summary.trim() ||
        data.summary.length > 5000
      ) {
        throw unavailable("Invalid generated summary from Gemma.");
      }
      return data.summary.trim();
    },
  };
}
