const test = require('node:test');
const assert = require('node:assert/strict');
const words = require('../shared/words.js');

const entry = {
  word: 'dzisiaj',
  lang: 'pl',
  translation: 'Hoy',
  to: 'es',
  phrase: 'Dlatego dzisiaj będę do Was przemawiał.',
  phraseTranslation: 'Así que hoy les voy a hablar.',
  url: 'https://www.youtube.com/watch?v=abc&t=13s',
  timed: true,
  time: 13.9,
  platform: 'YouTube',
  savedAt: 1,
};

test('la misma palabra con mayúscula o en otra variante del idioma comparte clave', () => {
  assert.equal(words.keyOf('Dzisiaj', 'pl'), words.keyOf('dzisiaj', 'pl-PL'));
  assert.notEqual(words.keyOf('no', 'es'), words.keyOf('no', 'en'));
  // "ż" en un solo carácter o como z + punto combinado.
  assert.equal(words.keyOf('\u017Ce', 'pl'), words.keyOf('z\u0307e', 'pl'));
});

test('del almacenamiento salen solo las palabras, de la más nueva a la más vieja', () => {
  const list = words.fromStorage({
    'word:pl|a': { word: 'a', savedAt: 1 },
    otra: { word: 'x' },
    'word:pl|rota': null,
    'word:pl|b': { word: 'b', savedAt: 5 },
  });
  assert.deepEqual(list.map((w) => [w.key, w.word]), [
    ['word:pl|b', 'b'],
    ['word:pl|a', 'a'],
  ]);
});

test('la palabra se busca suelta en la frase, también con letras que no son ASCII', () => {
  assert.deepEqual(words.splitPhrase('The other one, the end', 'the'), ['', 'The', ' other one, the end']);
  assert.deepEqual(words.splitPhrase('żeby że', 'że'), ['żeby ', 'że', '']);
  assert.equal(words.splitPhrase('another', 'other'), null);
  assert.deepEqual(words.splitPhrase("I don't know", "don't"), ['I ', "don't", ' know']);
});

test('el archivo para Anki lleva encabezado, tres columnas y el link al momento del video', () => {
  const [sep, html, tags, row, last] = words.toAnki([entry]).split('\n');
  assert.deepEqual([sep, html, tags], ['#separator:tab', '#html:true', '#tags column:3']);
  assert.equal(last, '');
  const [front, back, tag] = row.split('\t');
  assert.equal(front, '<b>dzisiaj</b><br><br>Dlatego <b>dzisiaj</b> będę do Was przemawiał.');
  assert.equal(
    back,
    '<b>Hoy</b><br><br>Así que hoy les voy a hablar.<br><br><a href="https://www.youtube.com/watch?v=abc&amp;t=13s">YouTube 0:13</a>',
  );
  assert.equal(tag, 'dueto dueto::pl');
});

test('tabs, saltos y HTML de los subtítulos no rompen el archivo para Anki', () => {
  const text = words.toAnki([
    { word: 'x', lang: 'en', translation: 'a\tb', phrase: '<img src=y>\nx & z', phraseTranslation: '', url: 'javascript:alert(1)' },
  ]);
  const rows = text.trimEnd().split('\n').slice(3);
  assert.equal(rows.length, 1);
  const cols = rows[0].split('\t');
  assert.equal(cols.length, 3);
  assert.equal(cols[0], '<b>x</b><br><br>&lt;img src=y&gt; <b>x</b> &amp; z');
  assert.equal(cols[1], '<b>a b</b>');
});

test('la lista para copiar y los tiempos', () => {
  assert.equal(words.toText([entry, { word: 'tak', translation: 'sí' }]), 'dzisiaj - Hoy\ntak - sí');
  assert.equal(words.clock(3725.8), '1:02:05');
  assert.equal(words.clock(9), '0:09');
  assert.equal(words.sourceLabel({ platform: 'Prime Video', timed: false, time: 50 }), 'Prime Video');
});
