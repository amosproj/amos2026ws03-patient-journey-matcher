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
  expect(JSON.parse(createAbstractGenerator().key)).toEqual(selected);
});

test("rejects unknown summary models", () => {
  expect(() => generationConfiguration("unknown-model")).toThrow(
    "SUMMARY_MODEL",
  );
});

test("sends source text to the pinned local Gemma generator and returns generated prose", async () => {
  vi.spyOn(Date, "now").mockReturnValue(1000);
  const fetch = vi.fn(async () =>
    Response.json({ summary: "  Generated abstract.  " }),
  );
  vi.stubGlobal("fetch", fetch);
  const signal = AbortSignal.timeout(1000);
  const generator = createAbstractGenerator("http://localhost:8766");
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
      createAbstractGenerator().generate(
        "Source",
        "abstract",
        AbortSignal.timeout(1000),
      ),
    ).rejects.toThrow("Invalid generated summary");
  },
);

test("refuses remote generation endpoints", () => {
  expect(() => createAbstractGenerator("https://example.com")).toThrow(
    "loopback",
  );
});

test("reports an unavailable generator", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
  await expect(
    createAbstractGenerator().generate(
      "Source",
      "abstract",
      AbortSignal.timeout(1000),
    ),
  ).rejects.toThrow("HTTP 503");
});

test("identifies a stale worker that has no summarization endpoint", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  await expect(
    createAbstractGenerator("http://localhost:12345").generate(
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
