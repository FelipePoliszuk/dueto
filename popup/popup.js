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

chrome.storage.sync.get(D.DEFAULT_SETTINGS).then((stored) => {
  settings = { ...D.DEFAULT_SETTINGS, ...stored };
  render();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  for (const [key, { newValue }] of Object.entries(changes)) {
    if (key in D.DEFAULT_SETTINGS) settings[key] = newValue ?? D.DEFAULT_SETTINGS[key];
  }
  render();
});

render();
refreshStatus();
setInterval(refreshStatus, 1000);
