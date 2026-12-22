import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createMcpHttpServer } from "@matcher/mcp-server/http";
import { afterEach, expect, test, vi } from "vitest";
import { createToolCaller } from "./mcp.ts";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/mcp`;
}

const journey = {
  patient_id: "Patient-1",
  events: [{ id: "e1", type: "surgery", label: "OP", date: "2027-01-22" }],
};
const result = {
  algorithm: "keyword",
  focus_event_id: "e1",
  results: [],
  degraded: false,
} as const;

/** The real MCP server with a matcher that answers `result`. */
const matcher = (matchJourney = vi.fn(async () => result)) =>
  createMcpHttpServer({ matchJourney, getSource: vi.fn() } as never);

test("the answer of the MCP server comes back", async () => {
  const callTool = createToolCaller(await listen(matcher()));
  expect(await callTool("match_journey", { journey })).toEqual({
    answer: result,
  });
});

test("a journey that the server refuses comes back as an error", async () => {
  const callTool = createToolCaller(await listen(matcher()));
  const reply = await callTool("match_journey", { journey: {} });
  expect(reply).toMatchObject({ error: { code: "INVALID_REQUEST" } });
});

test("a failure of the tool keeps its code", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const failing = vi.fn(async () => {
    throw new Error("private");
  });
  const callTool = createToolCaller(await listen(matcher(failing)));
  expect(await callTool("match_journey", { journey })).toEqual({
    error: {
      code: "INTERNAL_ERROR",
      message: "The request failed unexpectedly.",
    },
  });
});

test("without a server the matcher is unreachable", async () => {
  const url = await listen(createServer());
  servers.splice(0)[0].close();
  expect(await createToolCaller(url)("match_journey", {})).toEqual({
    error: { code: "UNREACHABLE", message: `No matcher at ${url}.` },
  });
});

test("another program on the port is no matcher", async () => {
  const other = createServer((_, response) => response.end("<html>"));
  const reply = await createToolCaller(await listen(other))("get_source", {});
  expect(reply).toMatchObject({ error: { code: "UNREACHABLE" } });
});

test("a server that does not answer in time is given up", async () => {
  const callTool = createToolCaller(await listen(createServer()), 50);
  const reply = await callTool("match_journey", {});
  expect(reply).toMatchObject({ error: { code: "TIMEOUT" } });
});

test("a call that nobody waits for any more is stopped", async () => {
  const callTool = createToolCaller(await listen(createServer()));
  const left = AbortSignal.timeout(50);
  await expect(callTool("match_journey", {}, left)).rejects.toThrow();
});
