import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { testDatabaseUrl } from "@matcher/db/testing";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createHarness, type Harness, zenodoSearch } from "./harness.ts";

const databaseUrl = testDatabaseUrl();

describe.skipIf(!databaseUrl)("AI search without its models", () => {
  let h: Harness;
  let ready = true;
  // Stands in for the worker of the models: every text gets the same vector.
  const worker = createServer(async (request, response) => {
    const { texts } = (await json(request)) as { texts: string[] };
    response.statusCode = ready ? 200 : 503;
    response.end(
      JSON.stringify({
        vectors: texts.map(() =>
          Array.from({ length: 1024 }, (_, axis) => Number(axis === 0)),
        ),
      }),
    );
  });
  async function stop() {
    if (!worker.listening) return;
    worker.closeAllConnections();
    await new Promise((resolve) => worker.close(resolve));
  }

  beforeAll(async () => {
    worker.listen(0, "127.0.0.1");
    await once(worker, "listening");
    const { port } = worker.address() as AddressInfo;
    vi.stubEnv("SEMANTIC_URL", `http://127.0.0.1:${port}`);
    vi.stubEnv("SEMANTIC_MODELS", "");
    h = await createHarness(databaseUrl as string, {
      encoder: "qwen",
      reranker: "qwen-4b",
    });
    h.providers.routes.set("/api/records", [
      zenodoSearch([
        { id: "301", title: "Olaparib clinical evidence" },
        { id: "302", title: "Weather observations" },
      ]),
    ]);
    expect((await h.crawl()).failures).toBe(0);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await h?.close();
    await stop();
  });

  /** Both AI algorithms answer with what `keyword` finds, and with `reason`. */
  async function expectFallback(reason: string) {
    const keyword = await h.match();
    expect(keyword.results.map((hit) => hit.source_id)).toEqual(["zenodo:301"]);
    for (const algorithm of ["ai_summary", "ai_summary_rerank"]) {
      expect(await h.match({ algorithm })).toEqual({
        ...keyword,
        degraded: true,
        degraded_reason: `${reason}; these are the results of keyword.`,
      });
    }
  }

  test("falls back to keyword only once the approach is set up", async () => {
    const unavailable = await h.client.callTool({
      name: "match_journey",
      arguments: {
        journey: {
          patient_id: "synthetic",
          events: [
            { id: "e", type: "therapy", label: "Olaparib", date: "2026-01-01" },
          ],
        },
        algorithm: "ai_summary",
      },
    });
    expect(unavailable.isError).toBe(true);
    expect(JSON.stringify(unavailable.content)).toContain("NOT_AVAILABLE");

    await h.index();
    expect(await h.match({ algorithm: "ai_summary" })).toMatchObject({
      algorithm: "ai_summary",
      degraded: false,
    });

    ready = false;
    await expectFallback("The encoder failed with HTTP 503");
    await stop();
    await expectFallback("The encoder is not reachable");
  });
});
