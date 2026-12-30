import type { Hit, Matcher } from "@matcher/core";
import type { Queryable } from "@matcher/db";
import { patientQuery } from "./query.ts";
import { rerank } from "./rerank.ts";
import { defaultTerminology, type Terminology } from "./resolve.ts";
import { shortlist } from "./retrieval.ts";
import { MESH_MAJOR, MESH_MINOR, MESH_SUBSTANCE } from "./schema.ts";
import { queryWeights, settings } from "./settings.ts";

export function createGraphMatcher(
  db: Queryable,
  terminology: () => Promise<Terminology> = async () => defaultTerminology,
): Matcher {
  return {
    async match(
      state,
      {
        contentTypes,
        classes,
        publishedFrom,
        publishedTo,
        limit,
        tuning,
        trace,
      },
    ) {
      const values = settings(tuning);
      const terms = await terminology();
      const query = patientQuery(state, queryWeights(values), terms);
      // At confirmation a paper studying a treatment for the disease is relevant even
      // when the patient has never received that drug.
      const diagnosisOnly =
        query.stage.diagnosed &&
        !query.concepts.some(
          (c) => c.role !== "diagnosis" && c.role !== "aspect" && c.focus,
        ) &&
        !query.treatments.size;
      const { states, flags, ...course } = query.stage;
      trace?.("query", {
        cutoff: query.cutoff,
        focusDate: state.focus.date,
        conceptOnly: query.conceptOnly,
        diagnoses: Object.fromEntries(query.diagnoses),
        profiles: query.profiles.map(
          ({ diagnosis }) => terms.conceptOf(diagnosis)?.name ?? diagnosis,
        ),
        // with names, as a ruled-out kind is no patient concept
        histologies: query.histologies.map((histology) => ({
          ...histology,
          names: Object.fromEntries(
            [histology.observed, histology.conflicting].map((id) => [
              id,
              terms.conceptOf(id)?.name ?? id,
            ]),
          ),
        })),
        concepts: query.concepts,
        stage: { ...course, ...flags, states: [...states] },
        treatments: Object.fromEntries(query.treatments),
        relations: Object.fromEntries(query.relations),
        evidence: query.evidence,
      });
      if (!query.diagnoses.size) return [];
      const rows = await shortlist(db, query, values, diagnosisOnly, {
        contentTypes,
        classes,
        publishedFrom,
        publishedTo,
      });
      // Not "candidates": the debug UI reads that step as keyword's list.
      trace?.("pool", {
        reranked: rows.length,
        named: rows[0]?.named ?? 0,
        idf: Object.fromEntries(
          query.concepts.map((concept, index) => [
            concept.ids[0],
            rows[0]?.idf[index] ?? 0,
          ]),
        ),
      });
      const hits = rerank(query, rows, values, terms, diagnosisOnly)
        .slice(0, limit)
        .filter(({ score }) => score > 0);
      const best = hits[0]?.score ?? 0;
      trace?.(
        "graph_hits",
        hits.map(
          ({
            row,
            score,
            contributions,
            relation,
            links,
            factors,
            explanation,
          }) => ({
            documentId: row.document_id,
            score,
            explanation,
            concepts: contributions
              .filter(({ part }) => part > 0)
              .map(({ concept, part, inTitle }) => {
                const flags = concept.ids.reduce(
                  (flags, id) => flags | (row.mesh[id] ?? 0),
                  0,
                );
                const evidence = [
                  ...(inTitle ? ["title"] : []),
                  ...(flags & MESH_MAJOR
                    ? ["main_topic"]
                    : flags & MESH_MINOR
                      ? ["topic"]
                      : []),
                  ...(flags & MESH_SUBSTANCE ? ["substance"] : []),
                ];
                return {
                  label: concept.name,
                  role: concept.role,
                  focus: concept.focus,
                  value: part,
                  evidence: evidence.length ? evidence : ["annotation"],
                };
              })
              .sort((a, b) => b.value - a.value),
            relation,
            links,
            factors: factors.filter(({ value }) => value !== 1),
          }),
        ),
      );
      return hits.map(({ row, score, matchedTerms, explanation }) => ({
        documentId: row.document_id,
        score: score / best,
        matchedTerms,
        explanation,
      })) satisfies Hit[];
    },
  };
}
