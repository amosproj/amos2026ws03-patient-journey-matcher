export const gradeLabels = { '0': 'Unpassend', '1': 'Eingeschränkt relevant', '2': 'Relevanter Kontext', '3': 'Aktuell passend', 'na': 'Nicht beurteilbar' };
export const reasonLabels = {
  disease: 'Andere Erkrankung / Population', phase: 'Andere Krankheitsphase', treatment: 'Andere Therapie / Therapielinie',
  comorbidity: 'Begleiterkrankungen nicht berücksichtigt', preclinical: 'Nur präklinische Forschung',
  generic: 'Zu allgemein', outdated: 'Forschung/Quelle veraltet', helpful: 'Hilft beim Verständnis', research: 'Relevante neue Behandlungsforschung',
};
export const preferences = { A: 'Gruppe A', B: 'Gruppe B', equal: 'Gleichwertig', neither: 'Keine der beiden', na: 'Nicht beurteilbar' };

export function newReview(data) {
  return { version: 1, datasetId: data.datasetId, language: 'de', savedAt: null, reviewer: '', generalComment: '', view: { page: 'intro', tab: 'overview' },
    cases: Object.fromEntries(data.cases.map((c) => [c.id, {
      papers: Object.fromEntries([...new Set([...c.groups.A, ...c.groups.B, ...c.references])].map((id) => [id, { grade: '', reasons: [], comment: '' }])),
      rankings: Object.fromEntries(['A', 'B'].map((g) => [g, { order: [...c.groups[g]], confirmed: false, reason: '' }])),
      preference: '', preferenceReason: '', comparisonSkipped: false, referenceComment: '', missingTopics: '', journeyComment: '',
    }])) };
}

export function validateReview(value, data) {
  if (!value || value.version !== 1 || value.datasetId !== data.datasetId || !value.cases) throw new Error('Diese Datei gehört nicht zu diesem Fragebogen oder hat ein unbekanntes Format.');
  const fresh = newReview(data);
  if (value.language !== undefined && !['de', 'en'].includes(value.language)) throw new Error('Ungültige Sprache.');
  fresh.language = value.language ?? 'de';
  const text = (v, max = 12000) => { if (typeof v !== 'string' || v.length > max) throw new Error('Ungültiger oder zu langer Text in der Datei.'); return v; };
  fresh.reviewer = text(value.reviewer, 200);
  fresh.generalComment = text(value.generalComment);
  if (value.savedAt !== null && (typeof value.savedAt !== 'string' || !Number.isFinite(Date.parse(value.savedAt)))) throw new Error('Ungültiger Speicherzeitpunkt.');
  fresh.savedAt = value.savedAt;
  if (value.view && ['intro', 'finish', ...data.cases.map((c) => c.id)].includes(value.view.page) && ['overview', 'A', 'B', 'compare', 'reference'].includes(value.view.tab)) fresh.view = { page: value.view.page, tab: value.view.tab };
  for (const c of data.cases) {
    const source = value.cases[c.id];
    if (!source || !source.papers || !source.rankings) throw new Error('Patientenbewertungen fehlen.');
    const target = fresh.cases[c.id];
    for (const id of Object.keys(target.papers)) {
      const p = source.papers[id];
      if (!p || !['', ...Object.keys(gradeLabels)].includes(p.grade) || !Array.isArray(p.reasons) || p.reasons.some((r) => !Object.hasOwn(reasonLabels, r))) throw new Error('Ungültige Paper-Bewertung.');
      target.papers[id] = { grade: p.grade, reasons: [...new Set(p.reasons)], comment: text(p.comment) };
    }
    for (const g of ['A', 'B']) {
      const r = source.rankings[g];
      if (!r || !Array.isArray(r.order) || r.order.length !== 4 || new Set(r.order).size !== 4 || r.order.some((id) => !c.groups[g].includes(id)) || typeof r.confirmed !== 'boolean') throw new Error('Ungültige Rangfolge.');
      target.rankings[g] = { order: [...r.order], confirmed: r.confirmed, reason: text(r.reason) };
    }
    if (!['', ...Object.keys(preferences)].includes(source.preference)) throw new Error('Ungültige Gruppenpräferenz.');
    target.preference = source.preference;
    if (source.comparisonSkipped !== undefined && typeof source.comparisonSkipped !== 'boolean') throw new Error('Ungültiger Vergleichsstatus.');
    target.comparisonSkipped = source.comparisonSkipped ?? false;
    for (const name of ['preferenceReason', 'referenceComment', 'missingTopics', 'journeyComment']) target[name] = text(source[name]);
  }
  return fresh;
}

export function movePaper(review, caseId, group, id, offset) {
  const ranking = review.cases[caseId].rankings[group];
  const index = ranking.order.indexOf(id);
  const next = index + offset;
  if (index < 0 || ![-1, 1].includes(offset) || next < 0 || next >= ranking.order.length) return false;
  [ranking.order[index], ranking.order[next]] = [ranking.order[next], ranking.order[index]];
  ranking.confirmed = true;
  return true;
}

export function reorderPaper(review, caseId, group, id, targetId) {
  const ranking = review.cases[caseId]?.rankings[group];
  if (!ranking || id === targetId) return false;
  const sourceIndex = ranking.order.indexOf(id);
  const targetIndex = ranking.order.indexOf(targetId);
  if (sourceIndex < 0 || targetIndex < 0) return false;
  ranking.order.splice(sourceIndex, 1);
  ranking.order.splice(targetIndex, 0, id);
  ranking.confirmed = true;
  return true;
}

export function completion(review, data) {
  let answered = 0, total = 0;
  const perCase = {};
  for (const c of data.cases) {
    const r = review.cases[c.id];
    const ids = [...new Set([...c.groups.A, ...c.groups.B, ...c.references])];
    const done = ids.filter((id) => r.papers[id].grade !== '').length;
    perCase[c.id] = { answered: done, total: ids.length };
    answered += done; total += ids.length;
  }
  return { answered, total, perCase };
}
