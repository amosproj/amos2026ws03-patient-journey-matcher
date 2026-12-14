// Only authored literals are translated. Interpolated answers are never translated.
const messagePattern = new RegExp(Object.keys(EN.messages).sort((a, b) => b.length - a.length)
  .map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gu');
function t(text) {
  return review.language === 'en' && typeof text === 'string' ? text.replace(messagePattern, (key) => EN.messages[key]) : text;
}
function html(strings, ...values) {
  return strings.reduce((result, part, index) => result + t(part) + (index < values.length ? values[index] : ''), '');
}
function labels(values) { return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, t(value)])); }
function localizedData() { return review.language === 'en' ? EN.data : DATA; }
function locale() { return review.language === 'en' ? 'en-GB' : 'de-DE'; }
function updateDocumentLanguage() {
  document.documentElement.lang = review.language;
  document.title = t('Onkologische Relevanzprüfung');
  const contents = {
    '.skip-link': 'Zum Inhalt', '#import-title': 'Bearbeitungsstand übernehmen?',
    '#import-dialog p': 'Der aktuelle Stand wird durch die ausgewählte Datei ersetzt. Sie können vorher eine Sicherung exportieren.',
    '#import-backup': 'Aktuellen Stand exportieren', '#import-cancel': 'Abbrechen', '#import-confirm': 'Datei übernehmen',
  };
  for (const [selector, text] of Object.entries(contents)) document.querySelector(selector).textContent = t(text);
}
function changeLanguage(language) {
  if (!['de', 'en'].includes(language) || review.language === language) return;
  const position = window.scrollY;
  review.language = language;
  document.getElementById('toast').classList.remove('visible');
  save(); render(); window.scrollTo({ top: position });
  app.querySelector(`[data-action="language"][data-language="${language}"]`)?.focus({ preventScroll: true });
}
