import { performance } from "node:perf_hooks";
import type { JourneyEvent, JourneyState } from "@matcher/core";
import type { Queryable } from "@matcher/db";
import { createEncoder, type Model, queryText } from "@matcher/models";
import {
  cosine,
  embeddingBatch,
  exactShapley,
  orderedEvents,
} from "./interpretation.ts";
import { createSemanticSearch, type SearchOptions } from "./search.ts";

export type ExplanationEvaluatorInput = {
  state: JourneyState;
  equivalent: JourneyState;
  target: string;
  evidenceEvents: number[];
  model: Model;
  options: SearchOptions;
};

type Cohort = { name: string; events: JourneyEvent[] };

async function measurePhase<T>(work: () => Promise<T>) {
  const start = performance.now();
  const rss = process.memoryUsage.rss();
  let peak = rss;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage.rss());
  }, 50);
  try {
    const result = await work();
    return {
      result,
      milliseconds: performance.now() - start,
      nodePeakRssIncreaseBytes: Math.max(peak, process.memoryUsage.rss()) - rss,
    };
  } finally {
    clearInterval(timer);
  }
}

export async function evaluateSemanticExplanation(
  db: Queryable,
  input: ExplanationEvaluatorInput,
  encoder = createEncoder(),
) {
  const { state, equivalent, target, evidenceEvents, model, options } = input;
  const start = performance.now();
  const rss = process.memoryUsage().rss;
  const search = createSemanticSearch(db, model);
  await search.ready();
  const encode = embeddingBatch(encoder, model);
  const features = orderedEvents(state).slice(0, 4);
  const [whole] = await encode("query", [queryText(state)]);
  const [resource] = await search.resources(whole, [target], options);
  if (!resource) throw new Error("Target resource is unavailable");
  const baseline = resource.similarity;
  const occlusionPhase = await measurePhase(async () =>
    (
      await encode(
        "query",
        features.map((omitted) =>
          queryText(state, (event) => event !== omitted),
        ),
      )
    ).map((vector) => baseline - cosine(vector, resource.embedding)),
  );
  const shapleyPhase = await measurePhase(async () => {
    const values = (
      await embeddingBatch(encoder, model)(
        "query",
        Array.from({ length: 1 << features.length }, (_, mask) =>
          queryText(state, (event) => {
            const index = features.indexOf(event);
            return index < 0 || Boolean(mask & (1 << index));
          }),
        ),
      )
    ).map((vector) => cosine(vector, resource.embedding));
    return exactShapley(values);
  });
  const { result: occlusion, ...occlusionCost } = occlusionPhase;
  const { result: shapley, ...shapleyCost } = shapleyPhase;
  const equivalentFeatures = features.map(({ id }) =>
    orderedEvents(equivalent).find((event) => event.id === id),
  );
  const [alternative, ...withoutEquivalent] = await encode("query", [
    queryText(equivalent),
    ...equivalentFeatures.map((event) =>
      queryText(equivalent, (entry) => entry !== event),
    ),
  ]);
  const alternativeValues = (
    await encode(
      "query",
      Array.from({ length: 1 << features.length }, (_, mask) =>
        queryText(equivalent, (event) => {
          const index = equivalentFeatures.indexOf(event);
          return index < 0 || Boolean(mask & (1 << index));
        }),
      ),
    )
  ).map((vector) => cosine(vector, resource.embedding));
  const agreement = (attribution: number[]) =>
    attribution
      .map((_, index) => index)
      .sort((a, b) => attribution[b] - attribution[a])
      .slice(0, evidenceEvents.length)
      .filter((index) => evidenceEvents.includes(index)).length /
    evidenceEvents.length;
  const evidence = new Set(evidenceEvents);
  const [retained, removed] = await encode("query", [
    queryText(state, (event) => evidence.has(features.indexOf(event))),
    queryText(state, (event) => !evidence.has(features.indexOf(event))),
  ]);
  const heldOut = {
    comprehensiveness: baseline - cosine(removed, resource.embedding),
    sufficiencyGap: baseline - cosine(retained, resource.embedding),
    paraphraseSimilarityChange:
      cosine(alternative, resource.embedding) - baseline,
    paraphraseOcclusionMeanAbsoluteChange:
      withoutEquivalent.reduce(
        (sum, vector, index) =>
          sum +
          Math.abs(
            cosine(alternative, resource.embedding) -
              cosine(vector, resource.embedding) -
              occlusion[index],
          ),
        0,
      ) / equivalentFeatures.length,
    paraphraseShapleyMeanAbsoluteChange:
      exactShapley(alternativeValues).reduce(
        (sum, value, index) => sum + Math.abs(value - shapley[index]),
        0,
      ) / shapley.length,
    referenceAgreement: {
      occlusion: agreement(occlusion),
      shapley: agreement(shapley),
    },
  };
  const top = await search.rank(whole, options, state);
  const rank = (rows: typeof top) =>
    rows.find((hit) => hit.documentId === target)?.rank ?? null;
  const cohorts: Cohort[] = [
    {
      name: "occlusion most first",
      events: features.toSorted(
        (a, b) =>
          occlusion[features.indexOf(b)] - occlusion[features.indexOf(a)],
      ),
    },
    {
      name: "occlusion least first",
      events: features.toSorted(
        (a, b) =>
          occlusion[features.indexOf(a)] - occlusion[features.indexOf(b)],
      ),
    },
    {
      name: "Shapley most first",
      events: features.toSorted(
        (a, b) => shapley[features.indexOf(b)] - shapley[features.indexOf(a)],
      ),
    },
    {
      name: "Shapley least first",
      events: features.toSorted(
        (a, b) => shapley[features.indexOf(a)] - shapley[features.indexOf(b)],
      ),
    },
    ...Array.from({ length: 4 }, (_, seed) => {
      let random = 3723897 + seed;
      const events = [...features];
      for (let index = events.length - 1; index > 0; index--) {
        random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
        const swap = Math.floor((random / 2 ** 32) * (index + 1));
        [events[index], events[swap]] = [events[swap], events[index]];
      }
      return { name: `random baseline ${seed + 1}`, events };
    }),
  ];
  const curves = [];
  for (const { name, events } of cohorts) {
    // Deletion uses standard focus selection on the remaining journey, unlike the attribution masks.
    const probes = events.map((_, index) => {
      const remaining = [...state.context, state.focus].filter(
        (event) => !events.slice(0, index + 1).includes(event),
      );
      if (!remaining.length) return undefined;
      const focus = remaining.reduce((latest, event) =>
        event.date >= latest.date ? event : latest,
      );
      return {
        focus,
        context: remaining.filter((event) => event !== focus),
      };
    });
    const vectors = await encode(
      "query",
      probes.map((probe) =>
        probe ? queryText(probe) : queryText(state, () => false),
      ),
    );
    const scores = [
      baseline,
      ...vectors.map((vector) => cosine(vector, resource.embedding)),
    ];
    const modified = probes[0]
      ? await search.rank(vectors[0], options, probes[0])
      : [];
    curves.push({
      name,
      scores,
      auc:
        (scores[0] / 2 +
          scores[scores.length - 1] / 2 +
          scores.slice(1, -1).reduce((sum, score) => sum + score, 0)) /
        (scores.length - 1),
      firstDeletionRank: rank(modified),
      firstDeletionTopKOverlap: modified.filter((hit) =>
        top.some((original) => original.documentId === hit.documentId),
      ).length,
    });
  }
  return {
    baseline,
    baselineRank: rank(top),
    heldOut,
    occlusion,
    shapley,
    cost: { occlusion: occlusionCost, shapley: shapleyCost },
    curves,
    milliseconds: performance.now() - start,
    nodeRssDeltaBytes: process.memoryUsage().rss - rss,
  };
}
