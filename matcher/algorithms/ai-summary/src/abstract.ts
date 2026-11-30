import {
  createEncoder,
  type Encoder,
  parseModel,
  REQUEST_SIZE,
} from "./encoder.ts";

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });
const MAX_CANDIDATES = 20;
const sectionHeading =
  /^(?:objectives?|aims?|methods?|(?:main )?results?|(?:authors?['’]? )?conclusions?)\s*:/iu;

export function createAbstractSelector(
  model = parseModel(process.env.SEMANTIC_MODEL || "qwen"),
  encoder: Encoder = createEncoder(),
) {
  return async (abstract: string, signal: AbortSignal) => {
    const distinct = new Set<string>();
    for (const { segment } of sentences.segment(abstract)) {
      const text = segment.trim();
      if (text && text.split(/\s+/u).length <= 250 && text.length <= 2500)
        distinct.add(text);
    }
    const all = [...distinct];
    // Sample across the entire source so the ending of a long description is represented.
    const sample = new Set(
      all.length <= MAX_CANDIDATES
        ? all
        : Array.from(
            { length: MAX_CANDIDATES },
            (_, i) =>
              all[Math.round((i * (all.length - 1)) / (MAX_CANDIDATES - 1))],
          ),
    );
    const candidates = all.filter(
      (text) => sample.has(text) || sectionHeading.test(text),
    );
    if (!candidates.length) return undefined;

    const vectors: number[][] = [];
    for (let i = 0; i < candidates.length; i += REQUEST_SIZE) {
      signal.throwIfAborted();
      vectors.push(
        ...(await encoder.encode(
          model,
          "document",
          candidates.slice(i, i + REQUEST_SIZE),
          signal,
        )),
      );
    }
    // A sentence close to the average embedding is representative of the abstract.
    const center = vectors[0].map(
      (_, i) =>
        vectors.reduce((sum, vector) => sum + vector[i], 0) / vectors.length,
    );
    const ranked = vectors
      .map((v, index) => ({
        index,
        score: v.reduce((sum, value, i) => sum + value * center[i], 0),
        words: candidates[index].split(/\s+/u).length,
      }))
      .sort((a, b) => b.score - a.score);
    // Include material from the beginning, middle and end, then fill to abstract length.
    const sections = ranked
      .filter(({ index }) => sectionHeading.test(candidates[index]))
      .sort((a, b) => a.index - b.index);
    const thirds = [0, 1, 2].map((part) =>
      ranked.find(
        ({ index }) => Math.floor((3 * index) / candidates.length) === part,
      ),
    );
    const selected = new Set<number>();
    let words = 0;
    for (const sentence of [...sections, ...thirds, ...ranked]) {
      if (
        !sentence ||
        selected.has(sentence.index) ||
        words + sentence.words > 250
      )
        continue;
      selected.add(sentence.index);
      words += sentence.words;
      if (words >= 200) break;
    }
    return [...selected]
      .sort((a, b) => a - b)
      .map((i) => candidates[i])
      .join(" ");
  };
}
