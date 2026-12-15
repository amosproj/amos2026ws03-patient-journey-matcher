# Multi-condition matching

Patients often have several health problems at once. The keyword approach picks the context terms of older events by how many events name them, so a diagnosis recorded once can lose its place to units and filler words. It therefore also keeps a few older health problems and medicines in the query, by the rule in [keyword matching](keyword-matching.md#how-it-works).

## Example

In [Bench-AFib-Diabetes-Kidney](../../patientdata/Bench-AFib-Diabetes-Kidney/timeline.json) at 2027-05-07, the focus event `e10` lowers the doses of rivaroxaban and metformin after kidney function dropped. Type 2 diabetes and chronic kidney disease appear only as the ICD-10 codes `E11.20` and `N18.3` of the first event.

| Terms | `conditionTerms` 0 | Default |
|---|---|---|
| rivaroxaban, metformin | focus | focus |
| diabetes mellitus type 2 (from `E11.20`), kidney failure chronic (from `N18.3`), bisoprolol | left out | health problem or medicine |
| albuminuria, atrial fibrillation | context | health problem or medicine |
| mmhg, min | context | context |

A focus term counts `focusWeight` times in the query, a health problem or medicine `conditionWeight` times and any other context term once; the defaults are in [`matcher.ts`](../../matcher/algorithms/keyword/src/matcher.ts). The places that albuminuria and atrial fibrillation leave in the context go to the next terms.

Coded diagnoses come first because a code records a diagnosis, while a name may be only a warning: "bei Erbrechen, Durchfall pausieren" names vomiting and diarrhea, which this patient does not have.

## Try it

In the Matcher screen of the [debug UI](../../debug/README.md), choose Keyword and Bench-AFib-Diabetes-Kidney, set As of to 2027-05-07, and compare the Context row under Search terms with `conditionTerms` 0 and with the default under Ranking constants. Which papers rank first depends on the local index.

## Limits

Whether a condition is still active is not checked, and a ruled-out diagnosis or a lab word that is a MeSH name can take a place: see [known limitations](keyword-matching.md#known-limitations). The benchmark comparison is in [research](../../research/approach-comparison.md#older-health-problems-and-medicines-132).
