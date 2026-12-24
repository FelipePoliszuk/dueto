// Corre dentro de la página (world MAIN) antes que el código de la plataforma.
// Intercepta los pedidos con los que el reproductor consigue los subtítulos y le
// pasa la lista de pistas al content script por window.postMessage. También
// descarga las pistas que el content script pide, porque desde acá los pedidos
// salen con el mismo origen y las mismas cookies que usa el reproductor.
(() => {
  if (window.__duetoHook) return;
  window.__duetoHook = true;

  const TAG = '__dueto';
  const host = location.hostname;
  const platform = /(^|\.)youtube\.com$/.test(host)
    ? 'youtube'
    : /(^|\.)netflix\.com$/.test(host)
      ? 'netflix'
      : /(^|\.)(primevideo|amazon)\./.test(host)
        ? 'prime'
        : null;
  if (!platform) return;

  const realFetch = window.fetch;
  const realOpen = XMLHttpRequest.prototype.open;
  const realSend = XMLHttpRequest.prototype.send;
  const realParse = JSON.parse;
  const realStringify = JSON.stringify;

  // Conjuntos de pistas publicados, uno por video. key -> { ids, tracks, info }
  const sets = new Map();
  const MAX_SETS = 6;
  let revision = 0;

  function post(type, data) {
    window.postMessage({ [TAG]: 'page', type, ...data }, location.origin);
  }

  function publishSet(key, ids, tracks, info) {
    sets.delete(key);
    // rev cambia en cada publicación: si el mismo video se vuelve a publicar,
    // el content script recarga las pistas.
    const rev = ++revision;
    sets.set(key, { ids, tracks, info, rev });
    while (sets.size > MAX_SETS) sets.delete(sets.keys().next().value);
    post('tracks', { platform, key, ids, tracks, rev });
  }

  async function getText(url, init) {
    const res = await realFetch.call(window, url, init);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  }

  // ---------------------------------------------------------------- YouTube
  //
  // Desde 2025 YouTube exige un token "pot" en los pedidos de subtítulos y lo
  // genera el reproductor. Se captura el pedido que hace el propio reproductor
  // y se reusan sus parámetros de sesión para pedir cualquier otra pista del
  // mismo video.

  const yt = {
    sessions: new Map(), // videoId -> URLSearchParams del pedido capturado
    published: null,
    publishedWithSession: false,
    waitingFor: null,
    waitingSince: 0,
    forcedOn: null,
  };

  // Parámetros que identifican la pista y no se copian del pedido capturado
  // (tlang aparece si la persona usa la traducción automática de YouTube).
  const YT_TRACK_PARAMS = new Set(['lang', 'kind', 'name', 'variant', 'tlang', 'fmt']);

  function ytCapture(url) {
    try {
      const u = new URL(url, location.href);
      if (!u.pathname.endsWith('/api/timedtext')) return;
      const v = u.searchParams.get('v');
      if (!v || !u.searchParams.get('pot')) return;
      yt.sessions.set(v, u.searchParams);
      setTimeout(ytCheck, 0);
    } catch {
      // URL inválida: no es un pedido de subtítulos.
    }
  }

  function ytPlayer() {
    const p = document.getElementById('movie_player');
    return p && typeof p.getPlayerResponse === 'function' ? p : null;
  }

  function ytCheck() {
    const player = ytPlayer();
    if (!player || location.pathname !== '/watch') return;
    const response = player.getPlayerResponse();
    const videoId = response?.videoDetails?.videoId;
    const urlId = new URLSearchParams(location.search).get('v');
    if (!videoId || (urlId && urlId !== videoId)) return;

    if (yt.published === videoId) {
      // Si se prendieron los subtítulos del reproductor solo para capturar el
      // token, se vuelven a apagar como los tenía la persona.
      if (yt.forcedOn === videoId && yt.sessions.has(videoId)) {
        yt.forcedOn = null;
        if (player.isSubtitlesOn?.()) player.toggleSubtitles?.();
      }
      // Si se publicó sin token y el token llegó después, se publica de nuevo.
      if (yt.publishedWithSession || !yt.sessions.has(videoId)) return;
    }

    const list = response.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    const session = yt.sessions.get(videoId);
    const adShowing = player.classList.contains('ad-showing');

    if (list.length && !session) {
      // Durante los anuncios el reproductor no pide subtítulos: la espera
      // empieza a contar cuando termina el anuncio.
      if (yt.waitingFor !== videoId || adShowing) {
        yt.waitingFor = videoId;
        yt.waitingSince = Date.now();
      }
      if (!adShowing && player.isSubtitlesOn && !player.isSubtitlesOn()) {
        player.toggleSubtitlesOn?.();
        yt.forcedOn = videoId;
      }
      // Sin token después de un rato: se publica igual y se intenta sin él.
      if (Date.now() - yt.waitingSince < 12000) return;
    }

    yt.waitingFor = null;
    yt.published = videoId;
    yt.publishedWithSession = !!session;
    const tracks = [];
    const info = new Map();
    for (const t of list) {
      const id = t.vssId || `${t.kind || ''}.${t.languageCode}`;
      tracks.push({
        id,
        lang: t.languageCode,
        label: t.name?.simpleText || t.name?.runs?.map((r) => r.text).join('') || t.languageCode,
        kind: t.kind === 'asr' ? 'asr' : 'sub',
        translatable: t.isTranslatable !== false,
      });
      info.set(id, { baseUrl: t.baseUrl, videoId });
    }
    publishSet(`yt:${videoId}`, [videoId], tracks, info);
  }

  async function ytLoad(info) {
    const u = new URL(info.baseUrl, location.href);
    const session = yt.sessions.get(info.videoId);
    if (session) {
      for (const [k, v] of session) {
        if (!YT_TRACK_PARAMS.has(k) && !u.searchParams.has(k)) u.searchParams.set(k, v);
      }
    }
    u.searchParams.set('fmt', 'json3');
    const text = await getText(u.href, { credentials: 'include' });
    if (!text.trim()) throw new Error('YouTube devolvió la pista vacía');
    return { text, format: 'json3' };
  }

  // ---------------------------------------------------------------- Netflix
  //
  // El reproductor pide un "manifest" con JSON.stringify y lee la respuesta con
  // JSON.parse. Al pedido se le agregan los formatos de subtítulo que interesan
  // y que muestre todos los idiomas; de la respuesta se sacan las pistas.
  //
  // Adaptado de "Netflix - subtitle downloader", de Tithen-Firion (MIT):
  // https://github.com/Tithen-Firion/UserScripts

  const NF_PROFILES = ['webvtt-lssdh-ios8', 'imsc1.1', 'dfxp-ls-sdh', 'simplesdh'];
  const nfAliases = new Map(); // movieId -> id que aparece en la URL

  function nfPatchRequest(data) {
    if (!data || typeof data !== 'object') return;
    if (typeof data.url === 'string' && /manifest|licensedManifest/.test(data.url)) {
      for (const v of Object.values(data)) {
        if (!v || typeof v !== 'object') continue;
        if (Array.isArray(v.profiles)) {
          for (const p of NF_PROFILES) if (!v.profiles.includes(p)) v.profiles.unshift(p);
        }
        if (v.showAllSubDubTracks != null) v.showAllSubDubTracks = true;
      }
    }
    if (typeof data.movieId === 'number') {
      const videoId = data.params?.sessionParams?.uiplaycontext?.video_id;
      if (typeof videoId === 'number' && videoId !== data.movieId) {
        nfAliases.set(String(data.movieId), String(videoId));
      }
    }
  }

  function nfPublish(result) {
    const list = result.timedtexttracks || result.textTracks || [];
    const tracks = [];
    const info = new Map();
    list.forEach((t, i) => {
      if (!t || t.isNoneTrack) return;
      const downloadables = t.ttDownloadables || t.downloadables;
      if (!downloadables) return;
      const sources = [];
      for (const profile of NF_PROFILES) {
        const d = downloadables[profile];
        if (!d) continue;
        const urls = (d.downloadUrls ? Object.values(d.downloadUrls) : (d.urls || []).map((x) => x?.url)).filter(Boolean);
        if (urls.length) sources.push({ format: profile.startsWith('webvtt') ? 'vtt' : 'ttml', urls });
      }
      if (!sources.length) return;
      const id = `nf${i}`;
      tracks.push({
        id,
        lang: t.language,
        label: t.languageDescription || t.language,
        kind: t.isForcedNarrative ? 'forced' : t.rawTrackType === 'closedcaptions' ? 'cc' : 'sub',
      });
      info.set(id, { sources });
    });
    const movieId = String(result.movieId);
    const ids = [movieId];
    if (nfAliases.has(movieId)) ids.push(nfAliases.get(movieId));
    publishSet(`nf:${movieId}`, ids, tracks, info);
  }

  async function nfLoad(info) {
    let lastError = new Error('La pista no tiene direcciones de descarga');
    for (const source of info.sources) {
      for (const url of source.urls) {
        try {
          const text = await getText(url, { mode: 'cors' });
          if (text.trim()) return { text, format: source.format };
        } catch (err) {
          lastError = err;
        }
      }
    }
    throw lastError;
  }

  // Cambiar video.currentTime rompe el reproductor de Netflix: para saltar,
  // pausar y reanudar hay que usar su API.
  function nfPlayer() {
    const vp = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
    const ids = vp?.getAllPlayerSessionIds?.() || [];
    const id = ids.find((s) => s.startsWith('watch')) || ids[0];
    return id ? vp.getVideoPlayerBySessionId(id) : null;
  }

  function nfControl(msg) {
    const player = nfPlayer();
    if (!player) return;
    if (msg.type === 'seek') player.seek(Math.max(0, Math.round(msg.time * 1000)));
    else if (msg.type === 'play') player.play();
    else if (msg.type === 'pause') player.pause();
  }

  // ------------------------------------------------------------ Prime Video
  //
  // El reproductor pide GetVodPlaybackResources y la respuesta trae, entre
  // otras cosas, la lista de subtítulos (subtitleUrls, forcedNarrativeUrls).
  // Si la respuesta no los trae, se repite el pedido pidiéndolos.
  //
  // Adaptado de "Amazon Video - subtitle downloader", de Tithen-Firion (MIT):
  // https://github.com/Tithen-Firion/UserScripts

  const pv = { replayed: new Set(), counter: 0 };

  function pvCollect(obj, out, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 8) return;
    for (const [k, v] of Object.entries(obj)) {
      if (Array.isArray(v) && /^(subtitleUrls|forcedNarrativeUrls|forcedNarratives)$/.test(k)) {
        for (const item of v) if (item && typeof item.url === 'string') out.push(item);
      } else if (v && typeof v === 'object') {
        pvCollect(v, out, depth + 1);
      }
    }
  }

  function pvTitleId(url) {
    try {
      const u = new URL(url, location.href);
      return u.searchParams.get('titleId') || u.searchParams.get('asin') || '';
    } catch {
      return '';
    }
  }

  function pvHandle(data, url, body) {
    const found = [];
    pvCollect(data, found);
    const titleId = pvTitleId(url);
    if (!found.length) {
      pvReplay(url, body, titleId);
      return;
    }
    const tracks = [];
    const info = new Map();
    found.forEach((s, i) => {
      const id = `pv${i}`;
      const type = s.type || '';
      let label = s.displayName || s.languageCode;
      if (s.subtype && s.subtype !== 'Dialog') label += ` (${s.subtype})`;
      tracks.push({
        id,
        lang: s.languageCode,
        label,
        kind: /forced/i.test(type)
          ? 'forced'
          : /sdh/i.test(type)
            ? 'cc'
            : /machine/i.test(type)
              ? 'asr'
              : 'sub',
      });
      info.set(id, { url: s.url });
    });
    const key = `pv:${titleId || ++pv.counter}`;
    publishSet(key, titleId ? [titleId] : [], tracks, info);
  }

  async function pvReplay(url, body, titleId) {
    if (typeof body !== 'string' || pv.replayed.has(titleId || url)) return;
    let parsed;
    try {
      parsed = realParse(body);
    } catch {
      return;
    }
    if (!parsed?.globalParameters) return;
    pv.replayed.add(titleId || url);
    try {
      const res = await realFetch.call(window, url, {
        method: 'POST',
        credentials: 'include',
        body: realStringify({
          globalParameters: parsed.globalParameters,
          timedTextUrlsRequest: { supportedTimedTextFormats: ['TTMLv2', 'DFXP'] },
        }),
      });
      const data = await res.json();
      const found = [];
      pvCollect(data, found);
      if (found.length) pvHandle(data, url, null);
    } catch {
      // Sin subtítulos para este título.
    }
  }

  async function pvLoad(info) {
    const text = await getText(info.url, { mode: 'cors' });
    return { text, format: 'ttml' };
  }

  // ------------------------------------------------------------------ hooks

  function urlOf(input) {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.href;
    return input?.url || '';
  }

  if (platform === 'youtube' || platform === 'prime') {
    window.fetch = function (input, init) {
      const promise = realFetch.apply(window, arguments);
      try {
        const url = urlOf(input);
        if (platform === 'youtube' && url.includes('/api/timedtext')) ytCapture(url);
        if (platform === 'prime' && /PlaybackResources/i.test(url)) {
          promise
            .then((res) => res.clone().json())
            .then((data) => pvHandle(data, url, init?.body))
            .catch(() => {});
        }
      } catch {
        // Nunca romper el pedido original.
      }
      return promise;
    };

    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        this.__duetoUrl = String(url);
        if (platform === 'youtube' && this.__duetoUrl.includes('/api/timedtext')) ytCapture(this.__duetoUrl);
      } catch {
        // Nunca romper el pedido original.
      }
      return realOpen.apply(this, arguments);
    };

    if (platform === 'prime') {
      XMLHttpRequest.prototype.send = function (body) {
        try {
          const url = this.__duetoUrl || '';
          if (/PlaybackResources/i.test(url)) {
            this.addEventListener('load', () => {
              try {
                let data = this.response;
                if (this.responseType === '' || this.responseType === 'text') data = this.responseText;
                if (typeof data === 'string') data = realParse(data);
                pvHandle(data, url, body);
              } catch {
                // Respuesta que no es JSON.
              }
            });
          }
        } catch {
          // Nunca romper el pedido original.
        }
        return realSend.apply(this, arguments);
      };
    }
  }

  if (platform === 'netflix') {
    JSON.parse = function () {
      const data = realParse.apply(JSON, arguments);
      try {
        const r = data?.result;
        if (r && r.movieId && (r.timedtexttracks || r.textTracks)) nfPublish(r);
      } catch {
        // Nunca romper el parseo original.
      }
      return data;
    };
    JSON.stringify = function (value) {
      try {
        nfPatchRequest(value);
      } catch {
        // Nunca romper el pedido original.
      }
      return realStringify.apply(JSON, arguments);
    };
  }

  if (platform === 'youtube') {
    setInterval(ytCheck, 1000);
    window.addEventListener('yt-navigate-finish', () => setTimeout(ytCheck, 300));
  }

  // ------------------------------------------------ mensajes del content script

  const loaders = { youtube: ytLoad, netflix: nfLoad, prime: pvLoad };

  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg[TAG] !== 'content') return;

    if (msg.type === 'hello') {
      for (const [key, set] of sets) post('tracks', { platform, key, ids: set.ids, tracks: set.tracks, rev: set.rev });
    } else if (msg.type === 'load') {
      const set = sets.get(msg.key);
      const info = set?.info.get(msg.trackId);
      if (!info) {
        post('loaded', { reqId: msg.reqId, ok: false, error: 'Pista desconocida' });
        return;
      }
      try {
        const { text, format } = await loaders[platform](info);
        post('loaded', { reqId: msg.reqId, ok: true, text, format });
      } catch (err) {
        post('loaded', { reqId: msg.reqId, ok: false, error: String(err?.message || err) });
      }
    } else if (platform === 'netflix' && ['seek', 'play', 'pause'].includes(msg.type)) {
      nfControl(msg);
    }
  });
})();
