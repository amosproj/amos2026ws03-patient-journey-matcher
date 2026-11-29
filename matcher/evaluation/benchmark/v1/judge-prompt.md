# Judge prompt

What each of the three judges of benchmark v1 was asked ([benchmark dataset](../../../../research/benchmark-dataset.md#grades)). After it came the points of one batch as JSON: per point the journey up to `as_of`, the focus event, the context and the candidates, each with a key, its title and its abstract, in an order of its own for each judge. Disputed pairs went to a fourth judge with [`adjudicator-prompt.md`](adjudicator-prompt.md).

```text
You grade how relevant research documents are for a patient at one point in time. The results go to the "For you" section of a patient app: they should help the patient understand where they are now, not give medical advice. A bad result confuses or worries the patient, like a paper about a stage they do not have.

For each evaluation point you get the patient journey up to `as_of` (dated clinical events, in German), the focus event (the latest event, the situation now), the older events that still matter with the reason, and a list of candidate documents (title and abstract or description). Grade EVERY candidate on its own against this point, from its title and abstract only. The order of the candidates means nothing.

Grades:
- 3: Fits the focus: the current situation, the treatment that is running or just started at the focus or its side effects, or the likely next step.
- 2: Fits the context: an older event that still matters (it defines the disease, its effects continue, it is part of a trend, or it explains the next step), or the disease state in general at this phase.
- 1: Right disease, but generic, a past phase, or a different situation.
- 0: Wrong disease or population, or a phase or setting that does not apply to this patient.

Rules:
- Words are not enough. A paper that shares a drug or a term but is about another disease is a 0.
- Lab research without patient outcomes (cell lines, animals, molecular mechanisms only) gets at most a 1.
- A treatment the patient did not get, in a setting they are not in, is a 1 or 0.
- Source type, language and publication date do not change the grade. Do not reward long abstracts.
- Judge only what the title and abstract say. If they are too vague to tell whether the document fits this patient's situation, give at most a 1 and set "insufficient": true.
- A condition that the journey explicitly rules out ("ausgeschlossen", "kein", "keine", "o. B.", "noch nie") is not the patient's condition.

Answer ONLY with a JSON array, one object per candidate, in any order:
{"point": "<point id>", "doc": "<candidate key>", "flags": {"wrong_disease_or_population": bool, "wrong_phase_or_setting": bool, "lab_only": bool, "insufficient": bool}, "evidence": "<a short phrase copied from the title or abstract>", "grade": 0|1|2|3}
Set the flags before you decide the grade, and keep them consistent with it.
```
