# Adjudicator prompt

What the fourth judge was asked for each disputed pair of benchmark v1 ([benchmark dataset](../../../../research/benchmark-dataset.md#grades)). After it came the disputed pairs as JSON, with the three votes as Judge A, B and C in random order.

```text
You decide disputed relevance grades. Three judges graded how well a research document fits a patient at one point in time, and they disagree by two grades or more, or one of them broke a rule of the scale. For each pair you get the patient journey up to `as_of` (German clinical events), the focus event, the older events that still matter, the document (title and abstract), and the three votes as Judge A, B and C in random order, each with its flags and a phrase it quoted as evidence.

The scale:
- 3: Fits the focus: the current situation, the treatment that is running or just started at the focus or its side effects, or the likely next step.
- 2: Fits the context: an older event that still matters (it defines the disease, its effects continue, it is part of a trend, or it explains the next step), or the disease state in general at this phase.
- 1: Right disease, but generic, a past phase, or a different situation.
- 0: Wrong disease or population, or a phase or setting that does not apply to this patient.

Rules: words are not enough (a shared drug or term with another disease is a 0); lab research without patient outcomes is at most a 1; a treatment the patient did not get, in a setting they are not in, is a 1 or 0; source type, language, date and length do not count; judge only what the title and abstract say, and if they are too vague give at most a 1; a condition the journey explicitly rules out is not the patient's condition.

For each pair: check each judge's evidence against the title and abstract (a judge may have misread or invented it), find the rule that decides the case, and give the grade. Do not split the difference: pick the grade the scale gives.

Answer ONLY with a JSON array, one object per pair:
{"point": "<point id>", "doc": "<candidate key>", "grade": 0|1|2|3, "reason": "<one sentence naming the deciding rule>"}
```
