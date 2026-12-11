import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import { expect, test } from "vitest";
import { createReranker } from "./reranker.ts";

test("refuses scores that do not fit the documents", async () => {
  let scores: unknown;
  const answering = await worker((_request, response) =>
    response.end(JSON.stringify({ scores })),
  );
  const reranker = createReranker(answering.url);
  for (scores of [[0.5], [0.5, 1.5], [0.5, null], "0.5"]) {
    await expect(
      reranker.rerank("qwen-4b", "query", ["one", "two"]),
    ).rejects.toMatchObject({
      kind: "invalid",
      message: "Invalid reranker scores",
    });
  }
  await answering.close();
});

test("asks where the reranker stopped reading only when told to, and passes the answer on", async () => {
  const asked: unknown[] = [];
  let queryEnd: unknown = 5;
  const answering = await worker(async (request, response) => {
    asked.push(JSON.parse(await text(request)).offsets);
    response.end(JSON.stringify({ scores: [0.5], queryEnd }));
  });
  const reranker = createReranker(answering.url);
  expect(await reranker.rerank("qwen-4b", "query", ["one"], true)).toEqual({
    scores: [0.5],
    queryEnd: 5,
  });
  queryEnd = null; // a worker that cannot tell
  expect(await reranker.rerank("qwen-4b", "query", ["one"])).toEqual({
    scores: [0.5],
  });
  expect(asked).toEqual([true, undefined]);
  await answering.close();
});

/** A worker on a free port of this machine that answers with `handler`. */
async function worker(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test("tells a reranker that is not running from one that is slow, fails or answers no JSON", async () => {
  const rerank = (url: string, timeoutMs?: number) =>
    createReranker(url, timeoutMs).rerank("qwen-4b", "query", ["one"]);
  const stopped = await worker(() => {});
  await stopped.close();
  await expect(rerank(stopped.url)).rejects.toMatchObject({
    name: "WorkerError",
    kind: "unreachable",
    message: `Nothing answers at ${stopped.url}: the reranker is not running`,
  });

  const slow = await worker(() => {});
  await expect(rerank(slow.url, 50)).rejects.toMatchObject({
    kind: "timeout",
    timeoutMs: 50,
    message: "The reranker did not answer within 0.05 s",
  });
  await slow.close();

  const missing = await worker((_request, response) => {
    response.writeHead(
      503,
      "Model not downloaded: run scripts/semantic.py with --download",
    );
    response.end();
  });
  await expect(rerank(missing.url)).rejects.toMatchObject({
    kind: "http",
    status: 503,
    message:
      "The reranker answered HTTP 503: Model not downloaded: run scripts/semantic.py with --download",
  });
  await missing.close();

  const crashed = await worker((request) => request.socket.destroy());
  await expect(rerank(crashed.url)).rejects.toMatchObject({
    kind: "unreachable",
    message: `The reranker at ${crashed.url} closed the connection before it answered (ECONNRESET)`,
  });
  await crashed.close();

  const garbled = await worker((_request, response) => response.end("{"));
  await expect(rerank(garbled.url)).rejects.toMatchObject({
    kind: "invalid",
    message: "The answer of the reranker is no JSON",
  });
  await garbled.close();
});

test("refuses a reranker outside this machine", () => {
  expect(() => createReranker("http://example.org:8766")).toThrow(
    "SEMANTIC_URL must use a loopback host",
  );
});
