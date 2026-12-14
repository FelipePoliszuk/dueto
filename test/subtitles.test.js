const test = require('node:test');
const assert = require('node:assert/strict');
const subs = require('../content/subtitles.js');

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);

test('json3 de YouTube con subtítulos hechos a mano', () => {
  const data = {
    wireMagic: 'pb3',
    events: [
      { tStartMs: 0, dDurationMs: 7000, id: 1 },
      { tStartMs: 12645, dDurationMs: 1370, segs: [{ utf8: 'So in college,' }] },
      { tStartMs: 15349, dDurationMs: 1564, segs: [{ utf8: 'I was a government major,' }] },
      { tStartMs: 16937, dDurationMs: 2462, segs: [{ utf8: 'which means I had to write\na lot of papers.' }] },
    ],
  };
  const cues = subs.parseJson3(JSON.stringify(data));
  assert.equal(cues.length, 3);
  near(cues[0].start, 12.645);
  near(cues[0].end, 14.015);
  assert.equal(cues[2].text, 'which means I had to write\na lot of papers.');
});

test('json3 automático: cada línea dura hasta la siguiente y se ignoran los saltos sueltos', () => {
  const data = {
    events: [
      { tStartMs: 12559, dDurationMs: 4480, wWinId: 1, segs: [{ utf8: 'so' }, { utf8: ' in', tOffsetMs: 400 }] },
      { tStartMs: 14350, dDurationMs: 2689, wWinId: 1, aAppend: 1, segs: [{ utf8: '\n' }] },
      { tStartMs: 14360, dDurationMs: 5280, wWinId: 1, segs: [{ utf8: 'college' }, { utf8: ' I was', tOffsetMs: 300 }] },
    ],
  };
  const cues = subs.parseJson3(data);
  assert.deepEqual(
    cues.map((c) => c.text),
    ['so in', 'college I was'],
  );
  near(cues[0].end, 14.36);
  near(cues[1].end, 19.64);
});

test('WebVTT de Netflix con posiciones, etiquetas y entidades', () => {
  const vtt = [
    'WEBVTT',
    '',
    'NOTE Netflix',
    '',
    '1',
    '00:00:01.000 --> 00:00:03.500 position:50.00%,middle align:middle size:80.00% line:84.67%',
    '<c.bg_transparent>&lrm;Hello &amp; welcome</c.bg_transparent>',
    '<i>to the show</i>',
    '',
    '2',
    '01:02:03.250 --> 01:02:04.000',
    'Bye',
  ].join('\r\n');
  const cues = subs.parseVtt(vtt);
  assert.equal(cues.length, 2);
  near(cues[0].start, 1);
  near(cues[0].end, 3.5);
  assert.equal(cues[0].text, 'Hello & welcome\nto the show');
  near(cues[1].start, 3723.25);
});

test('SRT con comas en los tiempos', () => {
  const srt = '1\n00:00:01,500 --> 00:00:02,750\nHola\n\n2\n00:00:03,000 --> 00:00:04,000\nChau\n';
  const cues = subs.parseSubtitles(srt);
  assert.equal(cues.length, 2);
  near(cues[0].start, 1.5);
  assert.equal(cues[1].text, 'Chau');
});

test('DFXP de Netflix con ticks, spans y saltos', () => {
  const ttml = `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ttp:tickRate="10000000">
  <body><div>
    <p begin="12345670000t" end="12375670000t" region="region_00">
      <span style="style_0">Where are</span><br/><span style="style_1">you going?</span>
    </p>
    <p begin="12400000000t" end="12420000000t">Tom &amp; Jerry&#39;s</p>
  </div></body>
</tt>`;
  const cues = subs.parseTtml(ttml);
  assert.equal(cues.length, 2);
  near(cues[0].start, 1234.567);
  near(cues[0].end, 1237.567);
  assert.equal(cues[0].text, 'Where are\nyou going?');
  assert.equal(cues[1].text, "Tom & Jerry's");
});

test('TTML de Prime Video con prefijo tt: y tiempos de reloj', () => {
  const ttml = `<?xml version="1.0" encoding="UTF-8"?>
<tt:tt xmlns:tt="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling">
  <tt:body><tt:div>
    <tt:p begin="00:00:05.005" end="00:00:07.007"><tt:span tts:fontStyle="italic">Hola,</tt:span><tt:br/>¿qué tal?</tt:p>
    <tt:p begin="00:01:00.000" dur="2s">Bien</tt:p>
  </tt:div></tt:body>
</tt:tt>`;
  const cues = subs.parseSubtitles(ttml, 'ttml');
  assert.equal(cues.length, 2);
  near(cues[0].start, 5.005);
  assert.equal(cues[0].text, 'Hola,\n¿qué tal?');
  near(cues[1].end, 62);
});

test('TTML con cuadros y tiempos en los span', () => {
  const ttml = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ttp:frameRate="25">
  <body><div>
    <p><span begin="00:00:01:05" end="00:00:02:00">Uno</span></p>
    <p begin="00:00:03:00" end="00:00:04:12">Dos</p>
  </div></body></tt>`;
  const cues = subs.parseTtml(ttml);
  assert.equal(cues.length, 2);
  near(cues[0].start, 1.2);
  near(cues[1].end, 4.48);
});

test('las cues simultáneas se juntan y las repetidas seguidas se unen', () => {
  const vtt = [
    'WEBVTT',
    '',
    '00:00:01.000 --> 00:00:02.000',
    '- ¿Vienes?',
    '',
    '00:00:01.000 --> 00:00:02.000',
    '- Sí.',
    '',
    '00:00:02.000 --> 00:00:03.000',
    '- Sí.',
    '',
    '00:00:03.020 --> 00:00:04.000',
    '- Sí.',
  ].join('\n');
  const cues = subs.parseVtt(vtt);
  assert.deepEqual(
    cues.map((c) => [c.start, c.end, c.text]),
    [
      [1, 2, '- ¿Vienes?\n- Sí.'],
      [2, 4, '- Sí.'],
    ],
  );
});

test('búsqueda de la cue activa', () => {
  const cues = [
    { start: 1, end: 3, text: 'a' },
    { start: 2, end: 5, text: 'b' },
    { start: 6, end: 7, text: 'c' },
  ];
  assert.equal(subs.lastStartedIndex(cues, 0.5), -1);
  assert.equal(subs.lastStartedIndex(cues, 2.5), 1);
  assert.deepEqual(subs.activeIndices(cues, 2.5), [0, 1]);
  assert.deepEqual(subs.activeIndices(cues, 5.5), []);
  assert.deepEqual(subs.activeIndices(cues, 6), [2]);
});

test('formato desconocido', () => {
  assert.throws(() => subs.parseSubtitles('hola'), /desconocido/);
});

// Muestra real de subtítulos automáticos de YouTube: renglones de unas siete
// palabras que cortan las oraciones por la mitad, con el tiempo de cada palabra.
const automatic = require('./youtube-automatico.json');

test('los subtítulos automáticos se vuelven a cortar por oraciones con el tiempo de cada palabra', () => {
  const cues = subs.resegment(subs.parseJson3(automatic));
  const texts = cues.map((c) => c.text);
  assert.ok(texts.includes('the only way to improve is to listen.'));
  const today = cues.find((c) => c.text === 'So today I am going to speak at you for 45 minutes.');
  assert.ok(today, texts.join(' | '));
  near(today.start, 13.9); // "So" está 1 s después del inicio del renglón de las 12.9 s
  for (const c of cues) assert.ok(c.text.length <= 70, c.text);
  for (let i = 0; i < cues.length - 1; i++) assert.ok(cues[i].end <= cues[i + 1].start + 1e-9);
});

test('una cue de cuatro renglones se parte en oraciones y comas, con el tiempo repartido', () => {
  const text = [
    'in the wild, like out there, like in the',
    'world, the only way to improve is to',
    'listen. So today I am going to speak at',
    'you for 45 minutes. We are going to have',
  ].join('\n');
  const cues = subs.resegment([{ start: 10, end: 20, text }]);
  assert.deepEqual(
    cues.map((c) => c.text),
    [
      'in the wild, like out there, like in the world,',
      'the only way to improve is to listen.',
      'So today I am going to speak at you for 45 minutes.',
      'We are going to have',
    ],
  );
  near(cues[0].start, 10);
  near(cues.at(-1).end, 20);
  for (let i = 0; i < cues.length - 1; i++) near(cues[i].end, cues[i + 1].start);
});

test('los diálogos quedan juntos y las abreviaturas no cortan la oración', () => {
  const dialogue = { start: 1, end: 3, text: '- Where are you going?\n- To the store.' };
  const cues = subs.resegment([
    dialogue,
    { start: 3, end: 8, text: 'Mr. Smith said the U.S. office opens at 9 a.m. tomorrow, so we should hurry up. I told Dr. Jones about it yesterday.' },
  ]);
  assert.deepEqual(cues[0], dialogue);
  assert.deepEqual(
    cues.slice(1).map((c) => c.text),
    ['Mr. Smith said the U.S. office opens at 9 a.m. tomorrow,', 'so we should hurry up.', 'I told Dr. Jones about it yesterday.'],
  );
  near(cues[1].start, 3);
  near(cues.at(-1).end, 8);
});

test('las oraciones partidas entre cues se vuelven a unir', () => {
  // Así llega la traducción de YouTube de subtítulos automáticos: cada
  // renglón traducido por separado, con las oraciones cortadas.
  const cues = subs.resegment([
    { start: 10, end: 13, text: 'jedynym sposobem na poprawę jest' },
    { start: 13, end: 16, text: 'słuchanie. Więc dzisiaj będę do' },
    { start: 16, end: 19, text: 'was mówić przez 45 minut.' },
  ]);
  assert.deepEqual(
    cues.map((c) => c.text),
    ['jedynym sposobem na poprawę jest słuchanie.', 'Więc dzisiaj będę do was mówić przez 45 minut.'],
  );
  near(cues[0].start, 10);
  near(cues[1].end, 19);
  assert.ok(cues[0].end > 13 && cues[0].end < 15);
});
