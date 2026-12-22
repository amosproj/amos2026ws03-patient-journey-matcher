import { readFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { stripTypeScriptTypes } from "node:module";
import {
  localhostHostValidation,
  localhostOriginValidation,
} from "@modelcontextprotocol/node";
import type { Benchmark } from "./benchmark.ts";
import { InputError, readInput } from "./input.ts";
import type { CallTool } from "./mcp.ts";
import type { Patients } from "./patients.ts";

const WEB = new URL("./web/", import.meta.url);
/** The files of the page; no name with a second dot, such as a test. */
const WEB_FILE = /^\/((?:fonts\/)?[a-z0-9-]+\.(?:html|css|ts|svg|woff2))$/;
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  ts: "text/javascript; charset=utf-8",
  svg: "image/svg+xml",
  woff2: "font/woff2",
};
// Pictures and episodes come from their origin, nothing else from outside.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "img-src 'self' https:",
  "media-src https: http:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");
// The MCP server takes 4 MiB: a larger file could be opened, but not matched.
const MAX_BODY_BYTES = 4_000_000;

/**
 * The demo UI: the page, the synthetic patients, the comparison of the approaches and the two
 * tools of the MCP server. It keeps and logs nothing of a journey, and like the MCP server it
 * only accepts calls of this computer.
 */
export function createDemoServer({
  patients,
  benchmark,
  callTool,
}: {
  patients: Patients;
  benchmark: () => Promise<Benchmark>;
  callTool: CallTool;
}): Server {
  const validateHost = localhostHostValidation();
  const validateOrigin = localhostOriginValidation();

  async function route(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const url = new URL(request.url ?? "/", "http://localhost");
    const called = `${request.method} ${url.pathname}`;
    // a page that asks for another event no longer waits for this one
    const left = new AbortController();
    response.on("close", () => left.abort());
    const tool = async (...call: Parameters<CallTool>) => {
      const started = performance.now();
      const answer = await callTool(call[0], call[1], left.signal);
      const seconds = (performance.now() - started) / 1000;
      sendJson(response, 200, { ...answer, seconds });
    };

    if (called === "GET /api/patients") {
      sendJson(response, 200, await patients.list());
    } else if (called === "GET /api/patient") {
      const patient = await patients.open(url.searchParams.get("id") ?? "");
      if (patient) sendJson(response, 200, patient);
      else sendJson(response, 404, { message: "There is no such patient." });
    } else if (called === "GET /api/benchmark") {
      sendJson(response, 200, await benchmark());
    } else if (called === "POST /api/read") {
      sendJson(response, 200, readInput(await readBody(request)));
    } else if (called === "POST /api/match") {
      await tool("match_journey", await readBody(request));
    } else if (called === "GET /api/source") {
      await tool("get_source", { source_id: url.searchParams.get("id") });
    } else if (request.method === "GET") {
      await sendFile(
        response,
        url.pathname === "/" ? "/index.html" : url.pathname,
      );
    } else {
      sendJson(response, 404, { message: "Not found." });
    }
  }

  return createServer((request, response) => {
    if (!validateHost(request, response) || !validateOrigin(request, response))
      return;
    route(request, response).catch((error) => {
      if (response.destroyed || response.headersSent) return;
      if (error instanceof InputError) {
        sendJson(response, 400, { message: error.message });
        return;
      }
      // the message could hold parts of a journey
      console.error(`${request.method} request failed: ${error?.name}`);
      sendJson(response, 500, { message: "The demo server failed." });
    });
  });
}

function sendJson(response: ServerResponse, status: number, data: unknown) {
  response
    .writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    })
    .end(JSON.stringify(data));
}

/** A file of the page, read again on every request; TypeScript goes out without its types. */
async function sendFile(response: ServerResponse, path: string) {
  const name = WEB_FILE.exec(path)?.[1];
  const content = name
    ? await readFile(new URL(name, WEB)).catch(() => undefined)
    : undefined;
  if (!name || !content) {
    sendJson(response, 404, { message: "Not found." });
    return;
  }
  const type = name.slice(name.lastIndexOf(".") + 1);
  response
    .writeHead(200, {
      "content-type": TYPES[type],
      "cache-control": "no-cache",
      "content-security-policy": CONTENT_SECURITY_POLICY,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    })
    .end(type === "ts" ? stripTypeScriptTypes(content.toString()) : content);
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    // read on to the end: a browser takes no answer while it is still sending
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new InputError("It is larger than 4 MB.");
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new InputError("It is not valid JSON.");
  }
}
