// node tools/oncology-review/build.mjs --help
import { readFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { 'fulltext-dir': { type: 'string' }, help: { type: 'boolean' } } });
if (values.help) {
  console.log('Usage: node tools/oncology-review/build.mjs [--fulltext-dir PATH]');
  console.log('Copies available pubmed_<id>.pdf files into the portable review folder.');
  console.log('Default PDF directory: Paper FullText next to the repository.');
  console.log('Missing PDFs are reported; summaries remain available without them.');
  process.exit(0);
}

const root = new URL('../../', import.meta.url);
const read = async (path) => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const benchmark = await read('matcher/evaluation/benchmark/v1/benchmark.json');
const content = await read('tools/oncology-review/papers.json');
const englishPapers = await read('tools/oncology-review/papers.en.json');
const englishJourneys = await read('tools/oncology-review/journeys.en.json');
const messages = await read('tools/oncology-review/messages.en.json');
const fulltextDir = values['fulltext-dir'] ? resolve(values['fulltext-dir']) : fileURLToPath(new URL('../Paper%20FullText/', root));
const variants = ['ai_summary-qwen-rerank4b', 'keyword'];
const definitions = [
  {
    id: 'prostate', journey: 'Bench-Prostate-Metastatic-Hormone-Sensitive', event: 'e09',
    name: 'Metastasiertes Prostatakarzinom', shortName: 'Prostata', age: '64 Jahre · männlich',
    headline: 'Febrile Neutropenie unter Dreifachtherapie',
    summary: 'De novo metastasiertes, hormonsensitives Prostatakarzinom mit hoher Tumorlast. Unter ADT, Darolutamid und Docetaxel sinkt der PSA-Wert und die Schmerzen nehmen ab. Nach dem zweiten Docetaxel-Zyklus tritt eine febrile Neutropenie auf. Zum Bewertungszeitpunkt ist der Patient nach stationärer Behandlung entlassen; eine Anpassung der Chemotherapie ist empfohlen.',
    facts: [
      ['Tumorerkrankung', 'cT3b cN1 cM1b · Gleason 4+5=9 · ISUP 5'],
      ['Ausbreitung', 'Knochen- und pelvine Lymphknotenmetastasen; keine viszeralen Metastasen'],
      ['Systemtherapie', 'Degarelix + Darolutamid + Docetaxel; bisher zwei Docetaxel-Zyklen'],
      ['Ansprechen bisher', 'PSA 192 → 104 → 31 ng/ml; Rückenschmerzen rückläufig'],
      ['Aktuelles Ereignis', 'Febrile Neutropenie nach Zyklus 2, Neutropenie CTCAE Grad 4; kein Erregernachweis'],
      ['Empfohlener nächster Schritt', 'Docetaxel auf 60 mg/m² reduzieren, Pegfilgrastim zur Sekundärprophylaxe; Zyklus 3 verschieben'],
    ],
    current: 'Nach Piperacillin/Tazobactam und Filgrastim entfiebert; Neutrophile bei Entlassung 3,4 /nl. Darolutamid und Degarelix werden fortgeführt. Die empfohlene Anpassung ab Zyklus 3 ist an diesem Stichtag noch nicht erfolgt.',
    context: 'Arterielle Hypertonie, Hypercholesterinämie; ECOG 1 vor Therapiebeginn. Keimbahn-Panel ohne pathogene Variante in BRCA1/2, ATM, CHEK2 oder PALB2.',
    highlights: ['e03', 'e04', 'e05', 'e06', 'e07', 'e08', 'e09'],
    milestones: { e03: 'Biopsie: Gleason 4+5=9', e05: 'mHSPC mit hoher Tumorlast; ADT begonnen', e07: 'Darolutamid + Docetaxel begonnen', e08: 'Zyklus 2; PSA 31 ng/ml', e09: 'Entlassung nach febriler Neutropenie' },
  },
  {
    id: 'lung', journey: 'Bench-Lung-Cancer-COPD', event: 'e10',
    name: 'Lungenkarzinom mit schwerer COPD', shortName: 'Lunge / COPD', age: '68 Jahre · männlich',
    headline: 'Immunvermittelte Pneumonitis unter Pembrolizumab',
    summary: 'Metastasiertes Lungenadenokarzinom im Stadium IVB bei schwerer COPD GOLD 3. Hohe PD-L1-Expression ohne nachgewiesene zielgerichtet behandelbare Treibermutation. Unter Pembrolizumab zunächst partielle Tumorremission. Nach fünf Zyklen treten zunehmende Dyspnoe und trockener Husten auf. Zum Bewertungszeitpunkt ist eine immunvermittelte Pneumonitis Grad 2 diagnostiziert und Pembrolizumab pausiert.',
    facts: [
      ['Tumorerkrankung', 'Adenokarzinom · Stadium IVB · cT3 cN2b cM1c2'],
      ['Ausbreitung / Marker', 'Knochen und linke Nebenniere; keine Hirnmetastasen. PD-L1 TPS 80 %, Treiberpanel negativ'],
      ['Relevante Begleiterkrankung', 'COPD GOLD 3 · FEV1 41 % Soll · Ex-Raucher (45 pack years)'],
      ['Therapie / Ansprechen', 'Pembrolizumab-Monotherapie, fünf Zyklen; partielle Remission, auch bei aktueller Abklärung anhaltend'],
      ['Aktuelles Ereignis', 'Immunvermittelte Pneumonitis CTCAE Grad 2; Infekt und COPD-Exazerbation differenzialdiagnostisch abgegrenzt'],
      ['Aktuelle Anpassung', 'Pembrolizumab pausiert; Prednisolon 80 mg/Tag begonnen, PjP-Prophylaxe und Kontrolle in 7 Tagen'],
    ],
    current: 'HRCT mit neuen bilateralen Milchglastrübungen und Konsolidierungen; BAL mit lymphozytärer Alveolitis und negativen mikrobiologischen Befunden. Bei Akutvorstellung SpO₂ 90 % unter Raumluft (zuvor 94 %). Der weitere Verlauf unter Steroiden ist am Stichtag noch nicht bekannt.',
    context: 'COPD-Triple-Inhalationstherapie wird fortgeführt. Zusätzlich Denosumab bei Knochenmetastasen sowie Kalzium/Vitamin D. ECOG 1 bei Therapieentscheidung.',
    highlights: ['e01', 'e04', 'e06', 'e07', 'e08', 'e09', 'e10'],
    milestones: { e01: 'COPD GOLD 3; neuer Tumorverdacht', e04: 'Adenokarzinom; PD-L1 80 %', e07: 'Pembrolizumab begonnen', e08: 'Partielle Tumorremission', e10: 'Pneumonitis Grad 2; Immuntherapie pausiert' },
  },
];

const papers = {};
const key = { warning: 'Nur für das Projektteam. Nicht an den verblindeten Reviewer weitergeben.', variants: {}, cases: {} };
const cases = [];
for (const [index, definition] of definitions.entries()) {
  const point = benchmark.points.find((p) => p.journey === definition.journey && p.focus_event_id === definition.event);
  if (!point) throw new Error(`Missing benchmark point: ${definition.journey}`);
  const timeline = await read(`patientdata/${definition.journey}/timeline.json`);
  const groups = {};
  const mapping = index === 0 ? variants : [...variants].reverse();
  key.cases[definition.id] = { pointId: point.id, asOf: point.as_of, groups: {}, references: [] };
  for (const [groupIndex, variant] of mapping.entries()) {
    const name = ['A', 'B'][groupIndex];
    const run = await read(`research/approach-comparison/runs/${variant}/${point.id}.json`);
    const top = [...run.results].sort((a, b) => a.rank - b.rank).slice(0, 4);
    if (top.length !== 4 || new Set(top.map((r) => r.source_id)).size !== 4) throw new Error(`Invalid run: ${variant}/${point.id}`);
    groups[name] = top.map((r) => r.source_id);
    key.cases[definition.id].groups[name] = variant;
    key.variants[variant] = { path: `research/approach-comparison/runs/${variant}`, model: variant.includes('rerank') ? 'Qwen3-Embedding-0.6B + Qwen3-Reranker-4B, benchmark run 2026-12-05' : null };
    for (const r of top) papers[r.source_id] = { id: r.source_id, title: r.title, summary: null, fullTextUrl: null };
  }
  // Keep every grade-3 reference rather than cutting ties at an arbitrary rank.
  const references = point.judgments.filter((judgment) => judgment.grade === 3);
  key.cases[definition.id].references = references;
  for (const r of references) papers[r.source_id] ??= { id: r.source_id, title: r.title, summary: null, fullTextUrl: null };
  // Display reference papers without retaining the benchmark's tie order or grades.
  const referenceIds = references.map((r) => r.source_id).sort();
  const { journey, event, ...editorial } = definition;
  cases.push({ ...editorial, asOf: point.as_of, groups, references: referenceIds,
    events: timeline.events.filter((e) => e.date <= point.as_of).map((e) => ({ ...e, highlighted: definition.highlights.includes(e.id), current: e.id === event })) });
}
const pdfs = new Map();
const missingFulltexts = [];
for (const paper of Object.values(papers)) {
  const details = content[paper.id];
  if (!details || !['abstract', 'fulltext'].includes(details.basis)) throw new Error(`Missing paper content: ${paper.id}`);
  for (const field of ['type', 'population', 'question', 'findings', 'limitations']) {
    if (typeof details[field] !== 'string' || !details[field].trim()) throw new Error(`Missing ${field}: ${paper.id}`);
  }
  paper.summary = details;
  if (details.basis === 'fulltext') {
    const filename = `pubmed_${paper.id.split(':')[1]}.pdf`;
    const sourcePath = resolve(fulltextDir, filename);
    try {
      const bytes = await readFile(sourcePath);
      if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error(`Invalid PDF: ${sourcePath}`);
      pdfs.set(filename, bytes);
      paper.fullTextUrl = `papers/${filename}`;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      missingFulltexts.push(paper.id);
    }
  }
}
const identity = cases.map((c) => ({ id: c.id, asOf: c.asOf, groups: c.groups, references: c.references }));
const datasetId = 'oncology-' + createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 12);
const data = { datasetId, version: 1, title: 'Onkologische Relevanzprüfung', cases, papers };
// Require translations for every displayed clinical field, including expanded details.
function translatedTree(source, translation, path) {
  if (typeof source === 'string') {
    if (typeof translation !== 'string' || !translation.trim()) throw new Error(`Missing English text: ${path}`);
    return translation;
  }
  if (Array.isArray(source)) {
    if (!Array.isArray(translation) || source.length !== translation.length) throw new Error(`Invalid English list: ${path}`);
    return source.map((value, i) => translatedTree(value, translation[i], `${path}[${i}]`));
  }
  if (source && typeof source === 'object') return Object.fromEntries(Object.entries(source).map(([key, value]) => [key, translatedTree(value, translation?.[key], `${path}.${key}`)]));
  return source;
}
const englishData = { ...data, title: messages[data.title], cases: cases.map((c) => {
  const translation = englishJourneys[c.id];
  const translated = { ...c };
  for (const field of ['name', 'shortName', 'age', 'headline', 'summary', 'facts', 'current', 'context', 'milestones']) {
    translated[field] = translatedTree(c[field], translation?.[field], `${c.id}.${field}`);
  }
  translated.events = c.events.map((event) => ({ ...event,
    label: translatedTree(event.label, translation?.events[event.id]?.label, `${c.id}.${event.id}.label`),
    parameters: Object.fromEntries(Object.entries(event.parameters).map(([field, value]) => [field,
      ['icd_code', 'secondary_icd_code', 'secondary_icd_codes', 'admission_date'].includes(field) ? value
        : translatedTree(value, translation?.events[event.id]?.parameters?.[field], `${c.id}.${event.id}.${field}`),
    ])),
  }));
  return translated;
}), papers: Object.fromEntries(Object.values(papers).map((paper) => {
  const summary = { ...paper.summary };
  for (const field of ['type', 'population', 'question', 'findings', 'limitations']) summary[field] = translatedTree(summary[field], englishPapers[paper.id]?.[field], `${paper.id}.${field}`);
  return [paper.id, { ...paper, summary }];
})) };
key.datasetId = datasetId;
const local = (file) => readFile(new URL(file, import.meta.url), 'utf8');
const [template, style, core, i18n, client] = await Promise.all(['template.html', 'review.css', 'state.mjs', 'i18n.mjs', 'review.js'].map(local));
// viewBox cropped to the mark
const logo = (await readFile(new URL('Deliverables/sprint-01/team-logo.svg', root), 'utf8'))
  .replace(/<svg[^>]*>/, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="190 146 970 970">');
const html = template.replace('/* REVIEW_CSS */', style)
  .replace('/* REVIEW_DATA */', JSON.stringify(data).replaceAll('<', '\\u003c'))
  .replace('/* REVIEW_LOGO */', JSON.stringify(logo).replaceAll('<', '\\u003c'))
  .replace('/* REVIEW_ENGLISH */', JSON.stringify({ messages, data: englishData }).replaceAll('<', '\\u003c'))
  .replace('/* REVIEW_CORE */', core.replace(/^export /gm, ''))
  .replace('/* REVIEW_I18N */', () => i18n)
  .replace('/* REVIEW_CLIENT */', client);
// out/ holds only the review and its PDFs; never keep source files here.
const out = new URL('out/oncology-review/', root);
const internal = new URL('out/oncology-review-intern/', root);
const outPath = fileURLToPath(out);
const rootPath = fileURLToPath(root);
const outputRelative = relative(rootPath, outPath);
const sourceRelative = relative(outPath, fulltextDir);
if (isAbsolute(outputRelative) || outputRelative === '..' || outputRelative.startsWith('..' + sep)) throw new Error('Review output must stay inside the repository.');
if (sourceRelative === '' || (!isAbsolute(sourceRelative) && sourceRelative !== '..' && !sourceRelative.startsWith('..' + sep))) throw new Error('Source PDFs must be outside the generated review folder.');
await rm(out, { recursive: true, force: true });
await Promise.all([mkdir(out, { recursive: true }), mkdir(internal, { recursive: true })]);
await writeFile(new URL('onkologie-review.html', out), html, 'utf8');
if (pdfs.size) {
  await mkdir(new URL('papers/', out));
  for (const [filename, bytes] of pdfs) await writeFile(new URL(`papers/${filename}`, out), bytes);
}
await writeFile(new URL('auswertungsschluessel-intern.json', internal), JSON.stringify(key, null, 2) + '\n', 'utf8');
const manifest = Object.values(papers).map((p) => ({ source_id: p.id, title: p.title, url: p.id.startsWith('pubmed:') ? `https://pubmed.ncbi.nlm.nih.gov/${p.id.split(':')[1]}/` : null, summary_basis: p.summary.basis, fulltext_received: Boolean(p.fullTextUrl), fulltext_path: p.fullTextUrl, sha256: p.fullTextUrl ? createHash('sha256').update(pdfs.get(p.fullTextUrl.split('/').at(-1))).digest('hex') : null }));
await writeFile(new URL('paper-liste.json', internal), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
await writeFile(new URL('paper-liste.txt', internal), manifest.map((p) => `${p.source_id}\n${p.title}\n${p.url ?? ''}`).join('\n\n') + '\n', 'utf8');
console.log(`Created ${fileURLToPath(new URL('onkologie-review.html', out))}`);
console.log(`Send the complete review folder, including papers/ (${pdfs.size} PDFs).`);
console.log(`Internal key and paper lists: ${fileURLToPath(internal)}`);
console.log(`${cases.length} cases; ${manifest.length} unique papers; no external assets; dataset ${datasetId}`);
if (missingFulltexts.length) console.warn(`PDFs not included for ${missingFulltexts.join(', ')}. Use --fulltext-dir PATH to provide them.`);
