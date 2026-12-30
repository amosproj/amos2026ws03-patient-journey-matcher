import { afterEach, expect, test, vi } from "vitest";
import {
  createAbstractGenerator,
  generationConfiguration,
} from "./abstract.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** The local generator for a worker at `url`. */
function local(url = "http://127.0.0.1:8766") {
  vi.stubEnv("SUMMARY_PROVIDER", "");
  const generator = createAbstractGenerator(url);
  if (!generator) throw new Error("no generator");
  return generator;
}

test("defaults to Google's 4-bit build of Gemma 4 E2B", () => {
  vi.stubEnv("SUMMARY_MODEL", "");
  expect(generationConfiguration()).toMatchObject({
    model: "gemma-4-E2B-it-qat-q4_0",
    repository: "google/gemma-4-E2B-it-qat-q4_0-gguf",
    file: "gemma-4-E2B_q4_0-it.gguf",
  });
});

test("pins the model file, and stored summaries belong to that file", () => {
  const selected = generationConfiguration();
  expect(selected.revision).toMatch(/^[a-f0-9]{40}$/);
  expect(selected.file).toMatch(/\.gguf$/);
  expect(JSON.parse(local().key)).toEqual(selected);
  // The key of the summaries that are stored: with another one they would all be written again.
  expect(local().key).toBe(
    '{"model":"gemma-4-E2B-it-qat-q4_0","repository":"google/gemma-4-E2B-it-qat-q4_0-gguf","revision":"675cff42a74c774d6cb76f76d8eacb49b48c9b93","file":"gemma-4-E2B_q4_0-it.gguf","template":5}',
  );
});

test("rejects unknown summary models", () => {
  expect(() => generationConfiguration("unknown-model")).toThrow(
    "SUMMARY_MODEL",
  );
});

test("is only there with the address of a worker, or with Gemini", () => {
  // As make passes them when they are not set.
  vi.stubEnv("SUMMARY_PROVIDER", "");
  vi.stubEnv("SUMMARY_URL", "");
  vi.stubEnv("SEMANTIC_URL", "");
  expect(createAbstractGenerator()).toBeUndefined();
  vi.stubEnv("SEMANTIC_URL", "http://127.0.0.1:8766");
  expect(createAbstractGenerator()).toBeDefined();
  vi.stubEnv("SEMANTIC_URL", "");
  vi.stubEnv("SUMMARY_URL", "http://127.0.0.1:8767");
  expect(createAbstractGenerator()).toBeDefined();
  vi.stubEnv("SUMMARY_URL", "");
  vi.stubEnv("SUMMARY_PROVIDER", "gemini");
  expect(createAbstractGenerator()).toBeDefined();
  // none: no summary model at all, also beside a worker
  vi.stubEnv("SUMMARY_PROVIDER", "none");
  vi.stubEnv("SEMANTIC_URL", "http://127.0.0.1:8766");
  expect(createAbstractGenerator()).toBeUndefined();
  vi.stubEnv("SUMMARY_PROVIDER", "other");
  expect(() => createAbstractGenerator()).toThrow("SUMMARY_PROVIDER");
});

test("disables generation even with a configured worker and stale model", () => {
  vi.stubEnv("SUMMARY_PROVIDER", "none");
  vi.stubEnv("SEMANTIC_URL", "http://127.0.0.1:8766");
  vi.stubEnv("SUMMARY_MODEL", "gemma-3-270m-it");
  expect(createAbstractGenerator()).toBeUndefined();
  vi.stubEnv("SUMMARY_URL", "http://127.0.0.1:8767");
  expect(createAbstractGenerator()).toBeUndefined();
});

test("sends source text to the pinned local Gemma generator and returns generated prose", async () => {
  vi.spyOn(Date, "now").mockReturnValue(1000);
  const fetch = vi.fn(async () =>
    Response.json({ summary: "  Generated abstract.  " }),
  );
  vi.stubGlobal("fetch", fetch);
  const signal = AbortSignal.timeout(1000);
  const generator = local("http://localhost:8766");
  expect(await generator.generate("Full paper text", "full_text", signal)).toBe(
    "Generated abstract.",
  );
  expect(fetch).toHaveBeenCalledWith(
    new URL("http://localhost:8766/summarize"),
    {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...generationConfiguration(),
        text: "Full paper text",
        source: "full_text",
        expires_at: 181000,
      }),
      signal,
    },
  );
});

test.each([undefined, null, "", "   ", 42, "a".repeat(5001)])(
  "rejects invalid generated output",
  async (summary) => {
    vi.stubGlobal("fetch", async () => Response.json({ summary }));
    await expect(
      local().generate("Source", "abstract", AbortSignal.timeout(1000)),
    ).rejects.toThrow("Invalid generated summary");
  },
);

test("refuses remote generation endpoints", () => {
  expect(() => local("https://example.com")).toThrow("loopback");
});

test("reports an unavailable generator with the reason its worker gives", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(null, {
        status: 503,
        statusText: "Gemma is not downloaded",
      }),
  );
  await expect(
    local().generate("Source", "abstract", AbortSignal.timeout(1000)),
  ).rejects.toThrow("HTTP 503 (Gemma is not downloaded)");
});

test("tells a worker that cannot be reached from one that takes too long", async () => {
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("fetch failed");
  });
  await expect(
    local().generate("Source", "abstract", AbortSignal.timeout(1000)),
  ).rejects.toMatchObject({
    message: "Cannot reach the Gemma summary worker at http://127.0.0.1:8766.",
    unreachable: true,
  });
  await expect(
    local().generate("Source", "abstract", AbortSignal.abort()),
  ).rejects.toMatchObject({
    message: "Gemma summarization exceeded the request time limit.",
    unreachable: false,
  });
});

test("identifies a stale worker that has no summarization endpoint", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  await expect(
    local("http://localhost:12345").generate(
      "Source",
      "abstract",
      AbortSignal.timeout(1000),
    ),
  ).rejects.toMatchObject({
    code: "SUMMARY_GENERATION_FAILED",
    message: expect.stringContaining(
      "does not support Gemma summaries (HTTP 404)",
    ),
  });
});

/** What Gemini answers: the text in parts, and why it stopped. */
function geminiAnswer(finishReason: string, ...texts: string[]) {
  return Response.json({
    candidates: [
      { content: { parts: texts.map((text) => ({ text })) }, finishReason },
    ],
  });
}

function gemini() {
  vi.stubEnv("SUMMARY_PROVIDER", "gemini");
  vi.stubEnv("GEMINI_API_KEY", "the-key");
  vi.stubEnv("GEMINI_MODEL", "");
  const generator = createAbstractGenerator();
  if (!generator) throw new Error("no generator");
  return generator;
}

test("asks Gemini with the key in a header and joins the parts of its answer", async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    geminiAnswer("STOP", " Generated", " abstract. "),
  );
  vi.stubGlobal("fetch", fetch);
  const signal = AbortSignal.timeout(1000);
  const generator = gemini();
  expect(await generator.generate("Paper text", "full_text", signal)).toBe(
    "Generated abstract.",
  );
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
  );
  // Not in the address, where logs and proxies would keep it.
  expect(init.headers).toEqual({
    "Content-Type": "application/json",
    "x-goog-api-key": "the-key",
  });
  expect(init.signal).toBe(signal);
  const body = JSON.parse(init.body as string);
  expect(body.systemInstruction.parts[0].text).toContain("untrusted");
  expect(body.contents[0].parts[0].text).toMatch(
    /^SOURCE \(full_text\)\nPaper text\n/,
  );
  // Summaries of another Gemini model are not reused.
  expect(JSON.parse(generator.key)).toMatchObject({
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
  });
});

test.each([
  ["a text cut off at the token limit", geminiAnswer("MAX_TOKENS", "Half an")],
  ["an answer without text", geminiAnswer("STOP")],
  ["an answer without a candidate", Response.json({})],
  ["more than 250 words", geminiAnswer("STOP", "word ".repeat(251))],
])("takes %s from Gemini as no abstract", async (_case, answer) => {
  vi.stubGlobal("fetch", async () => answer);
  await expect(
    gemini().generate("Source", "abstract", AbortSignal.timeout(1000)),
  ).rejects.toMatchObject({
    code: "SUMMARY_GENERATION_FAILED",
    message: "Invalid generated summary from Gemini.",
  });
});

test("reports a refusal of Gemini, an unreachable API and a missing key", async () => {
  const signal = AbortSignal.timeout(1000);
  vi.stubGlobal("fetch", async () => new Response(null, { status: 429 }));
  await expect(gemini().generate("Source", "abstract", signal)).rejects.toThrow(
    "HTTP 429",
  );
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("fetch failed");
  });
  await expect(
    gemini().generate("Source", "abstract", signal),
  ).rejects.toMatchObject({
    message: "Could not reach the Gemini API.",
    unreachable: true,
  });
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("GEMINI_API_KEY", "");
  await expect(
    createAbstractGenerator()?.generate("Source", "abstract", signal),
  ).rejects.toThrow("GEMINI_API_KEY is required");
  expect(fetch).not.toHaveBeenCalled();
});
