import { performance } from "node:perf_hooks";
import type { JourneyState } from "@matcher/core";
import type { Queryable } from "@matcher/db";
import {
  configuration,
  createEncoder,
  type Encoder,
  eventText,
  type Model,
  queryText,
} from "./encoder.ts";
import {
  cosine,
  embeddingBatch,
  exactShapley,
  metadataPassages,
  orderedEvents,
  project,
} from "./interpretation.ts";
import { createSemanticSearch, type SearchOptions } from "./search.ts";

const EVENT_LIMIT = 8;
const OUTSIDE_TOP_K = 6;
const EMBEDDING_TOLERANCE = 0.00001;

export function createSemanticExplanation(
  db: Queryable,
  model: Model,
  encoder: Encoder = createEncoder(),
) {
  const search = createSemanticSearch(db, model);

  return async (input: {
    state: JourneyState;
    documentId: string;
    searchOptions: SearchOptions;
    variant?: JourneyState;
    experiment?: boolean;
  }) => {
    const start = performance.now();
    const { state, documentId, searchOptions, variant, experiment } = input;
    await search.ready();
    const encode = embeddingBatch(encoder, model);
    const original = queryText(state);
    const [vector] = await encode("query", [original]);
    const options = {
      ...searchOptions,
      limit: searchOptions.limit + (variant || experiment ? 0 : OUTSIDE_TOP_K),
    };
    const ranked = await search.rank(vector, options);
    const top = ranked.slice(0, searchOptions.limit);
    const pick = ranked.find((hit) => hit.documentId === documentId);

    if (variant) {
      const [modifiedVector] = await encode("query", [queryText(variant)]);
      const modified = await search.rank(modifiedVector, searchOptions);
      const ids = [
        ...new Set([
          documentId,
          ...top.map((hit) => hit.documentId),
          ...modified.map((hit) => hit.documentId),
        ]),
      ];
      const details = await search.resources(vector, ids, options.contentTypes);
      const byId = new Map(details.map((resource) => [resource.id, resource]));
      const selected = byId.get(documentId);
      return {
        kind: "comparison" as const,
        focus: variant.focus.label,
        limit: searchOptions.limit,
        rows: ids.map((id) => {
          const resource = byId.get(id);
          return {
            id,
            title: resource?.title ?? id,
            original: top.find(({ documentId }) => documentId === id),
            modified: modified.find(({ documentId }) => documentId === id),
            originalSimilarity: resource?.similarity,
            modifiedSimilarity:
              resource && cosine(modifiedVector, resource.embedding),
          };
        }),
        selected: selected ? documentId : undefined,
        milliseconds: performance.now() - start,
      };
    }

    const events = orderedEvents(state);
    const shown = events.slice(0, EVENT_LIMIT);
    const sample = [...top.slice(0, 10), ...ranked.slice(searchOptions.limit)];
    const ids = [
      ...new Set([documentId, ...sample.map(({ documentId }) => documentId)]),
    ];
    const resources = await search.resources(
      vector,
      experiment ? [documentId] : ids,
      options.contentTypes,
    );
    const target = resources.find(({ id }) => id === documentId);
    if (!target)
      throw new Error(
        "The resource no longer has a current embedding for this search.",
      );
    const similarity = pick?.similarity ?? target.similarity;
    const metadata = {
      ...configuration(model),
      limit: searchOptions.limit,
      result: {
        rank: pick && pick.rank <= searchOptions.limit ? pick.rank : null,
        score: pick && pick.rank <= searchOptions.limit ? pick.score : null,
        similarity,
      },
    };

    if (experiment) {
      const features = shown.slice(0, 4);
      const queries = Array.from({ length: 1 << features.length }, (_, mask) =>
        queryText(state, (event) => {
          const index = features.indexOf(event);
          return index < 0 || Boolean(mask & (1 << index));
        }),
      );
      const values = (await encode("query", queries)).map((query) =>
        cosine(query, target.embedding),
      );
      return {
        kind: "shapley" as const,
        model: metadata,
        baseline: values[0],
        full: values.at(-1),
        events: exactShapley(values).map((value, index) => ({
          label: features[index].label,
          value,
        })),
        fixedEvents: events.length - features.length,
        milliseconds: performance.now() - start,
      };
    }

    const { source, passages } = metadataPassages(target);
    const masks = shown.map((event) =>
      queryText(state, (other) => event !== other),
    );
    const groups = [
      { label: "Focus", events: [state.focus] },
      { label: "History", events: state.context },
      ...[...new Set(shown.map(({ type }) => type))]
        .slice(0, 4)
        .map((type) => ({
          label: type.replaceAll("_", " "),
          events: events.filter((event) => event.type === type),
        })),
    ].filter(({ events }) => events.length);
    const groupMasks = groups.map(({ events }) =>
      queryText(state, (event) => !events.includes(event)),
    );
    const [
      removed,
      removedGroups,
      standalone,
      [fresh, ...passageVectors],
      visibleEnd,
    ] = await sequentialEvidence(
      encode,
      encoder,
      model,
      source,
      passages.map(({ text }) => text),
      masks,
      groupMasks,
      shown.map((event) => queryText(state, (other) => event === other)),
    );
    const aligned = cosine(fresh, target.embedding) >= 1 - EMBEDDING_TOLERANCE;
    const indexedPassages = passages.filter(
      ({ end }) => aligned && visibleEnd !== undefined && end <= visibleEnd,
    );
    const alteredDocuments = indexedPassages.map(
      ({ start, end }) => source.slice(0, start) + source.slice(end),
    );
    const alteredEmbeddings = await encode("document", alteredDocuments);
    const documentChanges = alteredEmbeddings.map(
      (embedding) => cosine(vector, fresh) - cosine(vector, embedding),
    );
    const interactions = removed
      .flatMap((maskedQuery, eventIndex) =>
        alteredEmbeddings.map((maskedDocument, index) => ({
          event: eventIndex,
          passage: passages.indexOf(indexedPassages[index]),
          change:
            documentChanges[index] -
            cosine(maskedQuery, fresh) +
            cosine(maskedQuery, maskedDocument),
        })),
      )
      .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
      .slice(0, 12);
    const points = [
      { label: "Journey query", kind: "query", vector, similarity: 1 },
      ...shown.map(({ label }, index) => ({
        label,
        kind: "event",
        vector: standalone[index],
        similarity: cosine(vector, standalone[index]),
      })),
      ...resources.map(({ id, title, embedding, similarity }) => {
        const rank = ranked.find((hit) => hit.documentId === id)?.rank;
        return {
          id,
          label: title,
          kind:
            id === documentId
              ? "selected"
              : rank && rank <= searchOptions.limit
                ? "top"
                : "outside",
          vector: embedding,
          similarity,
          rank,
        };
      }),
    ];
    const projection = project(points.map(({ vector }) => vector));

    return {
      kind: "inspection" as const,
      model: metadata,
      events: events.map(({ id, label, date, type, parameters }, index) => ({
        index,
        id,
        label,
        date,
        type,
        parameters,
        focus: index === 0,
        ...(index < shown.length && {
          change: similarity - cosine(removed[index], target.embedding),
        }),
      })),
      groups: groups.map(({ label, events }, index) => ({
        label,
        count: events.length,
        change: similarity - cosine(removedGroups[index], target.embedding),
      })),
      passages: passages.map((passage) => {
        const index = indexedPassages.indexOf(passage);
        return {
          label: passage.label,
          text: passage.text,
          inWindow:
            visibleEnd === undefined
              ? null
              : passage.start < visibleEnd
                ? passage.end <= visibleEnd
                  ? "full"
                  : "partial"
                : "outside",
          change: index < 0 ? null : documentChanges[index],
        };
      }),
      heatmap: standalone.map((event) =>
        passageVectors.map((passage) => cosine(event, passage)),
      ),
      interactions,
      heatmapEvents: shown.map((event) => ({
        label: event.label,
        text: eventText(event),
      })),
      aligned,
      projection: {
        points: points.map(({ vector: _vector, ...point }, index) => ({
          ...point,
          ...projection.points[index],
        })),
        variance: projection.variance,
      },
      milliseconds: performance.now() - start,
    };
  };
}

async function sequentialEvidence(
  encode: ReturnType<typeof embeddingBatch>,
  encoder: Encoder,
  model: Model,
  source: string,
  passages: string[],
  masks: string[],
  groups: string[],
  standalone: string[],
) {
  // The worker serializes inference. Batches share the same request-local input cache.
  return [
    await encode("query", masks),
    await encode("query", groups),
    await encode("query", standalone),
    await encode("document", [source, ...passages]),
    await encoder.visibleDocumentEnd?.(model, source).catch(() => undefined),
  ] as const;
}
