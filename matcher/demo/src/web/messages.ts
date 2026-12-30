import type { MatchResult } from "@matcher/mcp-server/contract";

// What the page says instead of sources, and what helps.

/** Try again, or leave the choice of the approach to the server, or show every kind of source. */
export type Remedy = "again" | "automatic" | "all";

export interface Message {
  title: string;
  text: string;
  remedy?: Remedy;
}

export const LOOKING: Message = {
  title: "Looking for sources",
  text: "An approach with AI models takes a few seconds.",
};

/** For a request that the matcher did not answer. */
export function failureMessage(error: {
  code: string;
  message: string;
}): Message {
  const { code, message: text } = error;
  switch (code) {
    case "UNREACHABLE":
      return {
        title: "The matcher is not running",
        text: `${text} Start it with “make start”.`,
        remedy: "again",
      };
    case "TIMEOUT":
      return { title: "The matcher took too long", text, remedy: "again" };
    case "NOT_AVAILABLE":
      return {
        title: "This approach is not set up here",
        text,
        remedy: "automatic",
      };
    case "INVALID_REQUEST":
      return { title: "The matcher refused this journey", text };
    default:
      return { title: "The matcher failed", text, remedy: "again" };
  }
}

/** For an answer without sources. */
export function emptyMessage(
  { degraded, degraded_reason = "" }: MatchResult,
  chosen: { approach: string; kinds?: string },
): Message {
  if (degraded) {
    return {
      title: "The search did not finish",
      text: `This does not mean that nothing fits. ${degraded_reason}`,
      remedy: chosen.approach ? "automatic" : "again",
    };
  }
  return chosen.kinds
    ? {
        title: `No ${chosen.kinds} for this event`,
        text: "Other kinds of sources may fit.",
        remedy: "all",
      }
    : {
        title: "No source fits this event",
        text: "Move the ring to another event of the journey.",
      };
}
