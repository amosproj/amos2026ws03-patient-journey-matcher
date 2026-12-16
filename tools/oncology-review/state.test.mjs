// node tools/oncology-review/build.mjs
// node --test tools/oncology-review/state.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { Script, createContext } from 'node:vm';
import { createHash } from 'node:crypto';
import { newReview, validateReview, movePaper, reorderPaper, completion } from './state.mjs';

const root = new URL('../../', import.meta.url);
const html = await readFile(new URL('out/oncology-review/onkologie-review.html', root), 'utf8');
const data = JSON.parse(html.match(/const DATA = (.+);\n/)[1]);
const key = JSON.parse(await readFile(new URL('out/oncology-review-intern/auswertungsschluessel-intern.json', root), 'utf8'));
const benchmark = JSON.parse(await readFile(new URL('matcher/evaluation/benchmark/v1/benchmark.json', root), 'utf8'));
const english = JSON.parse(html.match(/const EN = (.+);\n/)[1]);

function reviewBrowser(saved) {
  const nodes = new Map(), storage = new Map();
  if (saved) storage.set('ailixir-review:' + data.datasetId, JSON.stringify(saved));
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, { innerHTML: '', textContent: '', listeners: {},
      classList: { toggle() {}, add() {}, remove() {} }, focus() {}, querySelector: () => null,
      addEventListener(type, handler) { this.listeners[type] = handler; },
    });
    return nodes.get(id);
  };
  const document = { documentElement: { lang: 'de' }, getElementById: node, querySelector: node, querySelectorAll: () => [] };
  const context = createContext({ document, localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    window: { addEventListener() {}, scrollY: 123, scrollTo() {} }, setTimeout() {}, clearTimeout() {},
  });
  new Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]).runInContext(context);
  return { nodes, storage, document, run: (source) => new Script(source).runInContext(context),
    switchLanguage(language) { node('app').listeners.click({ target: { closest: () => ({ dataset: { action: 'language', language } }) } }); },
  };
}

test('all four displayed result lists exactly retain the saved top four and the date cutoff', async () => {
  assert.deepEqual(Object.keys(key.variants).sort(), ['ai_summary-qwen-rerank4b', 'keyword']);
  assert.deepEqual(key.cases.prostate.groups, { A: 'ai_summary-qwen-rerank4b', B: 'keyword' });
  assert.deepEqual(key.cases.lung.groups, { A: 'keyword', B: 'ai_summary-qwen-rerank4b' });
  for (const c of data.cases) {
    assert.ok(c.events.every((e) => e.date <= c.asOf));
    assert.equal(c.events.at(-1).date, c.asOf);
    assert.equal(c.events.filter((e) => e.current).length, 1);
    for (const group of ['A', 'B']) {
      const variant = key.cases[c.id].groups[group];
      const source = JSON.parse(await readFile(new URL(`research/approach-comparison/runs/${variant}/${key.cases[c.id].pointId}.json`, root), 'utf8'));
      assert.deepEqual(c.groups[group], [...source.results].sort((a, b) => a.rank - b.rank).slice(0, 4).map((r) => r.source_id));
    }
    assert.deepEqual(new Set(c.references), new Set(key.cases[c.id].references.map((r) => r.source_id)));
  }
});

test('references include all grade-3 papers: three for prostate and five for lung', () => {
  const expected = {
    prostate: ['pubmed:26169616', 'pubmed:27417033', 'pubmed:43082454'],
    lung: ['pubmed:28499515', 'pubmed:30267842', 'pubmed:31446020', 'pubmed:34122422', 'pubmed:35464480'],
  };
  for (const c of data.cases) {
    const point = benchmark.points.find((p) => p.id === key.cases[c.id].pointId);
    assert.deepEqual(c.references, expected[c.id]);
    assert.deepEqual(new Set(c.references), new Set(point.judgments.filter((j) => j.grade === 3).map((j) => j.source_id)));
    assert.ok(key.cases[c.id].references.every((r) => r.grade === 3));
  }
  // Removing the grade-2 reference must not remove it from the matching results.
  const prostate = data.cases.find((c) => c.id === 'prostate');
  assert.ok(!prostate.references.includes('pubmed:23306100'));
  assert.ok(!prostate.groups.A.includes('pubmed:23306100'));
  assert.ok(prostate.groups.B.includes('pubmed:23306100'));
});

test('the portable reviewer file contains neither the approach mapping nor reference grades', async () => {
  const hasPdfs = Object.values(data.papers).some((p) => p.fullTextUrl);
  assert.deepEqual((await readdir(new URL('out/oncology-review/', root))).sort(), hasPdfs ? ['onkologie-review.html', 'papers'] : ['onkologie-review.html']);
  assert.equal(Object.keys(data.papers).length, 19);
  for (const variant of Object.keys(key.variants)) assert.equal(html.includes(variant), false);
  for (const c of data.cases) { assert.equal('judgments' in c, false); assert.ok(c.references.every((id) => typeof id === 'string')); }
  assert.doesNotThrow(() => new Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]));
  assert.equal(/<(?:script|link)[^>]+(?:src|href)=/i.test(html), false);
});

test('all nineteen papers have structured summaries with explicit and correct source basis', () => {
  const abstractIds = [];
  for (const paper of Object.values(data.papers)) {
    assert.ok(['abstract', 'fulltext'].includes(paper.summary.basis));
    for (const field of ['type', 'population', 'question', 'findings', 'limitations']) assert.ok(paper.summary[field]?.length > 15, `${paper.id}: ${field}`);
    assert.ok(Number.isInteger(paper.summary.year));
    if (paper.summary.basis === 'abstract') { abstractIds.push(paper.id); assert.equal(paper.fullTextUrl, null); assert.ok(paper.summary.sourceUrl.startsWith('https://')); }
  }
  assert.deepEqual(abstractIds.sort(), ['pubmed:15971385', 'pubmed:28499515']);
});

test('all included PDF links resolve to the unchanged PDF bytes named by the PubMed ID', async () => {
  const manifest = JSON.parse(await readFile(new URL('out/oncology-review-intern/paper-liste.json', root), 'utf8'));
  for (const paper of Object.values(data.papers)) {
    if (!paper.fullTextUrl) continue;
    assert.equal(paper.fullTextUrl, `papers/pubmed_${paper.id.split(':')[1]}.pdf`);
    const bytes = await readFile(new URL(`out/oncology-review/${paper.fullTextUrl}`, root));
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    const record = manifest.find((p) => p.source_id === paper.id);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), record.sha256);
    assert.equal(record.fulltext_received, true);
    assert.equal(record.summary_basis, 'fulltext');
  }
});

test('JSON round trip preserves responses, ranking decisions, long comments and navigation', () => {
  const state = newReview(data);
  const p = state.cases.prostate;
  p.papers['pubmed:27417033'] = { grade: '3', reasons: ['helpful', 'research', 'outdated'], comment: 'Mehrzeiliger Kommentar\nmit Umlauten äöü und <Markup>.' };
  p.preference = 'equal'; p.preferenceReason = 'Beide Gruppen ergänzen sich.';
  p.journeyComment = 'Hinweis zum Verlauf'; p.referenceComment = 'Kommentar zur Referenz'; p.missingTopics = 'Weitere Themen';
  p.rankings.A.reason = 'Diese Reihenfolge bevorzuge ich.';
  movePaper(state, 'prostate', 'A', p.rankings.A.order[3], -1);
  state.view = { page: 'prostate', tab: 'reference' };
  state.savedAt = new Date().toISOString();
  assert.deepEqual(validateReview(JSON.parse(JSON.stringify(state)), data), state);
  assert.equal(state.cases.lung.papers['pubmed:27417033'], undefined);
  assert.equal(completion(state, data).answered, 1);
});

test('invalid imports cannot inject paper IDs, grades, rankings or another dataset', () => {
  const changes = [
    (s) => s.datasetId = 'another-dataset',
    (s) => s.language = 'fr',
    (s) => s.cases.prostate.papers['pubmed:27417033'].grade = '4',
    (s) => s.cases.prostate.papers['pubmed:27417033'].reasons = ['unknown'],
    (s) => s.cases.prostate.rankings.A.order[0] = 'pubmed:unknown',
    (s) => s.cases.prostate.rankings.A.order[1] = s.cases.prostate.rankings.A.order[0],
    (s) => delete s.cases.lung,
    (s) => s.reviewer = 'x'.repeat(201),
  ];
  for (const change of changes) { const state = newReview(data); change(state); assert.throws(() => validateReview(state, data)); }
});

test('rank movement preserves membership, respects boundaries and requires an explicit decision', () => {
  const state = newReview(data);
  const ranking = state.cases.prostate.rankings.A;
  const first = ranking.order[0];
  assert.equal(ranking.confirmed, false);
  assert.equal(movePaper(state, 'prostate', 'A', first, -1), false);
  assert.equal(ranking.confirmed, false);
  assert.equal(movePaper(state, 'prostate', 'A', first, 1), true);
  assert.equal(ranking.order[1], first);
  assert.deepEqual(new Set(ranking.order), new Set(data.cases[0].groups.A));
  assert.equal(ranking.confirmed, true);
});

test('completion counts shared papers only once per patient and includes not-assessable responses', () => {
  const state = newReview(data);
  for (const c of Object.values(state.cases)) {
    for (const paper of Object.values(c.papers)) paper.grade = 'na';
    c.preference = 'na';
    c.rankings.A.confirmed = true; c.rankings.B.confirmed = true;
  }
  const progress = completion(state, data);
  assert.equal(progress.answered, progress.total);
  assert.equal(progress.total, 19);
  assert.deepEqual(progress.perCase, { prostate: { answered: 8, total: 8 }, lung: { answered: 11, total: 11 } });
});

test('drag reorder supports both directions and rejects another group or unknown IDs', () => {
  const state = newReview(data);
  const original = [...state.cases.prostate.rankings.A.order];
  assert.equal(reorderPaper(state, 'prostate', 'A', original[0], original[3]), true);
  assert.deepEqual(state.cases.prostate.rankings.A.order, [...original.slice(1), original[0]]);
  assert.equal(reorderPaper(state, 'prostate', 'A', original[0], original[1]), true);
  assert.deepEqual(state.cases.prostate.rankings.A.order, original);
  assert.equal(reorderPaper(state, 'prostate', 'A', original[0], original[0]), false);
  assert.equal(reorderPaper(state, 'prostate', 'A', original[0], 'pubmed:19821012'), false);
  assert.equal(reorderPaper(state, 'prostate', 'C', original[0], original[1]), false);
});

test('optional comparison can be skipped and old JSON backups remain valid', () => {
  const state = newReview(data);
  state.cases.prostate.comparisonSkipped = true;
  assert.equal(validateReview(state, data).cases.prostate.comparisonSkipped, true);
  delete state.cases.prostate.comparisonSkipped;
  assert.equal(validateReview(state, data).cases.prostate.comparisonSkipped, false);
  state.cases.prostate.comparisonSkipped = 'yes';
  assert.throws(() => validateReview(state, data));
  const full = newReview(data);
  for (const c of Object.values(full.cases)) for (const p of Object.values(c.papers)) p.grade = '3';
  assert.equal(completion(full, data).answered, completion(full, data).total);
});

test('the print report includes answers from both cases and escapes reviewer text', () => {
  const state = newReview(data);
  state.reviewer = '<script>Reviewer</script>';
  state.generalComment = 'GENERAL_COMMENT';
  for (const [id, c] of Object.entries(state.cases)) {
    c.preference = 'equal';
    for (const field of ['journeyComment', 'preferenceReason', 'referenceComment', 'missingTopics']) c[field] = `${id}_${field}`;
    for (const [paperId, p] of Object.entries(c.papers)) { p.grade = 'na'; p.reasons = ['research', 'outdated']; p.comment = `${id}_${paperId}_COMMENT`; }
    for (const group of ['A', 'B']) { c.rankings[group].order.reverse(); c.rankings[group].confirmed = true; c.rankings[group].reason = `${id}_${group}_REASON`; }
  }
  const browser = reviewBrowser(state);
  const report = browser.run('report()');
  assert.ok(report.includes('&lt;script&gt;Reviewer&lt;/script&gt;'));
  assert.ok(!report.includes('<script>Reviewer</script>'));
  assert.ok(report.includes('GENERAL_COMMENT'));
  assert.ok(report.includes(data.datasetId));
  assert.ok(report.includes('Grundlage: ausschließlich Abstract'));
  assert.ok(report.includes('Grundlage: bereitgestellter Volltext'));
  assert.ok(report.includes('Forschung/Quelle veraltet'));
  assert.ok(!report.includes('summary-source'));
  assert.ok(!report.includes('[object Object]'));
  for (const paper of Object.values(data.papers)) assert.ok(report.includes(paper.summary.findings));
  for (const [id, c] of Object.entries(state.cases)) {
    for (const field of ['journeyComment', 'preferenceReason', 'referenceComment', 'missingTopics']) assert.ok(report.includes(c[field]));
    for (const p of Object.values(c.papers)) assert.ok(report.includes(p.comment));
    for (const group of ['A', 'B']) assert.ok(report.includes(`${id}_${group}_REASON`));
  }
  assert.equal((report.match(/class="report-case"/g) ?? []).length, 2);
  assert.equal((report.match(/class="report-paper"/g) ?? []).length, 19);
});

test('switching languages preserves answers, comments, rankings and navigation and persists the language', () => {
  const state = newReview(data);
  state.view = { page: 'prostate', tab: 'A' };
  state.reviewer = 'Bewertung <Gruppe A>';
  state.cases.prostate.papers['pubmed:27417033'] = { grade: '2', reasons: ['outdated'], comment: 'Gruppe und Bewertung bleiben mein eigener Text.' };
  movePaper(state, 'prostate', 'A', state.cases.prostate.rankings.A.order[0], 1);
  const browser = reviewBrowser(state);
  browser.switchLanguage('en');
  assert.equal(browser.document.documentElement.lang, 'en');
  assert.equal(browser.document.title, 'Oncology relevance review');
  assert.equal(browser.nodes.get('#import-title').textContent, 'Import saved progress?');
  assert.match(browser.nodes.get('app').innerHTML, /Outdated research\/source/);
  const saved = JSON.parse(browser.storage.get('ailixir-review:' + data.datasetId));
  assert.equal(saved.language, 'en');
  assert.deepEqual(saved.cases, state.cases);
  assert.deepEqual(saved.view, state.view);
  assert.equal(saved.reviewer, state.reviewer);
  assert.equal(reviewBrowser(saved).document.documentElement.lang, 'en');
  const report = browser.run('report()');
  assert.ok(report.includes('Bewertung &lt;Gruppe A&gt;'));
  assert.ok(report.includes('Gruppe und Bewertung bleiben mein eigener Text.'));
  browser.switchLanguage('de');
  assert.equal(browser.document.documentElement.lang, 'de');
  assert.match(browser.nodes.get('app').innerHTML, /Forschung\/Quelle veraltet/);
  delete saved.language;
  assert.equal(validateReview(saved, data).language, 'de');
});

test('English clinical content retains IDs, dates, result order, numeric fields and PDF links', () => {
  for (const [index, c] of data.cases.entries()) {
    const translated = english.data.cases[index];
    for (const field of ['id', 'asOf', 'groups', 'references', 'highlights']) assert.deepEqual(translated[field], c[field]);
    assert.equal(translated.events.length, c.events.length);
    for (const [i, event] of c.events.entries()) {
      const e = translated.events[i];
      for (const field of ['id', 'date', 'type', 'current', 'highlighted']) assert.equal(e[field], event[field]);
      assert.deepEqual(Object.keys(e.parameters), Object.keys(event.parameters));
      for (const [key, value] of Object.entries(event.parameters)) if (typeof value === 'number' || key.includes('icd') || key === 'admission_date') assert.deepEqual(e.parameters[key], value);
      assert.notEqual(e.label, event.label);
    }
  }
  assert.deepEqual(Object.keys(english.data.papers), Object.keys(data.papers));
  for (const [id, paper] of Object.entries(data.papers)) {
    const translated = english.data.papers[id];
    for (const field of ['id', 'title', 'fullTextUrl']) assert.equal(translated[field], paper[field]);
    for (const field of ['basis', 'year', 'sourcePages', 'sourceUrl']) assert.deepEqual(translated.summary[field], paper.summary[field]);
    for (const field of ['type', 'population', 'question', 'findings', 'limitations']) assert.ok(translated.summary[field]?.length > 10);
  }
});

test('all English pages and the print report use English labels and summaries without draft banners', () => {
  const browser = reviewBrowser();
  browser.switchLanguage('en');
  const outputs = browser.run(`
    review.cases.prostate.comparisonSkipped = true; review.cases.lung.comparisonSkipped = true;
    const outputs = [intro(), finish(), report()];
    for (const c of localizedData().cases) for (const tab of ['overview', 'A', 'B', 'compare', 'reference']) {
      review.view = { page: c.id, tab }; render(); outputs.push(app.innerHTML);
    }
    outputs;
  `);
  const german = /Einführung|Bewertung|Gruppe|Stichtag|beurteilen|Angabe|Papier|[äöüßÄÖÜ]|Entwurf|Kurzfassung/;
  for (const output of outputs) {
    assert.doesNotMatch(output, german);
    assert.doesNotMatch(output, /draft-note|print-warning|undefined|\[object Object\]/);
  }
  const report = browser.run('report()');
  assert.match(report, /Based on: abstract only/);
  assert.match(report, /Based on: supplied full text/);
  assert.equal((report.match(/class="report-paper"/g) ?? []).length, 19);
  for (const paper of Object.values(english.data.papers)) assert.ok(report.includes(paper.summary.findings));
  browser.switchLanguage('de');
  assert.doesNotMatch(browser.nodes.get('app').innerHTML, /draft-note|Erster Entwurf/);
  assert.doesNotMatch(browser.run('report()'), /print-warning|Entwurf mit/);
});
