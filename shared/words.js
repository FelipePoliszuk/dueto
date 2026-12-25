// Palabras guardadas: cómo se identifican, cómo se guardan y cómo se exportan.
// Lo usan el content script y el popup. Cada palabra va en su propia clave de
// chrome.storage.local, así dos pestañas pueden guardar a la vez sin pisarse.
(function (root) {
  const PREFIX = 'word:';

  const primary = (code) => String(code || '').toLowerCase().split('-')[0];

  // "Dzisiaj" y "dzisiaj" son la misma palabra; la misma palabra en dos idiomas, no.
  function keyOf(word, lang) {
    return `${PREFIX}${primary(lang)}|${String(word).normalize('NFC').toLowerCase()}`;
  }

  // De un volcado de chrome.storage.local, las palabras de la más nueva a la más vieja.
  function fromStorage(items) {
    return Object.entries(items || {})
      .filter(([key, value]) => key.startsWith(PREFIX) && value && typeof value.word === 'string')
      .map(([key, value]) => ({ ...value, key }))
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  }

  // Parte la frase en [antes, palabra, después] para poder resaltar la palabra.
  // Devuelve null si la palabra no aparece suelta en la frase.
  function splitPhrase(phrase, word) {
    const text = String(phrase || '');
    const escaped = String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`, 'iu').exec(text);
    return m ? [text.slice(0, m.index), m[0], text.slice(m.index + m[0].length)] : null;
  }

  function clock(seconds) {
    const s = Math.max(0, Math.floor(seconds || 0));
    const h = Math.floor(s / 3600);
    const mm = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
  }

  const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html = (s) => escapeHtml(oneLine(s));

  const isWebUrl = (url) => /^https:\/\//.test(url || '');

  // Archivo de texto que Anki importa sin configurar nada: las líneas con #
  // le dicen el separador, que hay HTML y en qué columna van las etiquetas.
  function toAnki(words) {
    const rows = words.map((w) => {
      const [before, word, after] = (splitPhrase(oneLine(w.phrase), w.word) || [oneLine(w.phrase), '', '']).map(escapeHtml);
      const phrase = before + (word && `<b>${word}</b>`) + after;
      const front = [`<b>${html(w.word)}</b>`, phrase].filter(Boolean).join('<br><br>');
      const link = isWebUrl(w.url) ? `<a href="${html(w.url)}">${html(sourceLabel(w))}</a>` : '';
      const back = [`<b>${html(w.translation)}</b>`, html(w.phraseTranslation), link].filter(Boolean).join('<br><br>');
      return [front, back, `dueto dueto::${primary(w.lang)}`].join('\t');
    });
    return ['#separator:tab', '#html:true', '#tags column:3', ...rows].join('\n') + '\n';
  }

  function toText(words) {
    return words.map((w) => `${oneLine(w.word)} - ${oneLine(w.translation)}`).join('\n');
  }

  function sourceLabel(w) {
    return w.timed ? `${w.platform} ${clock(w.time)}` : w.platform || 'Video';
  }

  const api = { PREFIX, keyOf, fromStorage, splitPhrase, clock, toAnki, toText, sourceLabel, isWebUrl };

  root.Dueto = root.Dueto || {};
  root.Dueto.words = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
