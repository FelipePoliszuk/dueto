// Prueba page/hook.js en un entorno simulado: se lo carga en un contexto de
// vm con window, location, fetch y XMLHttpRequest falsos, y se le hacen los
// mismos pedidos que haría el reproductor de cada plataforma.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '../page/hook.js'), 'utf8');

// Los objetos creados dentro del contexto tienen otros prototipos: se pasan
// por JSON para compararlos.
const plain = (x) => JSON.parse(JSON.stringify(x));
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

function loadHook(hostname, fetchImpl, { pathname = '/', search = '', player = null } = {}) {
  const posted = [];
  const listeners = [];
  const intervals = [];
  class FakeXHR {
    open() {}
    send() {}
    addEventListener() {}
  }
  const win = {
    location: { hostname, origin: `https://${hostname}`, href: `https://${hostname}${pathname}${search}`, pathname, search },
    postMessage: (data) => posted.push(plain(data)),
    addEventListener: (type, fn) => {
      if (type === 'message') listeners.push(fn);
    },
    fetch: fetchImpl,
    XMLHttpRequest: FakeXHR,
    document: { getElementById: (id) => (id === 'movie_player' ? player : null) },
    URL,
    URLSearchParams,
    setTimeout,
    setInterval: (fn) => {
      intervals.push(fn);
      return 0;
    },
    console,
  };
  win.window = win;
  const ctx = vm.createContext(win);
  vm.runInContext(code, ctx);
  // Dentro del contexto, window es un proxy del objeto original.
  const self = vm.runInContext('window', ctx);
  return {
    posted,
    run: (src) => vm.runInContext(src, ctx),
    send: (data) => listeners.forEach((fn) => fn({ source: self, data: { __dueto: 'content', ...data } })),
    tick: () => intervals.forEach((fn) => fn()),
  };
}

test('Netflix: pide WebVTT y todos los idiomas en el manifest y publica las pistas', async () => {
  const urls = [];
  const h = loadHook('www.netflix.com', async (url) => {
    urls.push(url);
    return { ok: true, status: 200, text: async () => 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi' };
  });

  const request = plain(
    h.run(`JSON.parse(JSON.stringify({ url: '/licensedManifest', params: { profiles: ['playready-h264mpl30-dash'], showAllSubDubTracks: false } }))`),
  );
  assert.ok(request.params.profiles.includes('webvtt-lssdh-ios8'));
  assert.ok(request.params.profiles.includes('dfxp-ls-sdh'));
  assert.equal(request.params.showAllSubDubTracks, true);

  const manifest = {
    result: {
      movieId: 81234567,
      timedtexttracks: [
        { isNoneTrack: true },
        {
          language: 'en',
          languageDescription: 'English',
          rawTrackType: 'subtitles',
          ttDownloadables: {
            'webvtt-lssdh-ios8': { urls: [{ url: 'https://cdn.test/en.vtt' }] },
            'dfxp-ls-sdh': { downloadUrls: { a: 'https://cdn.test/en.dfxp' } },
          },
        },
        {
          language: 'es',
          languageDescription: 'Español',
          rawTrackType: 'closedcaptions',
          ttDownloadables: { 'dfxp-ls-sdh': { downloadUrls: { a: 'https://cdn.test/es.dfxp' } } },
        },
        {
          language: 'en',
          isForcedNarrative: true,
          ttDownloadables: { 'webvtt-lssdh-ios8': { urls: [{ url: 'https://cdn.test/forced.vtt' }] } },
        },
      ],
    },
  };
  h.run(`JSON.parse(${JSON.stringify(JSON.stringify(manifest))})`);
  const tracks = h.posted.find((m) => m.type === 'tracks');
  assert.deepEqual(tracks.ids, ['81234567']);
  assert.deepEqual(
    tracks.tracks.map((t) => [t.lang, t.kind, t.label]),
    [
      ['en', 'sub', 'English'],
      ['es', 'cc', 'Español'],
      ['en', 'forced', 'en'],
    ],
  );

  h.send({ type: 'load', reqId: 7, key: tracks.key, trackId: tracks.tracks[0].id });
  await flush();
  const loaded = h.posted.find((m) => m.type === 'loaded');
  assert.equal(loaded.ok, true);
  assert.equal(loaded.format, 'vtt');
  assert.deepEqual(urls, ['https://cdn.test/en.vtt']);
});

test('Prime Video: lee las pistas de GetVodPlaybackResources', async () => {
  const response = {
    timedTextUrls: {
      result: {
        subtitleUrls: [
          { url: 'https://cf.test/en.ttml2', languageCode: 'en-us', displayName: 'English [CC]', type: 'Sdh', subtype: 'Dialog' },
          { url: 'https://cf.test/es.ttml2', languageCode: 'es-419', displayName: 'Español', type: 'Subtitle', subtype: 'Dialog' },
        ],
        forcedNarrativeUrls: [{ url: 'https://cf.test/f.ttml2', languageCode: 'en-us', type: 'ForcedNarrative' }],
      },
    },
  };
  const urls = [];
  const h = loadHook('www.primevideo.com', async (url) => {
    urls.push(String(url));
    return {
      ok: true,
      status: 200,
      clone() {
        return this;
      },
      json: async () => response,
      text: async () => '<tt><body><p begin="00:00:01.000" end="00:00:02.000">Hola</p></body></tt>',
    };
  });

  await h.run(`window.fetch('https://atv-ps.primevideo.com/playback/prs/GetVodPlaybackResources?titleId=amzn1.dv.gti.123&deviceID=x')`);
  await flush();
  const tracks = h.posted.find((m) => m.type === 'tracks');
  assert.deepEqual(tracks.ids, ['amzn1.dv.gti.123']);
  assert.deepEqual(
    tracks.tracks.map((t) => [t.lang, t.kind]),
    [
      ['en-us', 'cc'],
      ['es-419', 'sub'],
      ['en-us', 'forced'],
    ],
  );

  h.send({ type: 'load', reqId: 1, key: tracks.key, trackId: tracks.tracks[1].id });
  await flush();
  const loaded = h.posted.find((m) => m.type === 'loaded');
  assert.equal(loaded.format, 'ttml');
  assert.equal(urls.at(-1), 'https://cf.test/es.ttml2');
});

test('YouTube: prende los subtítulos para capturar el token, los vuelve a apagar y lo reusa', async () => {
  let on = false;
  const toggles = [];
  const player = {
    classList: { contains: () => false },
    getPlayerResponse: () => ({
      videoDetails: { videoId: 'abc' },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [
            { baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&sig=1&lang=en', languageCode: 'en', vssId: '.en', name: { simpleText: 'Inglés' } },
            { baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&sig=1&kind=asr&lang=en', languageCode: 'en', kind: 'asr', vssId: 'a.en', name: { simpleText: 'Inglés (automático)' } },
          ],
        },
      },
    }),
    isSubtitlesOn: () => on,
    toggleSubtitlesOn: () => {
      on = true;
      toggles.push('on');
    },
    toggleSubtitles: () => {
      on = !on;
      toggles.push('toggle');
    },
  };
  const urls = [];
  const h = loadHook(
    'www.youtube.com',
    async (url) => {
      urls.push(new URL(url));
      return { ok: true, status: 200, text: async () => '{"events":[{"tStartMs":0,"dDurationMs":1000,"segs":[{"utf8":"hi"}]}]}' };
    },
    { pathname: '/watch', search: '?v=abc', player },
  );

  h.tick();
  assert.deepEqual(toggles, ['on']);
  assert.equal(h.posted.length, 0);

  // El reproductor pide su pista con el token.
  h.run(
    `new XMLHttpRequest().open('GET', 'https://www.youtube.com/api/timedtext?v=abc&sig=1&kind=asr&lang=en&variant=gemini&potc=1&pot=TOKEN&c=WEB&fmt=json3')`,
  );
  await flush();
  const tracks = h.posted.find((m) => m.type === 'tracks');
  assert.deepEqual(tracks.ids, ['abc']);
  assert.equal(tracks.canTranslateTracks, true);

  h.tick();
  assert.deepEqual(toggles, ['on', 'toggle']);
  assert.equal(on, false);

  h.send({ type: 'load', reqId: 1, key: tracks.key, trackId: '.en' });
  h.send({ type: 'load', reqId: 2, key: tracks.key, trackId: 'a.en', tlang: 'es' });
  await flush();
  const [manual, auto] = urls.map((u) => u.searchParams);
  assert.equal(manual.get('pot'), 'TOKEN');
  assert.equal(manual.get('c'), 'WEB');
  assert.equal(manual.get('fmt'), 'json3');
  assert.equal(manual.get('kind'), null);
  assert.equal(manual.get('variant'), null);
  assert.equal(auto.get('kind'), 'asr');
  assert.equal(auto.get('tlang'), 'es');
  assert.equal(auto.get('pot'), 'TOKEN');
  assert.equal(h.posted.filter((m) => m.type === 'loaded' && m.ok).length, 2);
});

test('YouTube: la espera del token no corre durante el anuncio y, si llega tarde, se vuelve a publicar', async () => {
  let ad = true;
  const player = {
    classList: { contains: (c) => c === 'ad-showing' && ad },
    getPlayerResponse: () => ({
      videoDetails: { videoId: 'abc' },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [{ baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=en', languageCode: 'en', vssId: '.en' }],
        },
      },
    }),
    isSubtitlesOn: () => true,
    toggleSubtitlesOn() {},
    toggleSubtitles() {},
  };
  const h = loadHook('www.youtube.com', async () => ({ ok: true, status: 200, text: async () => '{}' }), {
    pathname: '/watch',
    search: '?v=abc',
    player,
  });
  let now = 1000;
  h.run('Date.now = () => globalThis.__now');
  const at = (t) => {
    now = t;
    h.run(`globalThis.__now = ${now}`);
    h.tick();
  };

  at(1000);
  at(30000); // 29 s de anuncio
  assert.equal(h.posted.length, 0);

  ad = false;
  at(31000);
  at(41000); // 11 s desde el último momento con anuncio
  assert.equal(h.posted.length, 0);
  at(43000); // 13 s sin anuncio y sin token: se publica igual
  const first = h.posted.filter((m) => m.type === 'tracks');
  assert.equal(first.length, 1);

  h.run(`new XMLHttpRequest().open('GET', 'https://www.youtube.com/api/timedtext?v=abc&lang=en&pot=TARDE&fmt=json3')`);
  await flush();
  const all = h.posted.filter((m) => m.type === 'tracks');
  assert.equal(all.length, 2);
  assert.ok(all[1].rev > all[0].rev);
  at(45000);
  assert.equal(h.posted.filter((m) => m.type === 'tracks').length, 2);
});
