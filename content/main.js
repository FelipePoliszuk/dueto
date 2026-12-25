// Content script principal. Recibe del hook las pistas del video, elige cuál
// mostrar para cada idioma, sigue el tiempo del video y dibuja las dos líneas.
// También maneja los atajos de teclado y el globo de traducción de palabras.
(function () {
  const D = globalThis.Dueto;
  const platform = D.detectPlatform(location.hostname);
  if (!platform || window.top !== window) return;

  const TAG = '__dueto';
  const CHUNK = 20; // frases por pedido de traducción
  const KIND_RANK = { sub: 3, cc: 2, asr: 1 };
  const KEYS = { KeyA: 'prev', KeyS: 'repeat', KeyD: 'next', KeyX: 'swap', KeyZ: 'toggleNative' };

  let settings = { ...D.DEFAULT_SETTINGS };
  let video = null;
  let adShowing = false;
  let lastScan = 0;
  let lookupSeq = 0;
  let card = null; // lo que muestra el globo abierto, y con qué se guardaría

  const state = {
    sets: new Map(), // key -> conjunto de pistas publicado por el hook
    set: null,
    videoKey: null,
    selection: null,
    selectionKey: null,
    cues: null, // pista de origen: marca los tiempos de las dos líneas
    nativeCues: null, // subtítulos oficiales en tu idioma, si se usan
    translations: {}, // idioma -> traducción automática de cada cue de origen
    chunks: new Map(),
    trFrom: '',
    gen: 0,
    renderKey: '',
    shown: [], // cues de origen que están en pantalla
    error: '',
    pendingToast: '',
    pausedByPopup: false,
  };

  const cueCache = new Map();

  // ------------------------------------------------------ puente con el hook

  let reqSeq = 0;
  const pending = new Map();

  function toPage(type, data = {}) {
    window.postMessage({ [TAG]: 'content', type, ...data }, location.origin);
  }

  function requestPage(type, data) {
    return new Promise((resolve, reject) => {
      const reqId = ++reqSeq;
      pending.set(reqId, { resolve, reject });
      toPage(type, { ...data, reqId });
      setTimeout(() => {
        if (pending.delete(reqId)) reject(new Error('la página no respondió'));
      }, 30000);
    });
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg[TAG] !== 'page') return;
    if (msg.type === 'tracks') {
      state.sets.delete(msg.key);
      state.sets.set(msg.key, { ...msg, receivedAt: Date.now() });
      while (state.sets.size > 8) state.sets.delete(state.sets.keys().next().value);
      reselect();
    } else if (msg.type === 'loaded') {
      const p = pending.get(msg.reqId);
      if (!p) return;
      pending.delete(msg.reqId);
      if (msg.ok) p.resolve(msg);
      else p.reject(new Error(msg.error));
    }
  });

  // ---------------------------------------------------- elección de pistas

  const primary = (code) => String(code || '').toLowerCase().split('-')[0];

  function pickTrack(tracks, lang) {
    let best = null;
    let bestScore = 0;
    for (const t of tracks) {
      const code = String(t.lang || '').toLowerCase();
      const match = code === lang.toLowerCase() ? 2 : primary(code) === primary(lang) ? 1 : 0;
      if (!match) continue;
      const score = (KIND_RANK[t.kind] || 0) * 10 + match;
      if (score > bestScore) {
        best = t;
        bestScore = score;
      }
    }
    return best;
  }

  function currentSet() {
    const key = platform.videoKey();
    let latest = null;
    for (const set of state.sets.values()) {
      if (key && set.ids.includes(key)) return set;
      if (!latest || set.receivedAt > latest.receivedAt) latest = set;
    }
    // En YouTube el id del video siempre coincide: si no hay, es de otro video.
    return platform.id === 'youtube' ? null : latest;
  }

  // Pista original del video: la automática está en el idioma en que se
  // habla; si hay una hecha a mano en ese idioma, mejor esa.
  function originalTrack(tracks) {
    const asr = tracks.find((t) => t.kind === 'asr');
    if (!asr) return null;
    return tracks.find((t) => t.kind !== 'asr' && primary(t.lang) === primary(asr.lang)) || asr;
  }

  function bestTrack(tracks) {
    return [...tracks].sort((a, b) => (KIND_RANK[b.kind] || 0) - (KIND_RANK[a.kind] || 0))[0] || null;
  }

  // Las dos líneas salen de una misma pista de origen: su texto o su
  // traducción automática, oración por oración, así siempre dicen lo mismo.
  // La única excepción son los subtítulos oficiales en tu idioma, que tienen
  // sus propios tiempos.
  function choose(set) {
    const tracks = set.tracks.filter((t) => t.kind !== 'forced');
    let source = pickTrack(tracks, settings.learnLang);
    let learn;
    if (source) {
      learn = { lang: source.lang, label: source.label };
    } else {
      // No hay subtítulos en el idioma que se aprende: se traducen desde el
      // original, o desde tu idioma, o desde lo que haya.
      source = originalTrack(tracks) || pickTrack(tracks, settings.nativeLang) || bestTrack(tracks);
      if (!source) return null;
      const from = D.langName(source.lang);
      learn = {
        lang: settings.learnLang,
        machine: true,
        label: `${D.langName(settings.learnLang)} (traducido del ${from === source.lang ? source.lang : from.toLowerCase()})`,
      };
    }

    let native = null;
    if (primary(settings.learnLang) !== primary(settings.nativeLang)) {
      const official = settings.translation === 'auto' ? pickTrack(tracks, settings.nativeLang) : null;
      if (primary(source.lang) === primary(settings.nativeLang)) native = { original: true, label: source.label };
      else if (official) native = { track: official, label: official.label };
      else native = { machine: true, lang: settings.nativeLang, label: 'Traducción automática' };
    }
    return { source, learn, native };
  }

  function reselect() {
    const set = settings.enabled ? currentSet() : null;
    const sel = set ? choose(set) : null;
    const key = set
      ? JSON.stringify([
          set.key,
          set.rev,
          sel?.source.id,
          sel?.learn.machine ? sel.learn.lang : '',
          sel?.native ? sel.native.track?.id || (sel.native.original ? 'original' : sel.native.lang) : null,
        ])
      : '';
    if (key === state.selectionKey) return;

    state.selectionKey = key;
    state.set = set;
    state.selection = sel;
    state.cues = null;
    state.nativeCues = null;
    state.translations = {};
    state.chunks = new Map();
    state.renderKey = '';
    state.error = '';
    state.gen++;
    overlayApi.closePopup();

    if (set && !sel) {
      state.error = 'Este video no tiene subtítulos';
      state.pendingToast = `Dueto: ${state.error.charAt(0).toLowerCase()}${state.error.slice(1)}`;
      return;
    }
    if (sel) load(set, sel, state.gen);
  }

  function loadCues(set, track) {
    const key = `${set.key}|${track.id}`;
    if (!cueCache.has(key)) {
      const promise = requestPage('load', { key: set.key, trackId: track.id }).then((res) => {
        const cues = D.subs.resegment(D.subs.parseSubtitles(res.text, res.format));
        if (!cues.length) throw new Error('la pista está vacía');
        return cues;
      });
      promise.catch(() => cueCache.delete(key));
      cueCache.set(key, promise);
      while (cueCache.size > 12) cueCache.delete(cueCache.keys().next().value);
    }
    return cueCache.get(key);
  }

  async function load(set, sel, gen) {
    try {
      const cues = await loadCues(set, sel.source);
      if (gen !== state.gen) return;
      if (sel.native?.track) {
        try {
          const nativeCues = await loadCues(set, sel.native.track);
          if (gen !== state.gen) return;
          state.nativeCues = nativeCues;
        } catch {
          sel.native = { machine: true, lang: settings.nativeLang, label: 'Traducción automática' };
        }
      }
      state.cues = cues;
      state.trFrom = primary(sel.source.lang);
      state.renderKey = '';
      state.pendingToast = `Dueto: ${sel.learn.label}${sel.native ? ` + ${sel.native.label}` : ''}`;
    } catch (err) {
      if (gen !== state.gen) return;
      state.error = `No se pudieron cargar los subtítulos: ${err.message}`;
      state.pendingToast = `Dueto: ${state.error.charAt(0).toLowerCase()}${state.error.slice(1)}`;
    }
  }

  // ------------------------------------------------------------- traducción

  // Se traduce de a CHUNK cues, el tramo actual y el siguiente.
  function ensureTranslations(index) {
    const sel = state.selection;
    if (!sel || !state.cues) return;
    const chunk = Math.floor(Math.max(0, index) / CHUNK);
    for (const line of [sel.learn, sel.native]) {
      if (!line?.machine) continue;
      requestChunk(line.lang, chunk);
      requestChunk(line.lang, chunk + 1);
    }
  }

  async function requestChunk(lang, chunk) {
    const cues = state.cues;
    const id = `${lang}|${chunk}`;
    if (chunk * CHUNK >= cues.length || state.chunks.has(id)) return;
    state.chunks.set(id, 'pending');
    const gen = state.gen;
    const texts = cues.slice(chunk * CHUNK, (chunk + 1) * CHUNK).map((c) => c.text.replace(/\s*\n\s*/g, ' '));
    try {
      const res = await chrome.runtime.sendMessage({ type: 'translate', texts, from: state.trFrom, to: lang });
      if (gen !== state.gen) return;
      if (!res?.ok) throw new Error(res?.error || 'sin respuesta');
      const out = (state.translations[lang] ||= []);
      res.results.forEach((text, i) => {
        out[chunk * CHUNK + i] = text;
      });
      state.chunks.set(id, 'done');
      state.renderKey = '';
    } catch (err) {
      if (gen !== state.gen) return;
      state.chunks.set(id, 'error');
      setTimeout(() => {
        if (state.chunks.get(id) === 'error') state.chunks.delete(id);
      }, 10000);
      overlayApi.toast(`Dueto: no se pudo traducir (${err.message})`);
    }
  }

  // --------------------------------------------------------------- dibujo

  const overlayApi = D.createOverlay({ onWord, onPopupClose, onToggleSave });

  const hideStyle = document.createElement('style');
  hideStyle.textContent = `${platform.nativeCaptions.map((s) => `html.dueto-hide-native ${s}`).join(', ')} { display: none !important; }`;
  (document.head || document.documentElement).appendChild(hideStyle);

  function textAt(cues, t) {
    return D.subs
      .activeIndices(cues, t)
      .map((i) => cues[i].text)
      .join('\n');
  }

  function isActive() {
    return !!(settings.enabled && video && video.isConnected && state.cues && !adShowing);
  }

  function scan() {
    video = platform.findVideo();
    adShowing = platform.isAd();
    const key = platform.videoKey();
    if (key !== state.videoKey) {
      state.videoKey = key;
      reselect();
    }
  }

  function tick() {
    requestAnimationFrame(tick);
    const now = performance.now();
    if (now - lastScan > 500) {
      lastScan = now;
      scan();
    }

    const active = isActive();
    document.documentElement.classList.toggle('dueto-hide-native', active);
    if (!video || !video.isConnected || !settings.enabled) {
      overlayApi.detach();
      return;
    }
    overlayApi.attach();
    overlayApi.place(video.getBoundingClientRect());
    if (state.pendingToast) {
      overlayApi.toast(state.pendingToast);
      state.pendingToast = '';
    }
    if (!active) {
      overlayApi.hideSubtitles();
      state.renderKey = '';
      return;
    }

    const t = video.currentTime;
    const cues = state.cues;
    const idxs = D.subs.activeIndices(cues, t);
    ensureTranslations(idxs.length ? idxs[0] : D.subs.lastStartedIndex(cues, t));

    // Texto de una línea que sale de la pista de origen: el original o su traducción.
    const fromSource = (line) => {
      const parts = idxs.map((i) => (line.machine ? state.translations[line.lang]?.[i] : cues[i].text));
      return { text: parts.filter((p) => p != null).join('\n'), pending: parts.some((p) => p == null) };
    };
    const sel = state.selection;
    const learn = fromSource(sel.learn);
    let native = { text: '', pending: false };
    if (sel.native && settings.showNative) {
      if (!sel.native.track) native = fromSource(sel.native);
      else if (state.nativeCues) native.text = textAt(state.nativeCues, t);
    }

    state.shown = idxs;
    const key = [learn.text, learn.pending, native.text, native.pending, settings.first, settings.fontScale, settings.bottom].join('\u0001');
    if (key === state.renderKey) return;
    state.renderKey = key;

    const learnLine = { role: 'learn', text: learn.text, clickable: true, pending: learn.pending };
    const nativeLine = { role: 'native', text: native.text, pending: native.pending };
    overlayApi.render({
      lines: settings.first === 'native' ? [nativeLine, learnLine] : [learnLine, nativeLine],
      scale: settings.fontScale,
      bottom: settings.bottom,
    });
  }

  // ------------------------------------------------------ control del video

  function control(type, time) {
    if (platform.controlViaPage) {
      toPage(type, { time });
      return;
    }
    if (!video) return;
    if (type === 'seek') video.currentTime = time;
    else if (type === 'play') video.play().catch(() => {});
    else if (type === 'pause') video.pause();
  }

  function jump(action) {
    const cues = state.cues;
    const t = video.currentTime;
    const i = D.subs.lastStartedIndex(cues, t + 0.05);
    const inside = i >= 0 && cues[i].end > t;
    let target;
    if (action === 'repeat') target = Math.max(i, 0);
    else if (action === 'prev') target = inside ? Math.max(i - 1, 0) : Math.max(i, 0);
    else target = Math.min(i + 1, cues.length - 1);
    overlayApi.closePopup();
    control('seek', cues[target].start);
    if (video.paused) control('play');
  }

  function saveSetting(key, value) {
    settings[key] = value;
    state.renderKey = '';
    chrome.storage.sync.set({ [key]: value }).catch(() => {});
  }

  function runAction(action) {
    if (action === 'prev' || action === 'next' || action === 'repeat') {
      jump(action);
    } else if (action === 'swap') {
      saveSetting('first', settings.first === 'learn' ? 'native' : 'learn');
      const learnName = D.langName(state.selection.learn.lang);
      overlayApi.toast(settings.first === 'learn' ? `Primero: ${learnName}` : 'Primero: tu idioma', 1400);
    } else if (action === 'toggleNative') {
      saveSetting('showNative', !settings.showNative);
      overlayApi.toast(settings.showNative ? 'Traducción visible' : 'Traducción oculta', 1400);
    }
  }

  function isTyping(event) {
    const target = event.composedPath()[0];
    return !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || ''));
  }

  function stop(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  window.addEventListener(
    'keydown',
    (event) => {
      if (event.code === 'Escape' && overlayApi.popupOpen()) {
        stop(event);
        overlayApi.closePopup();
        return;
      }
      const action = KEYS[event.code];
      if (!action || event.ctrlKey || event.metaKey || event.altKey || isTyping(event) || !isActive()) return;
      stop(event);
      if (!event.repeat || action === 'prev' || action === 'next') runAction(action);
    },
    true,
  );

  // El reproductor no tiene que ver las teclas que usa Dueto.
  for (const type of ['keyup', 'keypress']) {
    window.addEventListener(
      type,
      (event) => {
        if (!KEYS[event.code] || event.ctrlKey || event.metaKey || event.altKey || isTyping(event) || !isActive()) return;
        stop(event);
      },
      true,
    );
  }

  // ---------------------------------------------------- traducir una palabra

  // La frase en pantalla que contiene la palabra, su traducción y en qué
  // momento empieza: es lo que se guarda junto con la palabra.
  function phraseOf(word) {
    const sel = state.selection;
    const textOf = (line, i) => (line.machine ? state.translations[line.lang]?.[i] : state.cues[i].text) || '';
    const i = state.shown.find((n) => D.words.splitPhrase(textOf(sel.learn, n), word)) ?? state.shown[0];
    if (i == null) return { phrase: '', phraseTranslation: '', time: video?.currentTime || 0 };
    const { start, end } = state.cues[i];
    let phraseTranslation = '';
    if (sel.native?.track) {
      // Los subtítulos oficiales tienen sus propios cortes: van los que caen
      // casi enteros dentro de la frase, o si no el que se ve en el medio.
      const middle = (c) => (c.start + c.end) / 2;
      const cues = state.nativeCues || [];
      const inside = cues.filter((c) => middle(c) >= start && middle(c) < end);
      phraseTranslation = inside.map((c) => c.text).join(' ') || textAt(cues, (start + end) / 2);
    } else if (sel.native) phraseTranslation = textOf(sel.native, i);
    return { phrase: textOf(sel.learn, i), phraseTranslation, time: start };
  }

  async function onWord(word, anchor) {
    if (video && !video.paused) {
      control('pause');
      state.pausedByPopup = true;
    }
    const from = primary(state.selection?.learn.lang || settings.learnLang);
    const to = settings.nativeLang;
    const seq = ++lookupSeq;
    const context = phraseOf(word);
    const link = platform.linkAt(context.time);
    const key = D.words.keyOf(word, from);
    card = { view: { word, lang: from, state: 'loading', saved: false }, key, entry: null };
    const mine = card;
    const isOpen = () => seq === lookupSeq && overlayApi.popupOpen();
    overlayApi.showPopup(anchor, mine.view);

    // Si ya estaba guardada, el marcador aparece prendido sin esperar al traductor.
    chrome.storage.local
      .get(key)
      .then((items) => {
        if (!isOpen() || !items[key]) return;
        mine.view.saved = true;
        overlayApi.showPopup(null, mine.view);
      })
      .catch(() => {});

    try {
      const res = await chrome.runtime.sendMessage({ type: 'lookup', word, from, to });
      if (!isOpen()) return;
      if (!res?.ok) throw new Error(res?.error || 'sin respuesta');
      Object.assign(mine.view, { state: 'ok', translation: res.translation, dict: res.dict });
      mine.entry = { word, lang: from, translation: res.translation, to, ...context, ...link, platform: platform.name };
    } catch (err) {
      if (!isOpen()) return;
      Object.assign(mine.view, { state: 'error', error: `No se pudo traducir: ${err.message}` });
    }
    overlayApi.showPopup(null, mine.view);
  }

  async function onToggleSave() {
    const mine = card;
    if (!mine) return;
    const { view, key, entry } = mine;
    try {
      if (view.saved) await chrome.storage.local.remove(key);
      else if (entry) await chrome.storage.local.set({ [key]: { ...entry, savedAt: Date.now() } });
      else return;
      view.saved = !view.saved;
      overlayApi.toast(view.saved ? `Guardada: ${view.word}` : `Sacada de tus palabras: ${view.word}`, 1600);
    } catch (err) {
      overlayApi.toast(`Dueto: no se pudo guardar (${err.message})`);
    }
    if (mine === card && overlayApi.popupOpen()) overlayApi.showPopup(null, view);
  }

  function onPopupClose() {
    lookupSeq++;
    card = null;
    if (state.pausedByPopup) {
      state.pausedByPopup = false;
      control('play');
    }
  }

  // --------------------------------------------------- estado para el popup

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'status') return;
    const set = state.set;
    sendResponse({
      platform: platform.name,
      enabled: settings.enabled,
      hasVideo: !!(video && video.isConnected),
      tracks: set ? set.tracks.filter((t) => t.kind !== 'forced').map((t) => ({ label: t.label, lang: t.lang, kind: t.kind })) : null,
      learn: state.selection?.learn.label || null,
      native: state.selection?.native?.label || null,
      loaded: !!state.cues,
      error: state.error,
    });
  });

  // ------------------------------------------------------------------ inicio

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (key in D.DEFAULT_SETTINGS) settings[key] = newValue ?? D.DEFAULT_SETTINGS[key];
    }
    state.renderKey = '';
    reselect();
  });

  chrome.storage.sync
    .get(D.DEFAULT_SETTINGS)
    .then((stored) => {
      settings = { ...D.DEFAULT_SETTINGS, ...stored };
    })
    .catch(() => {})
    .finally(() => {
      reselect();
      toPage('hello');
      requestAnimationFrame(tick);
    });
})();
