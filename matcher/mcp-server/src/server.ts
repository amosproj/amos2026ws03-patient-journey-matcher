import type { MatchOptions } from "@matcher/core";
import { McpServer } from "@modelcontextprotocol/server";
import {
  getSourceInputSchema,
  type MatchJourneyInput,
  type MatchResult,
  matchJourneyInputSchema,
  matchResultSchema,
  type SourceDownloads,
  sourceDownloadsSchema,
} from "./contract.ts";

export type ErrorCode = "NOT_AVAILABLE" | "SOURCE_NOT_FOUND" | "INTERNAL_ERROR";

export class ToolError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** `text` plus the SQLSTATE of a database error, such as 42P01; names and messages can hold journey data. */
export function withSqlState(text: string, error: unknown): string {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)
    ? `${text}: ${code}`
    : text;
}

function toToolError(error: unknown): ToolError {
  if (error instanceof ToolError) return error;
  // The message can hold journey data, so it is neither returned nor logged.
  console.error(withSqlState("Unexpected failure during a tool call", error));
  return new ToolError("INTERNAL_ERROR", "The request failed unexpectedly.");
}

/**
 * A trace and other ranking constants for the matcher, and whether summaries are written for the
 * answer (by default); only `explain` passes them.
 */
type MatchDebug = Pick<MatchOptions, "trace" | "tuning" | "explainDocument"> & {
  summaries?: boolean;
};

export interface MatchService {
  matchJourney(
    request: MatchJourneyInput,
    debug?: MatchDebug,
  ): Promise<MatchResult>;
  getSource(sourceId: string): Promise<SourceDownloads>;
}

async function toToolResult<Output extends Record<string, unknown>>(
  run: () => Promise<Output>,
) {
  try {
    const output = await run();
    return {
      content: [{ type: "text" as const, text: JSON.stringify(output) }],
      structuredContent: output,
    };
  } catch (error) {
    const { code, message } = toToolError(error);
    const text = JSON.stringify({ error_code: code, message });
    return { content: [{ type: "text" as const, text }], isError: true };
  }
}

export function buildServer(service: MatchService): McpServer {
  const server = new McpServer({
    name: "patient-journey-matcher",
    version: "0.1.0",
  });

  server.registerTool(
    "match_journey",
    {
      title: "Match a patient journey",
      description:
        "Returns the sources most relevant to the most recent event of a patient journey. Send either `journey` or `graph`, not both: the journey itself, or the patient graph it is made from.",
      inputSchema: matchJourneyInputSchema,
      outputSchema: matchResultSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (request) => toToolResult(() => service.matchJourney(request)),
  );

  server.registerTool(
    "get_source",
    {
      title: "Get a source",
      description:
        "Returns the links to the files of one matched source at its origin; the client downloads them itself.",
      inputSchema: getSourceInputSchema,
      outputSchema: sourceDownloadsSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ source_id }) => toToolResult(() => service.getSource(source_id)),
  );

  return server;
}
