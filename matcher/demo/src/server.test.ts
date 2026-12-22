import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { Benchmark } from "./benchmark.ts";
import type { CallTool } from "./mcp.ts";
import type { Patients } from "./patients.ts";
import { createDemoServer } from "./server.ts";

const callTool = vi.fn<CallTool>();
const patients: Patients = {
  list: async () => [{ id: "a", title: "A", area: "B", events: [] }],
  open: async (id) => (id === "a" ? { id, title: "A" } : undefined),
};
const benchmark = {
  journeys: 1,
  approaches: [{ algorithm: "keyword", quality: 0.4, seconds: 0.1 }],
} as Benchmark;
let server: Server;
let base = "";

beforeAll(async () => {
  server = createDemoServer({
    patients,
    benchmark: async () => benchmark,
    callTool,
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});
beforeEach(() => {
  callTool.mockReset();
});

const post = (path: string, body: string) =>
  fetch(base + path, { method: "POST", body });

/** The status for a request with headers that `fetch` does not let one set. */
const statusFor = (headers: Record<string, string>) =>
  new Promise((done) => {
    request(`${base}/api/patients`, { headers }, (response) => {
      response.resume();
      done(response.statusCode);
    }).end();
  });

test("the page comes with its scripts, which have lost their types", async () => {
  const page = await fetch(base);
  expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(page.headers.get("content-security-policy")).toContain(
    "default-src 'self'",
  );
  const script = await fetch(`${base}/line.ts`);
  expect(script.headers.get("content-type")).toContain("text/javascript");
  const code = await script.text();
  expect(code).toContain("export function rowOf(type");
  expect(code).not.toContain("interface Point");
});

test.each([
  "/line.test.ts",
  "/../server.ts",
  "/%2e%2e/server.ts",
  "/fonts/../../input.ts",
  "/fonts",
  "/nothing.css",
])("%s is not part of the page", async (path) => {
  const status = await new Promise((done) => {
    request(base, { path }, (response) => {
      response.resume();
      done(response.statusCode);
    }).end();
  });
  expect(status).toBe(404);
});

test("patients are listed and opened", async () => {
  const list = await (await fetch(`${base}/api/patients`)).json();
  expect(list).toEqual(await patients.list());
  expect(await (await fetch(`${base}/api/patient?id=a`)).json()).toEqual({
    id: "a",
    title: "A",
  });
  expect((await fetch(`${base}/api/patient?id=b`)).status).toBe(404);
});

test("the comparison of the approaches comes as it was read", async () => {
  expect(await (await fetch(`${base}/api/benchmark`)).json()).toEqual(
    benchmark,
  );
});

test("a match goes to the tool as it is and says how long it took", async () => {
  callTool.mockResolvedValue({ answer: { results: [] } });
  const body = { journey: { patient_id: "a" }, algorithm: "graph" };
  const reply = await post("/api/match", JSON.stringify(body));
  expect(await reply.json()).toEqual({
    answer: { results: [] },
    seconds: expect.any(Number),
  });
  expect(callTool.mock.calls[0].slice(0, 2)).toEqual(["match_journey", body]);
});

test("the files of a source are asked for by its ID", async () => {
  callTool.mockResolvedValue({ answer: {} });
  const id = "podcast:a:https://example.org/?x=1&y=2";
  await fetch(`${base}/api/source?id=${encodeURIComponent(id)}`);
  expect(callTool.mock.calls[0].slice(0, 2)).toEqual([
    "get_source",
    { source_id: id },
  ]);
});

test("a match is stopped when the page no longer waits for it", async () => {
  const stopped = new Promise<void>((done) => {
    callTool.mockImplementation(
      (_name, _input, signal) =>
        new Promise((_, reject) => {
          signal?.addEventListener("abort", () => {
            done();
            reject(signal.reason);
          });
        }),
    );
  });
  const leave = new AbortController();
  const asked = fetch(`${base}/api/match`, {
    method: "POST",
    body: "{}",
    signal: leave.signal,
  });
  await vi.waitFor(() => expect(callTool).toHaveBeenCalled());
  leave.abort();
  await expect(asked).rejects.toThrow();
  await stopped;
});

test("a file that cannot be read is refused with the reason", async () => {
  const noJson = await post("/api/read", "{");
  expect(noJson.status).toBe(400);
  expect(await noJson.json()).toEqual({ message: "It is not valid JSON." });
  const other = await post("/api/read", '{"hello": 1}');
  expect(other.status).toBe(400);
});

test("a file larger than the matcher takes is refused once it has arrived", async () => {
  const answer = await new Promise((done, fail) => {
    const upload = request(`${base}/api/read`, { method: "POST" });
    upload.on("error", fail).on("response", async (response) => {
      // a browser drops an answer that comes while it is still sending
      done({ isSent: upload.writableEnded, body: await json(response) });
    });
    upload.write(Buffer.alloc(4_000_001));
    setTimeout(() => upload.end(), 50);
  });
  expect(answer).toEqual({
    isSent: true,
    body: { message: "It is larger than 4 MB." },
  });
});

test("an unexpected failure is not described to the page", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  callTool.mockRejectedValue(new Error("Patient-1 has cancer"));
  const reply = await post("/api/match", "{}");
  expect(reply.status).toBe(500);
  expect(await reply.text()).not.toContain("Patient-1");
  expect(log.mock.calls.flat().join()).not.toContain("Patient-1");
});

test("other websites get no answer", async () => {
  expect(await statusFor({ host: "evil.example" })).toBe(403);
  expect(await statusFor({ origin: "https://evil.example" })).toBe(403);
  expect(await statusFor({ origin: base })).toBe(200);
});
