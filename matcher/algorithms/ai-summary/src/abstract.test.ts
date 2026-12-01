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

test("defaults to Gemma 3 1B on every platform", () => {
  vi.stubEnv("SUMMARY_MODEL", "");
  expect(generationConfiguration()).toMatchObject({
    model: "gemma-3-1b-it",
    repository: "google/gemma-3-1b-it",
  });
});

test.each([
  "gemma-3-1b-it",
  "gemma-3-4b-it",
  "gemma-3-12b-it",
  "gemma-3-27b-it",
])("selects %s through configuration", (model) => {
  vi.stubEnv("SUMMARY_MODEL", model);
  const selected = generationConfiguration();
  expect(selected).toMatchObject({ model, repository: `google/${model}` });
  expect(selected.revision).toMatch(/^[a-f0-9]{40}$/);
  expect(JSON.parse(createAbstractGenerator().key)).toEqual(selected);
});

test("rejects unknown summary models", () => {
  expect(() => generationConfiguration("unknown-model")).toThrow(
    "SUMMARY_MODEL",
  );
});

test("isolates cached summaries by selected model", () => {
  vi.stubEnv("SUMMARY_MODEL", "gemma-3-1b-it");
  const small = createAbstractGenerator().key;
  vi.stubEnv("SUMMARY_MODEL", "gemma-3-4b-it");
  expect(createAbstractGenerator().key).not.toBe(small);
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
