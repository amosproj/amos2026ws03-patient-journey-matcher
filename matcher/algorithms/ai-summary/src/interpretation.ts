import type { JourneyEvent, JourneyState } from "@matcher/core";
import { metadataText } from "@matcher/db";
import type { EncodedBatch, Encoder, Model } from "@matcher/models";

export function dot(a: number[], b: number[]): number {
  return a.reduce((sum, value, index) => sum + value * b[index], 0);
}

export function cosine(a: number[], b: number[]): number {
  return Math.max(
    -1,
    Math.min(1, dot(a, b) / (Math.hypot(...a) * Math.hypot(...b))),
  );
}

export function embeddingBatch(encoder: Encoder, model: Model) {
  const cache = {
    query: new Map<string, number[]>(),
    document: new Map<string, number[]>(),
  };
  return async (
    mode: "query" | "document",
    texts: string[],
    onBatch?: EncodedBatch,
  ) => {
    const known = cache[mode];
    const pending = [...new Set(texts.filter((text) => !known.has(text)))];
    let completed = 0;
    function report() {
      if (!onBatch) return;
      const start = completed;
      const ready: number[][] = [];
      while (completed < texts.length) {
        const vector = known.get(texts[completed]);
        if (!vector) break;
        ready.push(vector);
        completed++;
      }
      if (ready.length) onBatch(ready, start);
    }

    report();
    for (let start = 0; start < pending.length; start += 16) {
      const batch = pending.slice(start, start + 16);
      const remember: EncodedBatch = (vectors, offset) => {
        vectors.forEach((vector, index) => {
          known.set(batch[offset + index], vector);
        });
        report();
      };
      const vectors = onBatch
        ? await encoder.encode(model, mode, batch, remember)
        : await encoder.encode(model, mode, batch);
      remember(vectors, 0);
    }
    return texts.map((text) => known.get(text) as number[]);
  };
}

export function orderedEvents(state: JourneyState): JourneyEvent[] {
  return [
    state.focus,
    ...state.context.toSorted((a, b) => b.date.localeCompare(a.date)),
  ];
}

export function metadataPassages(
  resource: Parameters<typeof metadataText>[0],
  abstractLimit = 5,
) {
  const source = metadataText(resource);
  const titleEnd = resource.title.length;
  const abstractStart = titleEnd + 1;
  const abstract = resource.summary ?? "";
  const parts: {
    kind: "title" | "abstract" | "subjects";
    label: string;
    start: number;
    end: number;
  }[] = [{ kind: "title", label: "Title", start: 0, end: titleEnd }];
  for (const { index, segment } of new Intl.Segmenter(undefined, {
    granularity: "sentence",
  }).segment(abstract)) {
    if (parts.length > abstractLimit || index + abstractStart >= 20_000) break;
    parts.push({
      kind: "abstract",
      label: `Abstract ${parts.length}`,
      start: abstractStart + index,
      end: abstractStart + index + segment.length,
    });
  }
  parts.push({
    kind: "subjects",
    label: "Subjects",
    start: abstractStart + abstract.length + 1,
    end: source.length,
  });
  return {
    source,
    passages: parts.flatMap(({ kind, label, start, end }) => {
      const raw = source.slice(start, end);
      const text = raw.trim();
      return text
        ? [
            {
              kind,
              label,
              start: start + raw.length - raw.trimStart().length,
              end: start + raw.trimEnd().length,
              text: text.slice(0, 4_000),
            },
          ]
        : [];
    }),
  };
}

/** PCA in sample space, so the matrix has one row per displayed point. */
export function project(vectors: number[][]) {
  const count = vectors.length;
  const mean = vectors[0].map(
    (_, index) =>
      vectors.reduce((sum, vector) => sum + vector[index], 0) / count,
  );
  const centered = vectors.map((vector) =>
    vector.map((value, index) => value - mean[index]),
  );
  const gram = centered.map((left) =>
    centered.map((right) => dot(left, right)),
  );
  const total = gram.reduce((sum, row, index) => sum + row[index], 0);
  const axes: number[][] = [];
  const variance: number[] = [];
  for (let axis = 0; axis < 2; axis++) {
    // Try several fixed starts so that a start orthogonal to the leading axis cannot erase it.
    let best = Array<number>(count).fill(0);
    let largest = 0;
    for (let seed = 0; seed < count; seed++) {
      let direction = gram[seed];
      for (let step = 0; step < 48; step++) {
        const previous = axes[0] ?? best.map(() => 0);
        const parallel = dot(direction, previous);
        const residual = direction.map(
          (value, index) => value - parallel * previous[index],
        );
        const norm = Math.hypot(...residual);
        if (norm < 1e-10) {
          direction = best.map(() => 0);
          break;
        }
        direction = residual.map((value) => value / norm);
        if (step < 47) direction = gram.map((row) => dot(row, direction));
      }
      const eigenvalue = dot(
        direction,
        gram.map((row) => dot(row, direction)),
      );
      if (eigenvalue > largest) {
        largest = eigenvalue;
        best = direction;
      }
    }
    axes.push(best);
    variance.push(largest);
  }
  return {
    variance: variance.map((value) => (total ? value / total : 0)),
    points: vectors.map((_, index) => ({
      x: axes[0][index] * Math.sqrt(variance[0]),
      y: axes[1][index] * Math.sqrt(variance[1]),
    })),
  };
}

export function exactShapley(values: number[]) {
  const count = Math.log2(values.length);
  const factorial = [1];
  for (let n = 1; n <= count; n++) factorial.push(n * factorial[n - 1]);
  return Array.from({ length: count }, (_, feature) => {
    let value = 0;
    const bit = 1 << feature;
    for (let mask = 0; mask < values.length; mask++) {
      if (mask & bit) continue;
      const size = mask.toString(2).replaceAll("0", "").length;
      value +=
        ((factorial[size] * factorial[count - size - 1]) / factorial[count]) *
        (values[mask | bit] - values[mask]);
    }
    return value;
  });
}
