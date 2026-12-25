const D = globalThis.Dueto;
const $ = (id) => document.getElementById(id);

const SAMPLES = {
  en: 'I was a government major',
  es: 'Estudiaba ciencias políticas',
  pt: 'Eu estudava ciência política',
  fr: "J'étudiais les sciences politiques",
  de: 'Ich habe Politik studiert',
  it: 'Studiavo scienze politiche',
  pl: 'Studiowałem nauki polityczne',
};

let settings = { ...D.DEFAULT_SETTINGS };
const orderButtons = [...document.querySelectorAll('.segmented button')];
const preview = document.querySelector('.preview');

for (const id of ['learnLang', 'nativeLang']) {
  for (const lang of D.languages) $(id).append(new Option(lang.name, lang.code));
}

function sample(code) {
  return SAMPLES[code] || `Subtítulo en ${D.langName(code).toLowerCase()}`;
}

function render() {
  $('enabled').checked = settings.enabled;
  $('learnLang').value = settings.learnLang;
  $('nativeLang').value = settings.nativeLang;
  $('translation').value = settings.translation;
  $('fontScale').value = settings.fontScale;
  $('fontScaleOut').textContent = `${Math.round(settings.fontScale * 100)}%`;
  $('bottom').value = settings.bottom;
  $('bottomOut').textContent = `${settings.bottom}%`;

  for (const button of orderButtons) {
    const role = button.dataset.first;
    button.textContent = D.langName(role === 'learn' ? settings.learnLang : settings.nativeLang);
    button.setAttribute('aria-checked', String(role === settings.first));
  }
  preview.querySelector('[data-role="learn"]').textContent = sample(settings.learnLang);
  preview.querySelector('[data-role="native"]').textContent = sample(settings.nativeLang);
  preview.classList.toggle('native-first', settings.first === 'native');
  preview.classList.toggle('hide-native', !settings.showNative);
}

function save(patch) {
  Object.assign(settings, patch);
  render();
  chrome.storage.sync.set(patch);
}

$('enabled').addEventListener('change', (e) => save({ enabled: e.target.checked }));
$('learnLang').addEventListener('change', (e) => save({ learnLang: e.target.value }));
$('nativeLang').addEventListener('change', (e) => save({ nativeLang: e.target.value }));
$('translation').addEventListener('change', (e) => save({ translation: e.target.value }));
$('fontScale').addEventListener('input', (e) => save({ fontScale: Number(e.target.value) }));
$('bottom').addEventListener('input', (e) => save({ bottom: Number(e.target.value) }));
for (const button of orderButtons) {
  button.addEventListener('click', () => save({ first: button.dataset.first, showNative: true }));
}

// ------------------------------------------------- estado de la pestaña

function line(...parts) {
  const div = document.createElement('div');
  for (const part of parts) {
    if (typeof part === 'string') div.append(part);
    else {
      const node = document.createElement(part.tag);
      node.textContent = part.text;
      if (part.className) node.className = part.className;
      div.append(node);
    }
  }
  return div;
}

async function refreshStatus() {
  const box = $('status');
  let status = null;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id != null) status = await chrome.tabs.sendMessage(tab.id, { type: 'status' });
  } catch {
    status = null;
  }

  if (!status) {
    box.replaceChildren(line('Abrí un video de YouTube, Netflix o Prime Video.'));
    return;
  }
  const name = { tag: 'strong', text: status.platform };
  if (!status.enabled) box.replaceChildren(line(name, ': Dueto está apagado.'));
  else if (!status.hasVideo) box.replaceChildren(line(name, ': abrí un video.'));
  else if (status.error) box.replaceChildren(line(name), line({ tag: 'span', text: status.error, className: 'error' }));
  else if (!status.tracks) box.replaceChildren(line(name, ': esperando los subtítulos del video…'));
  else if (!status.loaded) box.replaceChildren(line(name, ': cargando subtítulos…'));
  else {
    box.replaceChildren(
      line(name, ` · ${status.tracks.length} pistas disponibles`),
      line('Mostrando: ', { tag: 'strong', text: status.learn }, status.native ? ` + ${status.native}` : ''),
    );
  }
}

// ------------------------------------------------- palabras guardadas

let words = [];
let wordsOpen = false;
let wordsLang = ''; // '' = todos los idiomas
let removed = null; // última palabra borrada, para poder deshacer
let noticeTimer = 0;

const primary = (code) => String(code || '').split('-')[0];
const visibleWords = () => words.filter((w) => !wordsLang || primary(w.lang) === wordsLang);

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

function notice(text, { undo = false } = {}) {
  const box = $('notice');
  box.firstElementChild.textContent = text;
  $('undo').hidden = !undo;
  box.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    box.hidden = true;
    removed = null;
  }, undo ? 7000 : 3000);
}

function wordRow(w) {
  const head = el('div', 'word-head', el('strong', '', w.word), el('span', 'translation', w.translation));
  const remove = el('button', 'remove', '×');
  remove.type = 'button';
  remove.title = `Borrar "${w.word}"`;
  remove.setAttribute('aria-label', remove.title);
  remove.addEventListener('click', async () => {
    await chrome.storage.local.remove(w.key);
    removed = w;
    notice(`Borraste "${w.word}".`, { undo: true });
  });
  head.append(remove);

  const row = el('li', '', head);
  if (w.phrase) {
    const parts = D.words.splitPhrase(w.phrase, w.word);
    row.append(parts ? el('p', 'phrase', parts[0], el('b', '', parts[1]), parts[2]) : el('p', 'phrase', w.phrase));
  }
  if (w.phraseTranslation) row.append(el('p', 'phrase', w.phraseTranslation));
  if (D.words.isWebUrl(w.url)) {
    const link = el('a', '', D.words.sourceLabel(w));
    link.href = w.url;
    link.target = '_blank';
    link.rel = 'noreferrer';
    row.append(link);
  }
  return row;
}

function renderWords() {
  const langs = [...new Set(words.map((w) => primary(w.lang)))];
  if (!langs.includes(wordsLang)) wordsLang = '';
  $('wordsLang').replaceChildren(new Option('Todos', ''), ...langs.map((code) => new Option(D.langName(code), code)));
  $('wordsLang').value = wordsLang;
  $('wordsLang').hidden = langs.length < 2;

  $('viewToggle').textContent = wordsOpen ? 'Ajustes' : `Palabras${words.length ? ` (${words.length})` : ''}`;
  $('viewToggle').setAttribute('aria-expanded', String(wordsOpen));
  $('wordsView').hidden = !wordsOpen;
  $('settingsView').hidden = wordsOpen;
  $('wordsEmpty').hidden = words.length > 0;
  $('wordsActions').hidden = words.length === 0;
  $('wordsList').replaceChildren(...visibleWords().map(wordRow));
}

async function loadWords() {
  words = D.words.fromStorage(await chrome.storage.local.get(null));
  renderWords();
}

$('viewToggle').addEventListener('click', () => {
  wordsOpen = !wordsOpen;
  renderWords();
});
$('wordsLang').addEventListener('change', (e) => {
  wordsLang = e.target.value;
  renderWords();
});
$('undo').addEventListener('click', async () => {
  if (!removed) return;
  const { key, ...word } = removed;
  removed = null;
  $('notice').hidden = true;
  await chrome.storage.local.set({ [key]: word });
});
$('exportAnki').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([D.words.toAnki(visibleWords())], { type: 'text/plain;charset=utf-8' }));
  const link = el('a');
  link.href = url;
  link.download = `dueto-${wordsLang || 'palabras'}.txt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  notice('Archivo descargado. En Anki: Archivo > Importar.');
});
$('copyWords').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(D.words.toText(visibleWords()));
    notice('Lista copiada.');
  } catch {
    notice('No se pudo copiar la lista.');
  }
});

chrome.storage.sync.get(D.DEFAULT_SETTINGS).then((stored) => {
  settings = { ...D.DEFAULT_SETTINGS, ...stored };
  render();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local') loadWords();
  if (area !== 'sync') return;
  for (const [key, { newValue }] of Object.entries(changes)) {
    if (key in D.DEFAULT_SETTINGS) settings[key] = newValue ?? D.DEFAULT_SETTINGS[key];
  }
  render();
});

render();
renderWords();
loadWords();
refreshStatus();
setInterval(refreshStatus, 1000);
