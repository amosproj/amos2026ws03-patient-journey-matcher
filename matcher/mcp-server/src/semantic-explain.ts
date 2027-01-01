import {
  createSemanticExplanation,
  readClassFilter,
  type SemanticProgress,
  searchedClasses,
} from "@matcher/approaches";
import type { JourneyEvent } from "@matcher/core";
import type { Queryable } from "@matcher/db";
import { parseModel } from "@matcher/models";
import { z } from "zod";
import { matchJourneyInputSchema } from "./contract.ts";
import { journeyState } from "./journey.ts";

const requestSchema = z.object({
  request: matchJourneyInputSchema,
  source_id: z.string().min(1).max(500),
  edits: z
    .array(
      z.object({
        index: z.number().int().min(0).max(499),
        remove: z.boolean().optional(),
        label: z.string().trim().min(1).max(20_000).optional(),
        parameters: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .max(500)
    .optional(),
  experiment: z.boolean().optional(),
  sentences: z.boolean().optional(),
});

export async function explainSemantic(
  db: Queryable,
  model: string,
  input: unknown,
  onProgress?: (progress: SemanticProgress) => void,
) {
  const validated = requestSchema.safeParse(input);
  if (!validated.success)
    return { error: "Invalid semantic explanation request." };
  const { request, source_id, edits, experiment, sentences } = validated.data;
  if (
    request.algorithm !== "ai_summary" ||
    (edits?.length && (experiment || sentences)) ||
    (experiment && sentences)
  )
    return { error: "Select a semantic match before running an explanation." };

  const state = journeyState(request.journey);
  let variant: ReturnType<typeof journeyState> | undefined;
  if (edits?.length) {
    const ordered = [
      state.focus,
      ...state.context.toSorted((a, b) => b.date.localeCompare(a.date)),
    ];
    const byEvent = new Map<JourneyEvent, (typeof edits)[number]>();
    for (const edit of edits) {
      const event = ordered[edit.index];
      if (!event || byEvent.has(event))
        return { error: "The edited event is no longer available." };
      byEvent.set(event, edit);
    }
    const events = request.journey.events.flatMap((event) => {
      const edit = byEvent.get(event);
      if (edit?.remove) return [];
      return [
        {
          ...event,
          label: edit?.label ?? event.label,
          parameters: edit?.parameters ?? event.parameters,
        },
      ];
    });
    if (
      !events.some(
        ({ date }) => !request.journey.as_of || date <= request.journey.as_of,
      )
    )
      return {
        error: "Keep at least one event at or before the journey date.",
      };
    variant = journeyState({ ...request.journey, events });
  }
  try {
    // the documents the match searched, also for an edited journey
    const classes = readClassFilter()
      ? await searchedClasses(db, { ...state, graph: request.graph })
      : {};
    return await createSemanticExplanation(
      db,
      parseModel(model),
    )({
      state,
      documentId: source_id,
      searchOptions: {
        limit: request.limit,
        contentTypes: request.content_types,
        publishedFrom: request.published_from,
        publishedTo: request.published_to,
        ...classes,
      },
      variant,
      experiment,
      sentences,
      onProgress,
    });
  } catch {
    return {
      error:
        "Semantic evidence is unavailable. Check the encoder, model index, and selected resource, then retry.",
    };
  }
}
