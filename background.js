// Service worker: hace los pedidos al traductor. Desde acá no hay problemas de
// CORS porque la extensión tiene permiso sobre translate.googleapis.com.

const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
const MAX_CACHE = 5000;
const cache = new Map();

function remember(key, value) {
  cache.set(key, value);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
}

async function google(text, from, to, extraDt = []) {
  const params = new URLSearchParams({ client: 'gtx', sl: from || 'auto', tl: to, dj: '1' });
  for (const dt of ['t', ...extraDt]) params.append('dt', dt);
  let res;
  try {
    res = await fetch(`${ENDPOINT}?${params}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams({ q: text }),
    });
  } catch {
    // El mensaje del navegador ("Failed to fetch") no le dice nada a nadie.
    throw new Error('no hay conexión con el traductor');
  }
  if (!res.ok) throw new Error(res.status === 429 ? 'demasiados pedidos, probá en un rato' : `el traductor respondió ${res.status}`);
  return res.json();
}

const joinSentences = (data) => (data.sentences || []).map((s) => s.trans || '').join('');

// Traduce varias frases en un solo pedido, separadas por saltos de línea. Si
// el traductor junta o parte líneas y la cantidad no coincide, se traducen de
// a una.
async function translateBatch(texts, from, to) {
  const results = new Array(texts.length);
  const missing = [];
  texts.forEach((text, i) => {
    const key = `${from}|${to}|${text}`;
    if (cache.has(key)) results[i] = cache.get(key);
    else missing.push(i);
  });
  if (!missing.length) return results;

  const joined = missing.map((i) => texts[i].replace(/\s*\n\s*/g, ' ')).join('\n');
  const lines = joinSentences(await google(joined, from, to)).split('\n');
  if (lines.length === missing.length) {
    missing.forEach((i, n) => {
      results[i] = lines[n].trim();
      remember(`${from}|${to}|${texts[i]}`, results[i]);
    });
    return results;
  }

  for (const i of missing) {
    results[i] = joinSentences(await google(texts[i], from, to)).trim();
    remember(`${from}|${to}|${texts[i]}`, results[i]);
  }
  return results;
}

async function lookupWord(word, from, to) {
  const key = `word|${from}|${to}|${word.toLowerCase()}`;
  if (cache.has(key)) return cache.get(key);
  const data = await google(word, from, to, ['bd']);
  const translation = joinSentences(data).trim();
  const dict = (data.dict || [])
    .slice(0, 4)
    .map((d) => ({ pos: d.pos || '', terms: (d.terms || []).slice(0, 6) }))
    // Una entrada que solo repite la traducción principal no suma nada.
    .filter((d) => d.terms.length && !(d.terms.length === 1 && d.terms[0].toLowerCase() === translation.toLowerCase()));
  const result = { translation, dict };
  remember(key, result);
  return result;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  let work = null;
  if (msg?.type === 'translate') work = translateBatch(msg.texts || [], msg.from, msg.to).then((results) => ({ results }));
  else if (msg?.type === 'lookup') work = lookupWord(String(msg.word || ''), msg.from, msg.to);
  if (!work) return false;
  work.then(
    (data) => sendResponse({ ok: true, ...data }),
    (err) => sendResponse({ ok: false, error: String(err?.message || err) }),
  );
  return true;
});
