import { z } from "zod";
import { graphJourney, patientGraphSchema } from "./graph.ts";

// Field names follow the timeline.json of the synthetic journey generator,
// so a generated journey can be sent as it is. Unknown fields are dropped.
const journeyEventSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  label: z.string().min(1),
  date: z.iso.date(),
  specialist: z.string().optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
});

// Without an event on or before as_of there is no most recent event to match.
const patientJourneySchema = z
  .object({
    patient_id: z.string().min(1),
    as_of: z.iso.date().optional(),
    events: z.array(journeyEventSchema).min(1).max(500),
  })
  .refine(
    ({ as_of, events }) =>
      as_of === undefined || events.some(({ date }) => date <= as_of),
    {
      path: ["as_of"],
      message: "as_of must not be earlier than the first event.",
    },
  );

const algorithmSchema = z.enum([
  "keyword",
  "graph",
  "ai_summary",
  "graph_keyword",
  "graph_keyword_rerank",
  "ai_summary_rerank",
]);

const contentTypeSchema = z.enum([
  "journal_article",
  "preprint",
  "conference_paper",
  "poster",
  "presentation",
  "report",
  "book",
  "video",
  "podcast_episode",
]);

// PostgreSQL has no year 0000
const publishedDateSchema = z.iso
  .date()
  .refine((date) => !date.startsWith("0000"), {
    message: "The year must be 0001 or later.",
  });

// Derive the daily events for all approaches and retain the graph for relationship matching.
export const matchJourneyInputSchema = z
  .object({
    journey: patientJourneySchema.optional(),
    graph: patientGraphSchema.optional(),
    algorithm: algorithmSchema.default("keyword"),
    limit: z.number().int().min(1).max(50).default(10),
    content_types: z.array(contentTypeSchema).min(1).optional(),
    published_from: publishedDateSchema.optional(),
    published_to: publishedDateSchema.optional(),
  })
  .refine(
    ({ journey, graph }) => (journey === undefined) !== (graph === undefined),
    { message: "Send either journey or graph, not both and not neither." },
  )
  .refine(
    ({ published_from, published_to }) =>
      !published_from || !published_to || published_from <= published_to,
    {
      path: ["published_to"],
      message: "published_to must not be earlier than published_from.",
    },
  )
  .transform(({ journey, graph, ...request }, context) => {
    if (!journey) {
      if (!graph) return z.NEVER;
      const made = patientJourneySchema.safeParse(graphJourney(graph));
      if (!made.success) {
        for (const { message } of made.error.issues) {
          context.addIssue({
            code: "custom",
            path: ["graph"],
            message: `The journey made from the graph is not valid. ${message}`,
          });
        }
        return z.NEVER;
      }
      journey = made.data;
    }
    return { journey, ...(graph && { graph }), ...request };
  });

export const sourceReferenceSchema = z.object({
  source_id: z.string().min(1),
  title: z.string().min(1),
  source: z.string().min(1),
  content_type: contentTypeSchema,
  url: z.url(),
  summary: z.string().optional(),
  image_url: z.httpUrl().optional(),
  published_date: z.string().optional(),
  authors: z.array(z.string()).optional(),
  licence: z.string().optional(),
});

const matchItemSchema = sourceReferenceSchema.extend({
  rank: z.number().int().min(1),
  score: z.number().min(0).max(1).optional(),
  matched_terms: z.array(z.string()).optional(),
  explanation: z.string().optional(),
});

export const matchResultSchema = z.object({
  algorithm: algorithmSchema,
  focus_event_id: z.string().min(1),
  results: z.array(matchItemSchema),
  degraded: z.boolean(),
  degraded_reason: z.string().optional(),
});

export const getSourceInputSchema = z.object({
  source_id: z.string().min(1),
});

// A file of a source at its origin: an entry of `documents.full_text`. Web links only: a feed
// could name any other, e.g. `javascript:` or `file:`.
export const downloadSchema = z.object({
  url: z.httpUrl(),
  kind: z.string().min(1),
  media_type: z.string().optional(),
  size: z.number().int().min(0).optional(),
});

export const sourceDownloadsSchema = sourceReferenceSchema.extend({
  downloads: z.array(downloadSchema),
});

export type MatchJourneyInput = z.output<typeof matchJourneyInputSchema>;
export type MatchResult = z.output<typeof matchResultSchema>;
export type SourceReference = z.output<typeof sourceReferenceSchema>;
export type SourceDownloads = z.output<typeof sourceDownloadsSchema>;
