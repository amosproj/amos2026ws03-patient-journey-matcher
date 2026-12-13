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
} from "@matcher/models";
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

type PassageChange = {
  kind: "title" | "abstract" | "subjects";
  text: string;
  change: number;
};

export type SemanticProgress = {
  stage: "source" | "sentences" | "events" | "groups" | "wording" | "subsets";
  completed: number;
  total: number;
  passages?: PassageChange[];
  events?: { label: string; date: string; focus: boolean; change: number }[];
};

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
    sentences?: boolean;
    onProgress?: (progress: SemanticProgress) => void;
  }) => {
    const start = performance.now();
    const {
      state,
      documentId,
      searchOptions,
      variant,
      experiment,
      sentences,
      onProgress,
    } = input;
    const includeProjection = !sentences && !variant && !experiment;
    await search.ready();
    const encode = embeddingBatch(encoder, model);
    function measure(
      stage: SemanticProgress["stage"],
      mode: "query" | "document",
      texts: string[],
      details?: (
        vectors: number[][],
        start: number,
      ) => Pick<SemanticProgress, "events" | "passages">,
    ) {
      if (!onProgress || !texts.length) return encode(mode, texts);
      onProgress({ stage, completed: 0, total: texts.length });
      return encode(mode, texts, (vectors, start) =>
        onProgress({
          stage,
          completed: start + vectors.length,
          total: texts.length,
          ...details?.(vectors, start),
        }),
      );
    }
    const original = queryText(state);
    const [vector] = await encode("query", [original]);
    const options = {
      ...searchOptions,
      limit: searchOptions.limit + (includeProjection ? OUTSIDE_TOP_K : 0),
    };
    const ranked = sentences ? [] : await search.rank(vector, options, state);
    const top = ranked.slice(0, searchOptions.limit);
    const pick = ranked.find((hit) => hit.documentId === documentId);

    if (variant) {
      const [modifiedVector] = await encode("query", [queryText(variant)]);
      const modified = await search.rank(
        modifiedVector,
        searchOptions,
        variant,
      );
      const ids = [
        ...new Set([
          documentId,
          ...top.map((hit) => hit.documentId),
          ...modified.map((hit) => hit.documentId),
        ]),
      ];
      const details = await search.resources(vector, ids, searchOptions);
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
    const sample = includeProjection
      ? [...top.slice(0, 10), ...ranked.slice(searchOptions.limit)]
      : [];
    const ids = [
      ...new Set([documentId, ...sample.map(({ documentId }) => documentId)]),
    ];
    const resources = await search.resources(vector, ids, searchOptions);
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
      const values = (await measure("subsets", "query", queries)).map((query) =>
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

    const eventChange = (embedding: number[], index: number) => ({
      label: shown[index].label,
      date: shown[index].date,
      focus: index === 0,
      change: similarity - cosine(embedding, target.embedding),
    });
    const removed = sentences
      ? []
      : await measure(
          "events",
          "query",
          shown.map((event) => queryText(state, (other) => event !== other)),
          (vectors, start) => ({
            events: vectors.map((embedding, index) =>
              eventChange(embedding, start + index),
            ),
          }),
        );
    const { source, passages } = metadataPassages(
      target,
      sentences ? Infinity : 5,
    );
    const [fresh, ...passageVectors] = await measure("source", "document", [
      source,
      ...(sentences ? [] : passages.map(({ text }) => text)),
    ]);
    const visibleEnd = await encoder
      .visibleDocumentEnd?.(model, source)
      .catch(() => undefined);
    const aligned = cosine(fresh, target.embedding) >= 1 - EMBEDDING_TOLERANCE;
    const visiblePassages = passages.filter(
      ({ end }) => aligned && visibleEnd !== undefined && end <= visibleEnd,
    );
    const abstractSentences = visiblePassages.filter(
      ({ kind }) => kind === "abstract",
    );
    const indexedPassages = sentences
      ? abstractSentences.length
        ? abstractSentences
        : visiblePassages.filter(({ kind }) => kind === "title")
      : visiblePassages;
    const alteredDocuments = indexedPassages.map(
      ({ start, end }) => source.slice(0, start) + source.slice(end),
    );
    const sourceSimilarity = cosine(vector, fresh);
    const passageChange = (embedding: number[], index: number) => ({
      kind: indexedPassages[index].kind,
      text: indexedPassages[index].text,
      change: sourceSimilarity - cosine(vector, embedding),
    });
    const alteredEmbeddings = await measure(
      "sentences",
      "document",
      alteredDocuments,
      sentences
        ? (vectors, start) => ({
            passages: vectors.map((embedding, index) =>
              passageChange(embedding, start + index),
            ),
          })
        : undefined,
    );
    const measuredPassages = alteredEmbeddings.map(passageChange);
    if (sentences)
      return {
        kind: "sentences" as const,
        passages: measuredPassages,
      };

    const documentChanges = measuredPassages.map(({ change }) => change);
    const evidence = {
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
          change: eventChange(removed[index], index).change,
        }),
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
      aligned,
    };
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
    const removedGroups = await measure(
      "groups",
      "query",
      groups.map(({ events }) =>
        queryText(state, (event) => !events.includes(event)),
      ),
    );
    const standalone = await measure(
      "wording",
      "query",
      shown.map((event) => queryText(state, (other) => event === other)),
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
      ...evidence,
      groups: groups.map(({ label, events }, index) => ({
        label,
        count: events.length,
        change: similarity - cosine(removedGroups[index], target.embedding),
      })),
      heatmap: standalone.map((event) =>
        passageVectors.map((passage) => cosine(event, passage)),
      ),
      interactions,
      heatmapEvents: shown.map((event) => ({
        label: event.label,
        text: eventText(event),
      })),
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
