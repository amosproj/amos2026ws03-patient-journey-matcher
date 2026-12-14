const app = document.getElementById('app');
const storageKey = 'ailixir-review:' + DATA.datasetId;
let review = newReview(DATA);
let storageBlocked = false;
let saveMessage = 'Noch keine Eingaben. Änderungen werden automatisch gespeichert.';
let importCandidate = null;
let toastTimer;
const expandedRankings = new Set();
const lastTab = {};
const scrollMemory = {};
let companionOpen = window.matchMedia?.('(min-width:1100px)')?.matches ?? true;
const canReviewReferences = (c) => Boolean(review.cases[c.id].preference || review.cases[c.id].comparisonSkipped);
try {
  const saved = localStorage.getItem(storageKey);
  if (saved) { review = validateReview(JSON.parse(saved), DATA); saveMessage = 'Vorhandener Bearbeitungsstand geladen.'; }
} catch {
  storageBlocked = true;
  saveMessage = 'Lokales Speichern ist nicht verfügbar oder der gespeicherte Stand ist ungültig. Bitte JSON exportieren. Vorhandene Daten werden nicht überschrieben.';
}
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (s) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[s]));
const date = (v) => new Date(v + 'T12:00:00Z').toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
const currentCase = () => localizedData().cases.find((c) => c.id === review.view.page);
const paperUrl = (id) => id.startsWith('pubmed:') ? 'https://pubmed.ncbi.nlm.nih.gov/' + encodeURIComponent(id.split(':')[1]) + '/' : null;
const checked = (v) => v ? ' checked' : '';
const icon = (size, body) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const icons = {
  info: icon(14, '<path d="M8 7.25v4.5"/><path d="M8 4.5v.01"/>'),
  check: icon(14, '<path d="m3.5 8.25 3 3 6-6.5"/>'),
  grip: icon(18, '<g fill="currentColor" stroke="none"><circle cx="5.5" cy="3.5" r="1.5"/><circle cx="10.5" cy="3.5" r="1.5"/><circle cx="5.5" cy="8" r="1.5"/><circle cx="10.5" cy="8" r="1.5"/><circle cx="5.5" cy="12.5" r="1.5"/><circle cx="10.5" cy="12.5" r="1.5"/></g>'),
};
const paramLabels = {
  age:'Alter',sex:'Geschlecht',symptoms:'Beschwerden',psa_ng_ml:'PSA (ng/ml)',alkaline_phosphatase_u_l:'Alkalische Phosphatase (U/l)',hb_g_dl:'Hämoglobin (g/dl)',creatinine_mg_dl:'Kreatinin (mg/dl)',neurology:'Neurologischer Befund',previous_psa:'Bisheriger PSA-Wert',comorbidities:'Begleiterkrankungen',comorbidity:'Begleiterkrankung',medication:'Medikation',question:'Fragestellung',dre:'Digital-rektaler Befund',testosterone_ng_ml:'Testosteron (ng/ml)',ecog:'ECOG',pain:'Schmerzen',plan:'Weiteres Vorgehen',cores:'Anzahl Stanzen',histology:'Histologie',positive_cores:'Positive Stanzen',perineural_invasion:'Perineurale Invasion',cribriform_pattern:'Kribriformes Muster',modality:'Verfahren',primary:'Primärtumor',primary_tumor:'Primärtumor',lymph_nodes:'Lymphknoten',bone:'Knochen',conventional_imaging:'Konventionelle Bildgebung',visceral:'Viszerale Metastasen',risk:'Risikobefund',assessment:'Beurteilung',diagnosis:'Diagnose',icd_code:'ICD-Code',secondary_icd_codes:'Weitere ICD-Codes',secondary_icd_code:'Weiterer ICD-Code',drug:'Medikament',reason_for_antagonist:'Begründung GnRH-Antagonist',supportive:'Begleittherapie',participants:'Beteiligte Fachrichtungen',case:'Fallvorstellung',decision:'Entscheidung',local_therapy:'Lokale Therapie',genetics:'Genetische Abklärung',port:'Port',height_cm:'Körpergröße (cm)',weight_kg:'Gewicht (kg)',bsa_m2:'Körperoberfläche (m²)',drug_1:'Medikament 1',drug_2:'Medikament 2',premedication:'Prämedikation',gcsf:'G-CSF',interactions:'Wechselwirkungen',lab:'Labor',adt:'Androgendeprivation',patient_information:'Patienteninformation',tolerance_cycle_1:'Verträglichkeit nach Zyklus 1',genetics_result:'Genetischer Befund',dose:'Dosierung',admission_date:'Aufnahmedatum',presentation:'Aufnahmebefund',lab_admission:'Aufnahmelabor',risk_score:'Risikoscore',diagnostics:'Diagnostik',therapy:'Behandlung',course:'Verlauf',discharge_medication:'Entlassmedikation',recommendation:'Empfehlung',spirometry:'Lungenfunktion',copd_medication:'COPD-Medikation',new_symptoms:'Neue Beschwerden',chest_xray:'Röntgen-Thorax',metastases:'Metastasen',lung_parenchyma:'Lungenparenchym',procedure:'Untersuchung',complications:'Komplikationen',pdl1_tps_percent:'PD-L1 TPS (%)',ngs_panel:'Molekulares Panel',conclusion:'Zusammenfassender Befund',finding:'Befund',supportive_therapy:'Begleittherapie',baseline_lab:'Ausgangslabor',tumor_response:'Tumoransprechen',vitals:'Vitalparameter',auscultation:'Auskultation',differential_diagnosis:'Differenzialdiagnostik',hrct_finding:'HRCT-Befund',bal_finding:'BAL-Befund',therapy_change:'Therapieanpassung',continued:'Fortgeführte Therapie',spo2_percent:'SpO₂ (%)',copd_status:'COPD-Status',
};
function valueText(value) { return Array.isArray(value) ? value.join('; ') : typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value); }
function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = t(message); el.classList.add('visible');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('visible'), 5000);
}
function save() {
  review.savedAt = new Date().toISOString();
  if (!storageBlocked) {
    try { localStorage.setItem(storageKey, JSON.stringify(review)); saveMessage = 'Auf diesem Gerät gespeichert · ' + new Date(review.savedAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }); }
    catch { storageBlocked = true; saveMessage = 'Speichern im Browser nicht möglich. Bitte den Stand als JSON exportieren.'; }
  }
  updateStatus();
}
function updateStatus() {
  const progress = completion(review, DATA);
  document.querySelectorAll('[data-save-status]').forEach((el) => { if (el.textContent !== t(saveMessage)) el.textContent = t(saveMessage); el.classList.toggle('error', storageBlocked); });
  document.querySelectorAll('[data-progress]').forEach((el) => { el.max = progress.total; el.value = progress.answered; });
  document.querySelectorAll('[data-progress-label]').forEach((el) => el.textContent = html`${progress.answered} von ${progress.total} Paper bewertet`);
  for (const c of localizedData().cases) document.querySelectorAll(`[data-case-progress="${c.id}"]`).forEach((el) => { const p = progress.perCase[c.id]; el.textContent = html`${p.answered} / ${p.total} bearbeitet`; });
  const c = currentCase();
  if (c) document.querySelectorAll('[data-tab-progress]').forEach((el) => { const ids = el.dataset.tabProgress === 'reference' ? c.references : c.groups[el.dataset.tabProgress]; el.textContent = html`${ids.filter((id) => review.cases[c.id].papers[id].grade !== '').length}/${ids.length}`; });
}
function remember() {
  scrollMemory[review.view.page + ':' + review.view.tab] = window.scrollY;
  lastTab[review.view.page] = review.view.tab;
}
function navButton(page, number, title, sub) {
  return html`<button class="nav-button ${review.view.page === page ? 'active' : ''}" data-action="page" data-page="${page}" ${review.view.page === page ? 'aria-current="page"' : ''}><span class="nav-index">${number}</span><span class="nav-label">${title}<small ${localizedData().cases.some((c) => c.id === page) ? html`data-case-progress="${page}"` : ''}>${sub}</small></span></button>`;
}
function toolsMarkup() { return html`<button data-action="export">JSON exportieren</button><button data-action="import">JSON importieren</button><button data-action="print">PDF / Drucken</button>`; }
function render(focus = false) {
  updateDocumentLanguage();
  const c = currentCase();
  if (c && review.view.tab === 'reference' && !canReviewReferences(c)) review.view.tab = 'compare';
  app.innerHTML = html`<header class="header"><div class="brand"><div class="brand-mark" aria-hidden="true">${LOGO}</div><div><strong>Onkologische Relevanzprüfung</strong><span>Patient Journeys & Literatur · AIlixir</span></div></div><div class="language-switch" role="group" aria-label="Language / Sprache"><button data-action="language" data-language="de" lang="de" aria-pressed="${review.language === 'de'}">Deutsch</button><button data-action="language" data-language="en" lang="en" aria-pressed="${review.language === 'en'}">English</button></div></header>
    <div class="layout"><aside class="sidebar" aria-label="Fragebogen-Navigation"><div><nav aria-label="Fälle">${navButton('intro', icons.info, t('Einführung'), t('Ablauf & Bewertungsskala'))}${navButton('prostate', '1', t('Prostatakarzinom'), '')}${navButton('lung', '2', t('Lunge / COPD'), '')}${navButton('finish', icons.check, t('Abschluss'), t('Prüfen & exportieren'))}</nav></div>
    <div class="sidebar-progress"><div class="small muted" data-progress-label></div><progress data-progress aria-label="Bearbeitungsfortschritt"></progress><p class="small muted">„Nicht beurteilbar“ zählt als bearbeitet. Gruppenvergleich, Rangfolgen und Kommentare sind optional.</p></div>
    <div class="save-box"><div data-save-status class="save-status" role="status" aria-live="polite"></div>${toolsMarkup()}<p class="small muted">Keine Übertragung. JSON dient als Sicherung und zum Fortsetzen auf einem anderen Gerät.</p></div></aside>
    <main class="main" id="content" tabindex="-1"><div class="topline"><span class="local-label">Synthetische Fälle</span><div class="mobile-tools">${toolsMarkup()}</div></div><p class="mobile-save small muted" data-save-status role="status" aria-live="polite"></p>
    ${review.view.page === 'intro' ? intro() : review.view.page === 'finish' ? finish() : patientPage(c)}
    <footer class="end-note">Die Bewertung bezieht sich ausschließlich auf den dargestellten Patientenstand am Stichtag. Alle Fälle sind synthetisch. Die beiden Ergebnisgruppen werden anonym angezeigt; ihre Zuordnung kann zwischen den Fällen wechseln.</footer></main></div>`;
  updateStatus();
  if (focus) { document.getElementById('content').focus({ preventScroll: true }); window.scrollTo({ top: scrollMemory[review.view.page + ':' + review.view.tab] ?? 0 }); }
}
function scaleMarkup() {
  const descriptions = [t('Andere Erkrankung / Population oder eine nicht zutreffende Krankheitsphase.'), t('Richtige Erkrankung, aber zu allgemein, andere Situation oder vergangene Phase.'), t('Passt zu weiterhin relevanter Vorgeschichte, Begleiterkrankung oder Krankheitszustand.'), t('Passt zum aktuellen Ereignis, zur laufenden Therapie, ihren Nebenwirkungen oder einem plausiblen nächsten Schritt.')];
  return html`<div class="scale">${descriptions.map((d, i) => html`<div class="scale-item scale-${i}"><span class="scale-number">${i}</span><strong>${labels(gradeLabels)[i]}</strong><p>${d}</p></div>`).join('')}</div><p class="small muted"><strong>Nicht beurteilbar:</strong> Nutzen Sie diese Option, wenn Angaben oder Textgrundlage für ein Urteil nicht ausreichen.</p>`;
}
function intro() {
  return html`<section class="hero"><h1>Einführung</h1><p class="lead">Bitte beurteilen Sie, ob ein Paper angesichts der medizinischen Vorgeschichte sinnvoll angezeigt werden sollte: zum besseren Verständnis der eigenen Situation oder als relevante Forschung zu neuen Behandlungsansätzen.</p></section>
    <div class="panel"><h2>Was bedeutet „Gruppe A“ oder „Gruppe B“?</h2><p>Eine Gruppe enthält die vier bestplatzierten Paper eines Matching-Ansatzes für denselben Patienten und Stichtag. Gruppe A und Gruppe B stammen von zwei unterschiedlichen Ansätzen. Welcher Ansatz dahintersteht, bleibt verborgen, damit Sie die Ergebnisse unvoreingenommen bewerten können.</p><p class="small muted">Die Buchstaben können zwischen den Patienten unterschiedlich zugeordnet sein. Beide Gruppen können dasselbe Paper enthalten; dafür ist nur eine Bewertung pro Patient nötig.</p></div>
    <div class="panel"><h2>So gehen Sie vor</h2><div class="steps"><div class="step"><span class="step-number">Patientenstand</span><h3>Verlauf verstehen</h3><p class="small">Kurzprofil und farbige Zeitleiste lesen. Originalangaben lassen sich je Ereignis aufklappen.</p></div><div class="step"><span class="step-number">Ergebnisse A / B</span><h3>Paper bewerten</h3><p class="small">Je Gruppe vier Ergebnisse beurteilen. Optional können Sie eine Gesamtpräferenz angeben und die Paper per Drag-and-drop ordnen.</p></div><div class="step"><span class="step-number">Referenzprüfung</span><h3>Bewertungsgrundlage prüfen</h3><p class="small">Anschließend zusätzliche Referenz-Paper ohne vorgegebene Rangfolge prüfen und fehlende Themen benennen.</p></div></div><p class="callout">Taucht ein Paper mehrfach für denselben Patienten auf, wird Ihre Bewertung übernommen. Bewertungen für die zwei Patienten bleiben voneinander unabhängig.</p></div>
    <section class="panel"><h2>Einheitliche Bewertungsskala</h2>${scaleMarkup()}<p class="small">Ein Paper zu einem neuen Therapieansatz kann passend sein, wenn Erkrankung, Stadium und Behandlungssituation zum Patienten passen.</p></section>
    <section class="panel"><h2>Paper lesen</h2><p>Jedes Paper hat eine Kurzfassung mit Population, Fragestellung, Kernergebnissen und Grenzen. Über „Volltext (PDF) öffnen“ lässt sich eine mitgelieferte PDF in einem weiteren Browser-Tab öffnen. Bei zwei Papern steht ausschließlich eine Abstract-basierte Kurzfassung mit Quellenlink zur Verfügung.</p><p class="small muted">Bitte das ZIP zuerst vollständig entpacken und den Ordner „papers“ neben dieser HTML-Datei belassen. Nur dann funktionieren die lokalen PDF-Links auch ohne Server. Die Kurzfassungen nehmen Ihre Bewertung der medizinischen Passung nicht vorweg.</p></section>
    <section class="panel"><h2>Speichern & später fortsetzen</h2><p>Ihre Eingaben werden automatisch im selben Browser gespeichert, soweit der Browser dies für lokale Dateien erlaubt. Bewahren Sie zusätzlich eine JSON-Sicherung auf: Damit lässt sich der Stand auch in einem anderen Browser oder auf einem anderen Gerät wiederherstellen.</p><p class="small muted">Eine kopierte HTML-Datei enthält Ihre Antworten nicht. Zum Weitergeben der ausgefüllten Bewertung nutzen Sie JSON und/oder die PDF-Druckansicht. Die PDF dient zum Lesen, die JSON-Datei zum Weiterbearbeiten. In privaten Browserfenstern ist die automatische Speicherung nicht dauerhaft.</p><label class="field" for="reviewer">Name oder Kürzel (optional)</label><input id="reviewer" type="text" maxlength="200" autocomplete="off" data-scope="review" data-field="reviewer" value="${esc(review.reviewer)}"></section>
    <div class="actions spread"><span class="small muted">Sie können alle Eingaben später ändern.</span><button class="primary" data-action="page" data-page="prostate">Mit Fall 1 beginnen</button></div>`;
}
function factsMarkup(c) { return html`<dl class="facts"><div class="fact"><dt>Alter / Geschlecht</dt><dd>${esc(c.age)}</dd></div>${c.facts.map(([key, value]) => html`<div class="fact"><dt>${esc(key)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`; }
function compactCase(c) {
  return html`<div class="compact-case"><strong>${esc(c.age)} · Stand ${date(c.asOf)}</strong><p><strong>Im Fokus:</strong> ${esc(c.headline)}.</p></div>`;
}
function summaryMarkup(paper) {
  const summary = paper.summary;
  if (!summary) return html`<div class="paper-pending"><p>Zusammenfassung noch nicht verfügbar.</p></div>`;
  const basis = summary.basis === 'fulltext' ? t('Grundlage: bereitgestellter Volltext') : t('Grundlage: ausschließlich Abstract');
  return html`<section class="paper-summary" aria-label="Paper-Zusammenfassung"><div class="summary-meta"><span>${esc(summary.type)} · ${esc(summary.year)}</span><strong class="${summary.basis === 'abstract' ? 'abstract-basis' : ''}">${basis}</strong></div><dl>${[['Population', summary.population], [t('Fragestellung'), summary.question], [t('Kernergebnisse'), summary.findings], [t('Grenzen der Aussage'), summary.limitations]].map(([label, value]) => html`<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl></section>`;
}
function journeyCompanion(c) {
  return html`<aside class="journey-companion" aria-label="Patientenübersicht beim Lesen"><details ${companionOpen ? 'open' : ''}><summary>Patient im Blick · ${esc(c.age)}</summary><div class="companion-content"><div class="eyebrow">Stand ${date(c.asOf)}</div><h2>${esc(c.shortName)}</h2><p class="companion-focus">${esc(c.headline)}</p><dl class="companion-facts">${c.facts.filter(([label]) => ![t('Aktuelles Ereignis'), t('Empfohlener nächster Schritt'), t('Aktuelle Anpassung')].includes(label)).map(([label, value]) => html`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl><h3>Wichtigste Ereignisse</h3><ol class="mini-journey">${c.events.filter((e) => c.milestones[e.id]).map((e) => html`<li class="${e.current ? 'current' : ''}"><time>${date(e.date)}</time><span>${esc(c.milestones[e.id])}</span></li>`).join('')}</ol><details><summary>Aktueller Stand & Begleiterkrankungen</summary><p>${esc(c.current)}</p><p>${esc(c.context)}</p></details></div></details></aside>`;
}
function patientPage(c) {
  const tabs = { overview: t('Patientenverlauf'), A: t('Gruppe A'), B: t('Gruppe B'), compare: t('Gesamtvergleich (optional)'), reference: t('Referenzprüfung') };
  const r = review.cases[c.id];
  const locked = !canReviewReferences(c);
  return html`<div class="title-row"><h1>${esc(c.name)}</h1></div><div class="patient-meta">${esc(c.age)} · Bewertungsstichtag <strong>${date(c.asOf)}</strong> · <span data-case-progress="${c.id}"></span></div>
    <nav class="tabs" aria-label="Bewertungsschritte">${Object.entries(tabs).map(([id, label]) => html`<button data-action="tab" data-tab="${id}" class="${review.view.tab === id ? 'active' : ''}${id === 'reference' && locked ? ' locked' : ''}" ${id === 'reference' && locked ? 'aria-disabled="true"' : ''} ${review.view.tab === id ? 'aria-current="step"' : ''}>${label}${['A', 'B', 'reference'].includes(id) ? html` <span class="tab-count" data-tab-progress="${id}"></span>` : ''}</button>`).join('')}</nav>
    <div class="case-workspace"><div class="case-content">${review.view.tab === 'overview' ? overview(c) : review.view.tab === 'compare' ? comparison(c) : review.view.tab === 'reference' ? references(c) : groupPage(c, review.view.tab)}</div>${journeyCompanion(c)}</div>`;
}
function overview(c) {
  return html`<section class="panel"><div class="eyebrow">Patientenprofil am Stichtag</div><h2>${esc(c.headline)}</h2><p>${esc(c.summary)}</p>${factsMarkup(c)}<p class="context"><strong>Weitere relevante Vorgeschichte:</strong> ${esc(c.context)}</p><div class="case-focus"><strong>Aktueller Stand · ${date(c.asOf)}</strong><p>${esc(c.current)}</p></div><p class="small muted">Zusammenfassung aus der synthetischen Journey; noch nicht klinisch validiert. Spätere Ereignisse sind für dieses Review ausgeblendet.</p></section>
    <section class="panel"><div class="section-heading"><h2>Verlauf auf einen Blick</h2></div><div class="legend"><span>Diagnostik / Verlauf</span><span class="therapy">Therapie / Entscheidung</span><span class="current">Aktueller Fokus</span></div><div class="timeline">${c.events.map((e) => {
      const treatment = ['therapy_start', 'chemotherapy_cycle', 'tumor_board', 'therapy_change'].includes(e.type);
      return html`<article class="timeline-event ${e.highlighted ? 'highlight' : ''} ${treatment ? 'treatment' : ''} ${e.current ? 'current' : ''}"><div class="timeline-date">${date(e.date)}</div><div class="event-body"><span class="event-type">${e.current ? t('Bewertungszeitpunkt') : treatment ? t('Therapie / Entscheidung') : t('Diagnostik / Verlauf')}</span><h3>${esc(e.label)}</h3><details><summary>Medizinische Details anzeigen · ${esc(e.id)}</summary><dl class="parameters">${Object.entries(e.parameters).map(([key, value]) => html`<div><dt>${esc(t(paramLabels[key]) ?? key.replaceAll('_', ' '))}</dt><dd>${esc(valueText(value))}</dd></div>`).join('')}</dl></details></div></article>`;
    }).join('')}</div><p class="small muted">Ende des sichtbaren Verlaufs: ${date(c.asOf)}.</p></section>
    <section class="panel"><label class="field" for="journey-comment">Fehlt im Patientenprofil etwas oder ist eine Angabe unklar? (optional)</label><textarea id="journey-comment" data-scope="case" data-field="journeyComment" maxlength="12000">${esc(review.cases[c.id].journeyComment)}</textarea></section><div class="actions spread"><span class="small muted">Jetzt die beiden Ergebnisgruppen bewerten.</span><button class="primary" data-action="tab" data-tab="A">Gruppe A ansehen</button></div>`;
}
function paperCard(c, id, context, index) {
  const paper = localizedData().papers[id];
  const response = review.cases[c.id].papers[id];
  const token = `${c.id}-${context}-${index}`;
  const url = paperUrl(id);
  const repeated = context === 'reference' ? [...c.groups.A, ...c.groups.B].includes(id) : c.groups[context === 'A' ? 'B' : 'A'].includes(id);
  const elsewhere = context === 'reference' ? ['A', 'B'].filter((g) => c.groups[g].includes(id)).map((g) => t('Gruppe') + ' ' + g).join(' / ') : t('Gruppe') + ' ' + (context === 'A' ? 'B' : 'A');
  return html`<article class="paper-card" data-paper="${esc(id)}"><div class="paper-header"><span class="rank-badge">${context === 'reference' ? t('Referenz-Paper · ohne Rangfolge') : html`Gruppe ${context} · ursprünglicher Rang ${index + 1}`}</span>${repeated ? html`<span class="repeat-badge">Auch in ${elsewhere}. ${response.grade ? t('Bereits bewertet – keine erneute Bewertung nötig.') : t('Einmal bewerten genügt.')}</span>` : ''}</div><h3 class="paper-title">${esc(paper.title)}</h3><div class="paper-source"><span>${esc(id)}</span>${url ? html`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Abstract auf PubMed</a>` : ''}${paper.fullTextUrl ? html`<a href="${esc(paper.fullTextUrl)}" target="_blank" rel="noopener noreferrer">Volltext (PDF) öffnen</a>` : ''}</div>
    ${summaryMarkup(paper)}
    <fieldset><legend>Wie passend ist dieses Paper für den Patienten am Stichtag?</legend><div class="grade-options">${Object.entries(labels(gradeLabels)).map(([grade, label]) => html`<label class="grade-choice" for="${token}-grade-${grade}"><span class="choice-top"><input type="radio" id="${token}-grade-${grade}" name="${token}-grade" value="${grade}" data-scope="paper" data-field="grade"${checked(response.grade === grade)}>${grade === 'na' ? '—' : grade}</span><span>${label}</span></label>`).join('')}</div><button class="quiet small" style="margin-top:.6rem;padding:.3rem .6rem" data-action="clear-grade" data-id="${esc(id)}"${response.grade ? '' : ' hidden'}>Bewertung zurücknehmen</button></fieldset>
    <details><summary>Bewertungsskala nachlesen</summary>${scaleMarkup()}</details>
    <details class="paper-extra"${response.reasons.length || response.comment ? ' open' : ''}><summary>Begründung oder Kommentar ergänzen (optional)</summary><fieldset><legend>Was ist für Ihre Bewertung ausschlaggebend?</legend><div class="reason-options">${Object.entries(labels(reasonLabels)).map(([reason, label]) => html`<label class="check-choice"><input type="checkbox" value="${reason}" data-scope="paper" data-field="reasons"${checked(response.reasons.includes(reason))}>${label}</label>`).join('')}</div></fieldset>
    <label class="field" for="${token}-comment">Kommentar zum Paper (optional)</label><textarea id="${token}-comment" maxlength="12000" data-scope="paper" data-field="comment" placeholder="Zum Beispiel: entscheidender Bezug zum aktuellen Ereignis oder ein Grund gegen die Anzeige.">${esc(response.comment)}</textarea></details></article>`;
}
function groupPage(c, group) {
  return html`${compactCase(c)}<div class="section-heading"><h2>Ergebnisgruppe ${group}</h2><span class="tag">4 Paper</span></div><p class="muted">Die Paper stehen in der Reihenfolge des anonymisierten Matching-Ansatzes. Bitte bewerten Sie jedes Paper unabhängig. Eine eigene Rangfolge und eine Gesamtpräferenz sind anschließend optional möglich.</p>${c.groups[group].map((id, i) => paperCard(c, id, group, i)).join('')}<div class="actions spread"><button data-action="tab" data-tab="${group === 'A' ? 'overview' : 'A'}">${group === 'A' ? t('Zum Patientenverlauf') : t('Zur Gruppe A')}</button><button class="primary" data-action="tab" data-tab="${group === 'A' ? 'B' : 'compare'}">${group === 'A' ? t('Gruppe B ansehen') : t('Zum optionalen Gesamtvergleich')}</button></div>`;
}
function ranking(c, group) {
  const r = review.cases[c.id].rankings[group];
  return html`<section class="panel" data-group="${group}"><h3>Ihre Reihenfolge · Gruppe ${group}</h3><p class="${r.confirmed ? 'confirmed' : 'muted'}">${r.confirmed ? t('Eigene Reihenfolge festgelegt / bestätigt.') : t('Optional; aktuell wird die ursprüngliche Reihenfolge angezeigt.')}</p><ol class="ranking-list" data-ranking="${group}">${r.order.map((id, i) => html`<li class="ranking-item" data-drag-id="${esc(id)}" data-group="${group}"><button class="drag-handle" draggable="false" data-drag-handle="${esc(id)}" data-group="${group}" aria-label="${esc(localizedData().papers[id].title)} verschieben. Mit Alt und Pfeiltaste nach oben oder unten ordnen." title="Ziehen oder Alt + Pfeiltaste nach oben / unten">${icons.grip}<span class="drag-position">${i + 1}</span></button><div><p>${esc(localizedData().papers[id].title)}</p><p class="small muted">${esc(id)} · Bewertung: ${esc(labels(gradeLabels)[review.cases[c.id].papers[id].grade] ?? t('noch offen'))}</p></div></li>`).join('')}</ol><details class="keyboard-ranking"><summary>Ohne Ziehen ordnen</summary><p class="small muted">Am Ziehgriff funktionieren auch Alt + Pfeiltaste nach oben / unten.</p>${r.order.map((id, i) => html`<div class="keyboard-rank-row"><span>${i + 1}. ${esc(id)}</span><button data-action="move" data-group="${group}" data-id="${esc(id)}" data-offset="-1" ${i === 0 ? 'disabled' : ''} aria-label="${esc(localizedData().papers[id].title)} früher einordnen">Früher</button><button data-action="move" data-group="${group}" data-id="${esc(id)}" data-offset="1" ${i === 3 ? 'disabled' : ''} aria-label="${esc(localizedData().papers[id].title)} später einordnen">Später</button></div>`).join('')}</details><button data-action="confirm-ranking" data-group="${group}">${r.confirmed ? t('Diese Reihenfolge erneut bestätigen') : t('Ursprüngliche Reihenfolge übernehmen')}</button><label class="field" for="ranking-${group}">Begründung zur Reihenfolge (optional)</label><textarea id="ranking-${group}" data-scope="ranking" data-group="${group}" data-field="reason" maxlength="12000">${esc(r.reason)}</textarea></section>`;
}
function comparison(c) {
  const r = review.cases[c.id];
  const unanswered = [...new Set([...c.groups.A, ...c.groups.B])].filter((id) => !r.papers[id].grade).length;
  return html`${compactCase(c)}<h2>Gesamteindruck (optional)</h2><p>Welche Auswahl hilft dem Patienten insgesamt mehr, etwa durch Themenvielfalt oder weniger Wiederholungen?</p><div class="compare-grid">${['A', 'B'].map((g) => html`<section class="compare-list"><h3>Gruppe ${g}</h3><ol>${c.groups[g].map((id) => html`<li>${esc(localizedData().papers[id].title)}<span class="small muted">Ihre Bewertung: ${esc(labels(gradeLabels)[r.papers[id].grade] ?? t('noch offen'))}</span></li>`).join('')}</ol></section>`).join('')}</div>${unanswered ? html`<p class="callout">Für ${unanswered} unterschiedliche Paper aus den Ergebnisgruppen ist die Einzelbewertung noch offen. Sie können jederzeit zu den Gruppen zurückkehren.</p>` : ''}
    <section class="panel soft"><fieldset><legend>Welche Ergebnisgruppe ist insgesamt hilfreicher? (optional)</legend><div class="preference-options">${Object.entries(labels(preferences)).map(([value, label]) => html`<label><input type="radio" name="preference" value="${value}" data-scope="case" data-field="preference"${checked(r.preference === value)}>${label}</label>`).join('')}</div></fieldset><label class="field" for="preference-reason">Begründung zur Gesamtpräferenz (optional)</label><textarea id="preference-reason" maxlength="12000" data-scope="case" data-field="preferenceReason">${esc(r.preferenceReason)}</textarea></section>
    <details class="optional-ranking" data-ranking-details ${expandedRankings.has(c.id) || ['A','B'].some((g) => r.rankings[g].confirmed) ? 'open' : ''}><summary>Eigene Reihenfolge per Drag-and-drop festlegen (optional)</summary><p class="small muted">Am Griff ziehen und auf dem gewünschten Listenplatz ablegen. Es wird nur innerhalb derselben Gruppe sortiert. Bei gleicher Einzelnote können Sie hier eine feinere Präferenz ausdrücken; Gleichstände lassen sich in der Begründung vermerken.</p><div class="ranking-grid">${ranking(c, 'A')}${ranking(c, 'B')}</div></details>
    <div class="actions spread"><button data-action="tab" data-tab="B">Zur Gruppe B</button>${r.preference ? html`<button class="primary" data-action="tab" data-tab="reference">Referenz-Paper prüfen</button>` : html`<button class="primary" data-action="skip-compare">Ohne Gesamtvergleich zu Referenzen</button>`}</div><p class="small muted">Die Referenz-Paper folgen erst danach, damit sie Ihren Vergleich nicht beeinflussen.</p>`;
}
function references(c) {
  const r = review.cases[c.id];
  return html`${compactCase(c)}<h2>Passt die Referenzauswahl?</h2><p>Diese Paper wurden im bisherigen Benchmark hoch bewertet. Sie sind <strong>keine ärztlich bestätigte Musterlösung</strong>. Bitte prüfen Sie mit derselben Skala, ob sie für diesen Patienten geeignet sind. Die Darstellung enthält keine Rangfolge und zeigt die bisherigen Noten nicht.</p><p class="callout">Ihre bisherigen Einzelbewertungen werden übernommen. Falls Sie eine Bewertung hier ändern, gilt die Änderung auch für das identische Paper in Gruppe A oder B.</p>${c.references.map((id, i) => paperCard(c, id, 'reference', i)).join('')}
    <section class="panel"><label class="field" for="reference-comment">Sind diese Paper als Referenz für diesen Patienten geeignet? Was sollte korrigiert werden? (optional)</label><textarea id="reference-comment" data-scope="case" data-field="referenceComment" maxlength="12000">${esc(r.referenceComment)}</textarea><label class="field" for="missing-topics">Welche wichtigen Themen oder Quellen fehlen? (optional)</label><textarea id="missing-topics" data-scope="case" data-field="missingTopics" maxlength="12000">${esc(r.missingTopics)}</textarea></section><div class="actions spread"><button data-action="tab" data-tab="compare">Zurück zum Vergleich</button><button class="primary" data-action="page" data-page="${c.id === 'prostate' ? 'lung' : 'finish'}">${c.id === 'prostate' ? t('Weiter zu Fall 2') : t('Zum Abschluss')}</button></div>`;
}
function finish() {
  const p = completion(review, DATA);
  return html`<div class="hero"><h1>Abschluss</h1><p class="lead">Prüfen Sie offene Angaben und sichern Sie Ihre Antworten. Es wird nichts automatisch an das Projektteam übermittelt.</p></div><section class="panel"><h2>Bearbeitungsstand</h2><p><strong>${p.answered} von ${p.total}</strong> Paper bewertet.</p><progress value="${p.answered}" max="${p.total}" aria-label="Gesamtfortschritt"></progress><table class="summary-table"><thead><tr><th>Fall</th><th>Stand</th><th>Präferenz</th><th></th></tr></thead><tbody>${localizedData().cases.map((c) => html`<tr><td>${esc(c.shortName)}</td><td>${p.perCase[c.id].answered} / ${p.perCase[c.id].total}</td><td>${esc(labels(preferences)[review.cases[c.id].preference] ?? t('Optional nicht angegeben'))}</td><td><button data-action="page" data-page="${c.id}">Prüfen</button></td></tr>`).join('')}</tbody></table><p class="small muted">Auch ein unvollständiger Stand kann exportiert werden. Im PDF bleiben fehlende Bewertungen als „Noch offen“ sichtbar.</p></section>
    <section class="panel"><label class="field" for="final-reviewer">Name oder Kürzel (optional)</label><input id="final-reviewer" type="text" maxlength="200" data-scope="review" data-field="reviewer" value="${esc(review.reviewer)}"><label class="field" for="general-comment">Übergreifende Anmerkungen zum Matching oder Fragebogen (optional)</label><textarea id="general-comment" maxlength="12000" data-scope="review" data-field="generalComment">${esc(review.generalComment)}</textarea></section>
    <section class="panel soft"><h2>Ergebnisse an uns senden</h2><ol class="send-steps"><li>Auf „JSON exportieren“ klicken. Die Datei landet in Ihrem Download-Ordner und enthält alle Antworten und Kommentare.</li><li>Diese Datei per E-Mail an das Projektteam senden.<br><a href="mailto:oss-amos-proj3@lists.fau.de">oss-amos-proj3@lists.fau.de</a></li><li>Falls das nicht klappt: „PDF / Drucken“ wählen, im Druckdialog „Als PDF speichern“ und die PDF senden. Sie enthält ebenfalls alle Antworten.</li></ol><div class="actions">${toolsMarkup()}</div><p class="small muted" data-save-status></p></section>`;
}
function report() {
  const progress = completion(review, DATA);
  const line = (label, value) => html`<p><strong>${esc(label)}:</strong> <span class="report-text">${esc(value || t('Keine Angabe'))}</span></p>`;
  return html`<h1>Onkologische Relevanzprüfung</h1><p>Synthetische Fälle · Benchmark v1</p>${line('Reviewer', review.reviewer)}${line(t('Datensatz'), DATA.datasetId)}${line(t('Exportzeitpunkt'), new Date().toLocaleString(locale()))}<p>${progress.answered} von ${progress.total} Paper bewertet.</p>${line(t('Übergreifende Anmerkungen'), review.generalComment)}<h2>Bewertungsskala</h2><p>0 = unpassend; 1 = eingeschränkt relevant; 2 = relevanter Kontext; 3 = aktuell passend; nicht beurteilbar = keine ausreichende Grundlage.</p><p>Bewertet wird die Eignung zur Anzeige für den Patienten: Verständnis seiner Situation oder relevante Forschung zu neuen Behandlungsansätzen.</p>
    ${localizedData().cases.map((c) => { const r = review.cases[c.id]; const ids = [...new Set([...c.groups.A, ...c.groups.B, ...c.references])]; return html`<section class="report-case"><h1>${esc(c.name)}</h1><p>${esc(c.age)} · Stichtag ${date(c.asOf)}</p><h2>${esc(c.headline)}</h2><p>${esc(c.summary)}</p>${factsMarkup(c)}<p>${esc(c.current)}</p><p>${esc(c.context)}</p><h2>Verlauf bis zum Stichtag</h2><table class="report-table"><tbody>${c.events.map((e) => html`<tr><td>${date(e.date)}</td><td>${esc(e.label)}${e.current ? t(' (Bewertungszeitpunkt)') : ''}</td></tr>`).join('')}</tbody></table>${line(t('Kommentar zum Patientenprofil'), r.journeyComment)}
      <h2>Gruppenvergleich</h2>${line(t('Bevorzugte Gruppe'), labels(preferences)[r.preference] ?? (r.comparisonSkipped ? t('Optional übersprungen') : t('Optional nicht angegeben')))}${line(t('Begründung'), r.preferenceReason)}${['A', 'B'].map((g) => html`<h3>Gruppe ${g}</h3><p>Ursprüngliche Reihenfolge: ${c.groups[g].map(esc).join(' · ')}</p><p><strong>Eigene Reihenfolge: ${r.rankings[g].confirmed ? t('Bestätigt') : t('Optional nicht angegeben; ursprüngliche Reihenfolge angezeigt')}</strong></p><ol>${r.rankings[g].order.map((id) => html`<li>${esc(localizedData().papers[id].title)} (${esc(id)})</li>`).join('')}</ol>${line(t('Begründung zur Reihenfolge'), r.rankings[g].reason)}`).join('')}
      <h2>Referenzprüfung</h2><p>Referenzen ohne vorgegebene Rangfolge: ${c.references.map(esc).join(' · ')}</p>${line(t('Eignung der Referenzauswahl'), r.referenceComment)}${line(t('Fehlende Themen / Quellen'), r.missingTopics)}<h2>Einzelbewertungen</h2><p>Identische Paper werden pro Patient einmal aufgeführt. Die Herkunft und ursprünglichen Positionen sind angegeben.</p>${ids.map((id) => { const p = localizedData().papers[id]; const answer = r.papers[id]; const origins = ['A', 'B'].filter((g) => c.groups[g].includes(id)).map((g) => html`Gruppe ${g}, Rang ${c.groups[g].indexOf(id) + 1}`); if (c.references.includes(id)) origins.push(t('Referenzauswahl (ohne Rangfolge)')); return html`<article class="report-paper"><div class="report-title">${esc(p.title)}</div><p>${esc(id)} · ${origins.map(esc).join('; ')}</p>${paperUrl(id) ? html`<p>${esc(paperUrl(id))}</p>` : ''}${summaryMarkup(p)}<p><strong>Bewertung: ${answer.grade === '' ? t('Noch offen') : answer.grade === 'na' ? t('Nicht beurteilbar') : html`${answer.grade} – ${labels(gradeLabels)[answer.grade]}`}</strong></p>${line(t('Gründe'), answer.reasons.map((v) => labels(reasonLabels)[v]).join('; '))}${line(t('Kommentar'), answer.comment)}</article>`; }).join('')}</section>`; }).join('')}`;
}
function downloadReview() {
  save();
  const blob = new Blob([JSON.stringify(review, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url;
  link.download = `${review.language === 'en' ? 'oncology' : 'onkologie'}-review-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(t('JSON-Export gestartet. Die Datei enthält Ihren vollständigen Bearbeitungsstand.'));
}
app.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button || button.disabled) return;
  const action = button.dataset.action;
  const c = currentCase();
  if (action === 'language') return changeLanguage(button.dataset.language);
  if (action === 'export') return downloadReview();
  if (action === 'import') return document.getElementById('import-file').click();
  if (action === 'print') { save(); document.getElementById('print-report').innerHTML = report(); window.print(); return; }
  if (action === 'page') { remember(); review.view = { page: button.dataset.page, tab: lastTab[button.dataset.page] ?? 'overview' }; save(); render(true); }
  if (action === 'tab') {
    if (button.dataset.tab === 'reference' && !canReviewReferences(c)) toast(t('Die Referenz-Paper folgen nach dem Gesamtvergleich. Sie können ihn mit „Ohne Gesamtvergleich zu Referenzen“ überspringen.'));
    remember(); review.view.tab = button.dataset.tab; save(); render(true);
  }
  if (action === 'skip-compare') { review.cases[c.id].comparisonSkipped = true; remember(); review.view.tab = 'reference'; save(); render(true); }
  if (action === 'move') {
    movePaper(review, c.id, button.dataset.group, button.dataset.id, Number(button.dataset.offset));
    const scrollPosition = window.scrollY; save(); render(); window.scrollTo({ top: scrollPosition });
    const moved = [...app.querySelectorAll('button[data-action="move"]')].find((b) => b.dataset.id === button.dataset.id && b.dataset.group === button.dataset.group && b.dataset.offset === button.dataset.offset && !b.disabled);
    moved?.focus({ preventScroll: true });
  }
  if (action === 'confirm-ranking') { review.cases[c.id].rankings[button.dataset.group].confirmed = true; save(); const scrollPosition = window.scrollY; render(); window.scrollTo({ top: scrollPosition }); toast(t('Reihenfolge bestätigt.')); }
  if (action === 'clear-grade') { review.cases[c.id].papers[button.dataset.id].grade = ''; save(); const scrollPosition = window.scrollY; render(); window.scrollTo({ top: scrollPosition }); }
});
function finishReorder(group, id, targetId) {
  const c = currentCase();
  if (!c || !reorderPaper(review, c.id, group, id, targetId)) return;
  const position = window.scrollY;
  expandedRankings.add(c.id);
  save(); render(); window.scrollTo({ top: position });
  [...app.querySelectorAll('[data-drag-handle]')].find((el) => el.dataset.dragHandle === id && el.dataset.group === group)?.focus({ preventScroll: true });
  toast(html`Gruppe ${group}: neue Reihenfolge gespeichert.`);
}
function clearDrag() {
  app.querySelectorAll('.dragging,.drop-target').forEach((el) => el.classList.remove('dragging', 'drop-target'));
}
let pointerDrag = null;
function updateDropTarget() {
  if (!pointerDrag) return;
  const target = document.elementFromPoint(pointerDrag.x, pointerDrag.y)?.closest('[data-drag-id]');
  app.querySelectorAll('.drop-target').forEach((el) => el.classList.remove('drop-target'));
  pointerDrag.targetId = target?.dataset.group === pointerDrag.group ? target.dataset.dragId : null;
  if (pointerDrag.targetId && pointerDrag.targetId !== pointerDrag.id) target.classList.add('drop-target');
}
function scrollWhileDragging() {
  if (!pointerDrag) return;
  if (pointerDrag.y < 70) window.scrollBy(0, -12);
  else if (pointerDrag.y > window.innerHeight - 70) window.scrollBy(0, 12);
  updateDropTarget();
  pointerDrag.frame = requestAnimationFrame(scrollWhileDragging);
}
app.addEventListener('pointerdown', (event) => {
  const handle = event.target.closest('[data-drag-handle]');
  if (!handle || event.button !== 0) return;
  event.preventDefault();
  pointerDrag = { pointerId: event.pointerId, id: handle.dataset.dragHandle, group: handle.dataset.group, targetId: null, x: event.clientX, y: event.clientY, frame: null };
  handle.closest('[data-drag-id]').classList.add('dragging');
  handle.setPointerCapture(event.pointerId);
  pointerDrag.frame = requestAnimationFrame(scrollWhileDragging);
});
app.addEventListener('pointermove', (event) => {
  if (!pointerDrag || pointerDrag.pointerId !== event.pointerId) return;
  pointerDrag.x = event.clientX; pointerDrag.y = event.clientY;
  updateDropTarget();
});
app.addEventListener('pointerup', (event) => {
  if (!pointerDrag || pointerDrag.pointerId !== event.pointerId) return;
  const drag = pointerDrag; cancelAnimationFrame(drag.frame); pointerDrag = null; clearDrag();
  if (drag.targetId) finishReorder(drag.group, drag.id, drag.targetId);
});
app.addEventListener('pointercancel', () => { if (pointerDrag) cancelAnimationFrame(pointerDrag.frame); pointerDrag = null; clearDrag(); });
app.addEventListener('keydown', (event) => {
  const handle = event.target.closest('[data-drag-handle]');
  if (!handle || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const c = currentCase();
  if (!movePaper(review, c.id, handle.dataset.group, handle.dataset.dragHandle, event.key === 'ArrowUp' ? -1 : 1)) return;
  const group = handle.dataset.group, id = handle.dataset.dragHandle, position = window.scrollY;
  expandedRankings.add(c.id); save(); render(); window.scrollTo({ top: position });
  [...app.querySelectorAll('[data-drag-handle]')].find((el) => el.dataset.dragHandle === id && el.dataset.group === group)?.focus({ preventScroll: true });
  toast('Neue Reihenfolge gespeichert.');
});
app.addEventListener('toggle', (event) => {
  if (event.target.matches('.journey-companion > details')) companionOpen = event.target.open;
  if (!event.target.matches('[data-ranking-details]')) return;
  const c = currentCase();
  if (c) event.target.open ? expandedRankings.add(c.id) : expandedRankings.delete(c.id);
}, true);
function recordInput(event) {
  const input = event.target;
  const scope = input.dataset.scope;
  if (!scope) return;
  if ((input.type === 'checkbox' || input.type === 'radio') && event.type !== 'change') return;
  if (input.type !== 'checkbox' && input.type !== 'radio' && event.type !== 'input') return;
  const field = input.dataset.field;
  const c = currentCase();
  if (scope === 'review') review[field] = input.value;
  if (scope === 'case') review.cases[c.id][field] = input.value;
  if (scope === 'ranking') review.cases[c.id].rankings[input.dataset.group][field] = input.value;
  if (scope === 'paper') {
    const id = input.closest('[data-paper]').dataset.paper;
    const p = review.cases[c.id].papers[id];
    if (field === 'reasons') p.reasons = input.checked ? [...new Set([...p.reasons, input.value])] : p.reasons.filter((r) => r !== input.value);
    else p[field] = input.value;
    if (field === 'grade') input.closest('[data-paper]').querySelector('[data-action="clear-grade"]').hidden = false;
  }
  save();
  if (field === 'preference') { const position = window.scrollY; render(); window.scrollTo({ top: position }); app.querySelector('input[name="preference"]:checked')?.focus({ preventScroll: true }); }
}
app.addEventListener('input', recordInput);
app.addEventListener('change', recordInput);
document.getElementById('import-file').addEventListener('change', async (event) => {
  const file = event.target.files[0]; event.target.value = '';
  if (!file) return;
  try {
    if (file.size > 2_000_000) throw new Error(t('Die Datei ist zu groß (maximal 2 MB).'));
    importCandidate = validateReview(JSON.parse(await file.text()), DATA);
    document.getElementById('import-dialog').showModal();
  } catch (error) { importCandidate = null; toast('Import nicht übernommen: ' + (error instanceof SyntaxError ? t('Keine gültige JSON-Datei.') : error.message)); }
});
document.getElementById('import-backup').addEventListener('click', downloadReview);
document.getElementById('import-cancel').addEventListener('click', () => { importCandidate = null; document.getElementById('import-dialog').close(); });
document.getElementById('import-confirm').addEventListener('click', () => {
  if (!importCandidate) return;
  review = importCandidate; importCandidate = null;
  document.getElementById('import-dialog').close(); save(); render(true); toast(t('Bearbeitungsstand importiert.'));
});
window.addEventListener('beforeprint', () => { document.getElementById('print-report').innerHTML = report(); });
window.addEventListener('storage', (event) => {
  if (event.key === storageKey || event.key === null) { storageBlocked = true; saveMessage = 'Der Browserstand wurde in einem anderen Fenster geändert. Bitte diesen Stand als JSON sichern und die Seite neu laden, um Konflikte zu vermeiden.'; updateStatus(); }
});
render();
