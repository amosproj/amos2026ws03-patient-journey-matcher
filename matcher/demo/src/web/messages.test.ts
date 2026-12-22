import type { MatchResult } from "@matcher/mcp-server/contract";
import { expect, test } from "vitest";
import { emptyMessage, failureMessage } from "./messages.ts";

const answer = (degraded_reason?: string): MatchResult => ({
  algorithm: "graph",
  focus_event_id: "e1",
  results: [],
  degraded: degraded_reason !== undefined,
  ...(degraded_reason !== undefined && { degraded_reason }),
});

test("a matcher that is not running says how to start it", () => {
  const error = { code: "UNREACHABLE", message: "No matcher at x." };
  expect(failureMessage(error)).toMatchObject({
    text: "No matcher at x. Start it with “make start”.",
    remedy: "again",
  });
});

test("an approach that is not set up leaves the choice to the server", () => {
  const error = { code: "NOT_AVAILABLE", message: "Not yet." };
  expect(failureMessage(error).remedy).toBe("automatic");
});

test("a search that failed is not passed off as nothing found", () => {
  const { title, text, remedy } = emptyMessage(answer("No index."), {
    approach: "graph",
  });
  expect(title).toBe("The search did not finish");
  expect(text).toBe("This does not mean that nothing fits. No index.");
  expect(remedy).toBe("automatic");
});

test("without a video the other kinds of sources are offered", () => {
  const chosen = { approach: "", kinds: "videos" };
  expect(emptyMessage(answer(), chosen)).toMatchObject({
    title: "No videos for this event",
    remedy: "all",
  });
});
