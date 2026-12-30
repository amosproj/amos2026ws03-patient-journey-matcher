/** What a tool of the MCP server answered, or why there is no answer. */
export type ToolAnswer =
  | { answer: unknown }
  | { error: { code: string; message: string } };

export type CallTool = (
  name: "match_journey" | "get_source",
  input: unknown,
  signal?: AbortSignal,
) => Promise<ToolAnswer>;

// The encoder and the reranker may each take 45 s before the server answers without them.
const TIMEOUT_MS = 120_000;

/** Calls the tools of the MCP server at `url` (`make start`), which keeps no sessions. */
export function createToolCaller(
  url: string,
  timeoutMs = TIMEOUT_MS,
): CallTool {
  return async (name, input, signal) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    let body: string;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: input },
        }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      body = await response.text();
    } catch (error) {
      if (signal?.aborted) throw error;
      return timeout.aborted
        ? failure("TIMEOUT", `No answer within ${timeoutMs / 1000} s.`)
        : failure("UNREACHABLE", `No matcher at ${url}.`);
    }
    return readAnswer(body);
  };
}

function failure(code: string, message: string): ToolAnswer {
  return { error: { code, message } };
}

/** The result of the one JSON-RPC message in `body`, plain or as an event stream. */
function readAnswer(body: string): ToolAnswer {
  const data = body
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length))
    .join("");
  let message: {
    error?: { message?: string };
    result?: {
      isError?: boolean;
      content?: { text?: string }[];
      structuredContent?: unknown;
    };
  };
  try {
    message = JSON.parse(data || body);
  } catch {
    return failure("UNREACHABLE", "The address answers, but not as a matcher.");
  }
  if (message.error) {
    return failure("INVALID_REQUEST", message.error.message ?? "Refused.");
  }
  if (message.result?.structuredContent !== undefined) {
    return { answer: message.result.structuredContent };
  }
  const text = message.result?.content?.map((part) => part.text ?? "").join("");
  if (!message.result?.isError || !text) {
    return failure("UNREACHABLE", "The address answers, but not as a matcher.");
  }
  try {
    // an error of the tool; one of the SDK, such as a failed input check, is plain text
    const { error_code, message } = JSON.parse(text);
    return failure(error_code, message);
  } catch {
    return failure("INVALID_REQUEST", text);
  }
}
