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

  const state = {
    sets: new Map(), // key -> conjunto de pistas publicado por el hook
    set: null,
    videoKey: null,
    selection: null,
    selectionKey: null,
    learnCues: null,
    nativeCues: null,
    translations: [],
    chunks: new Map(),
    trFrom: '',
    trTo: '',
    gen: 0,
    renderKey: '',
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

  function choose(set) {
    const tracks = set.tracks.filter((t) => t.kind !== 'forced');
    let learn = pickTrack(tracks, settings.learnLang);
    let tlang = '';
    // YouTube puede traducir cualquier pista: si no hay subtítulos en el idioma
    // que se aprende, se pide una traducida.
    if (!learn && set.canTranslateTracks) {
      // Se traduce desde el idioma original del video, que es el de la pista
      // automática: mejor la versión hecha a mano si existe.
      const translatable = tracks.filter((t) => t.translatable !== false);
      const asr = translatable.find((t) => t.kind === 'asr');
      const source =
        (asr && translatable.find((t) => t.kind !== 'asr' && primary(t.lang) === primary(asr.lang))) ||
        asr ||
        translatable.sort((a, b) => (KIND_RANK[b.kind] || 0) - (KIND_RANK[a.kind] || 0))[0];
      if (source) {
        learn = source;
        tlang = settings.learnLang;
      }
    }
    if (!learn) return null;

    let native = null;
    if (primary(settings.learnLang) !== primary(settings.nativeLang)) {
      const official =
        settings.translation === 'auto' ? pickTrack(tracks.filter((t) => t !== learn), settings.nativeLang) : null;
      native = official ? { track: official, label: official.label } : { machine: true, label: 'Traducción automática' };
    }
    return {
      learn: {
        track: learn,
        tlang,
        lang: tlang || learn.lang,
        label: tlang ? `${D.langName(tlang)} (traducido por YouTube)` : learn.label,
      },
      native,
    };
  }

  function reselect() {
    const set = settings.enabled ? currentSet() : null;
    const sel = set ? choose(set) : null;
    const key = set
      ? JSON.stringify([
          set.key,
          set.rev,
          sel?.learn.track.id,
          sel?.learn.tlang,
          sel?.native ? sel.native.track?.id || 'machine' : null,
          settings.nativeLang,
        ])
      : '';
    if (key === state.selectionKey) return;

    state.selectionKey = key;
    state.set = set;
    state.selection = sel;
    state.learnCues = null;
    state.nativeCues = null;
    state.translations = [];
    state.chunks = new Map();
    state.renderKey = '';
    state.error = '';
    state.gen++;
    overlayApi.closePopup();

    if (set && !sel) {
      state.error = set.tracks.length
        ? `Este video no tiene subtítulos en ${D.langName(settings.learnLang).toLowerCase()}`
        : 'Este video no tiene subtítulos';
      state.pendingToast = `Dueto: ${state.error.charAt(0).toLowerCase()}${state.error.slice(1)}`;
      return;
    }
    if (sel) load(set, sel, state.gen);
  }

  function loadCues(set, track, tlang) {
    const key = `${set.key}|${track.id}|${tlang || ''}`;
    if (!cueCache.has(key)) {
      const promise = requestPage('load', { key: set.key, trackId: track.id, tlang }).then((res) => {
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
      const learnCues = await loadCues(set, sel.learn.track, sel.learn.tlang);
      if (gen !== state.gen) return;
      if (sel.native?.track) {
        try {
          const nativeCues = await loadCues(set, sel.native.track, '');
          if (gen !== state.gen) return;
          state.nativeCues = nativeCues;
        } catch {
          sel.native = { machine: true, label: 'Traducción automática' };
        }
      }
      state.learnCues = learnCues;
      state.trFrom = primary(sel.learn.lang);
      state.trTo = settings.nativeLang;
      state.renderKey = '';
      state.pendingToast = `Dueto: ${sel.learn.label}${sel.native ? ` + ${sel.native.label}` : ''}`;
    } catch (err) {
      if (gen !== state.gen) return;
      state.error = `No se pudieron cargar los subtítulos: ${err.message}`;
      state.pendingToast = `Dueto: ${state.error.charAt(0).toLowerCase()}${state.error.slice(1)}`;
    }
  }

  // ------------------------------------------------------------- traducción

  function ensureTranslations(index) {
    if (!state.selection?.native?.machine || !state.learnCues) return;
    const chunk = Math.floor(Math.max(0, index) / CHUNK);
    requestChunk(chunk);
    requestChunk(chunk + 1);
  }

  async function requestChunk(chunk) {
    const cues = state.learnCues;
    if (chunk * CHUNK >= cues.length || state.chunks.has(chunk)) return;
    state.chunks.set(chunk, 'pending');
    const gen = state.gen;
    const texts = cues.slice(chunk * CHUNK, (chunk + 1) * CHUNK).map((c) => c.text.replace(/\s*\n\s*/g, ' '));
    try {
      const res = await chrome.runtime.sendMessage({ type: 'translate', texts, from: state.trFrom, to: state.trTo });
      if (gen !== state.gen) return;
      if (!res?.ok) throw new Error(res?.error || 'sin respuesta');
      res.results.forEach((text, i) => {
        state.translations[chunk * CHUNK + i] = text;
      });
      state.chunks.set(chunk, 'done');
      state.renderKey = '';
    } catch (err) {
      if (gen !== state.gen) return;
      state.chunks.set(chunk, 'error');
      setTimeout(() => {
        if (state.chunks.get(chunk) === 'error') state.chunks.delete(chunk);
      }, 10000);
      overlayApi.toast(`Dueto: no se pudo traducir (${err.message})`);
    }
  }

  // --------------------------------------------------------------- dibujo

  const overlayApi = D.createOverlay({ onWord, onPopupClose });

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
    return !!(settings.enabled && video && video.isConnected && state.learnCues && !adShowing);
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
    const cues = state.learnCues;
    const idxs = D.subs.activeIndices(cues, t);
    const learnText = idxs.map((i) => cues[i].text).join('\n');
    ensureTranslations(idxs.length ? idxs[0] : D.subs.lastStartedIndex(cues, t));

    let nativeText = '';
    let nativePending = false;
    const native = state.selection.native;
    if (native && settings.showNative) {
      if (native.track) {
        if (state.nativeCues) nativeText = textAt(state.nativeCues, t);
      } else if (idxs.length) {
        const parts = idxs.map((i) => state.translations[i]);
        nativePending = parts.some((p) => p == null);
        nativeText = parts.filter((p) => p != null).join('\n');
      }
    }

    const key = [learnText, nativeText, nativePending, settings.first, settings.fontScale, settings.bottom].join('\u0001');
    if (key === state.renderKey) return;
    state.renderKey = key;

    const learnLine = { role: 'learn', text: learnText, clickable: true };
    const nativeLine = { role: 'native', text: nativeText, pending: nativePending && !!learnText };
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
    const cues = state.learnCues;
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

  async function onWord(word, anchor) {
    if (video && !video.paused) {
      control('pause');
      state.pausedByPopup = true;
    }
    const from = state.trFrom || primary(settings.learnLang);
    const seq = ++lookupSeq;
    overlayApi.showPopup(anchor, { word, lang: from, state: 'loading' });
    try {
      const res = await chrome.runtime.sendMessage({ type: 'lookup', word, from, to: settings.nativeLang });
      if (seq !== lookupSeq || !overlayApi.popupOpen()) return;
      if (!res?.ok) throw new Error(res?.error || 'sin respuesta');
      overlayApi.showPopup(null, { word, lang: from, state: 'ok', translation: res.translation, dict: res.dict });
    } catch (err) {
      if (seq !== lookupSeq || !overlayApi.popupOpen()) return;
      overlayApi.showPopup(null, { word, lang: from, state: 'error', error: `No se pudo traducir: ${err.message}` });
    }
  }

  function onPopupClose() {
    lookupSeq++;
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
      loaded: !!state.learnCues,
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
