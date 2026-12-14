// Lectura de los formatos de subtítulos que usan las plataformas:
// json3 (YouTube), WebVTT (Netflix) y TTML/DFXP (Netflix y Prime Video).
// Todos devuelven [{ start, end, text }] en segundos, ordenados por inicio.
// No usa el DOM, así que también corre en Node para los tests.
(function (root) {
  const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '' };

  function decodeEntities(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
      if (entity[0] === '#') {
        const hex = entity[1] === 'x' || entity[1] === 'X';
        const code = hex ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      const value = NAMED_ENTITIES[entity.toLowerCase()];
      return value === undefined ? match : value;
    });
  }

  function cleanText(s) {
    return s
      .replace(/[‎‏‪-‮]/g, '')
      .replace(/[ \t ]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{2,}/g, '\n')
      .trim();
  }

  // Ordena, descarta cues vacías y junta las que comparten el mismo tiempo
  // (dos personas hablando a la vez suelen venir como dos cues paralelas).
  function finalize(cues, { clampOverlaps = false } = {}) {
    const valid = cues
      .filter((c) => c.text && Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const out = [];
    for (const c of valid) {
      const prev = out[out.length - 1];
      if (prev && Math.abs(prev.start - c.start) < 0.01 && Math.abs(prev.end - c.end) < 0.01) {
        if (prev.text !== c.text) {
          prev.text += `\n${c.text}`;
          if (prev.words && c.words) prev.words = prev.words.concat(c.words);
          else delete prev.words;
        }
        continue;
      }
      if (prev && prev.text === c.text && c.start - prev.end < 0.05) {
        prev.end = Math.max(prev.end, c.end);
        continue;
      }
      const cue = { start: c.start, end: c.end, text: c.text };
      if (c.words) cue.words = c.words;
      out.push(cue);
    }
    if (clampOverlaps) {
      for (let i = 0; i < out.length - 1; i++) {
        if (out[i].end > out[i + 1].start) out[i].end = Math.max(out[i].start + 0.01, out[i + 1].start);
      }
    }
    return out;
  }

  // ------------------------------------------------------------ YouTube json3

  function parseJson3(input) {
    const data = typeof input === 'string' ? JSON.parse(input) : input;
    const events = data.events || [];
    const cues = [];
    for (const ev of events) {
      if (!ev.segs) continue;
      const text = cleanText(ev.segs.map((s) => s.utf8 || '').join(''));
      if (!text) continue;
      const start = (ev.tStartMs || 0) / 1000;
      const cue = { start, end: start + (ev.dDurationMs || 0) / 1000, text };
      // Los subtítulos automáticos traen el momento de cada palabra.
      if (ev.segs.some((s) => s.tOffsetMs !== undefined)) {
        cue.words = ev.segs
          .map((s) => ({ text: (s.utf8 || '').trim(), start: start + (s.tOffsetMs || 0) / 1000 }))
          .filter((w) => w.text);
      }
      cues.push(cue);
    }
    // Los subtítulos automáticos vienen en una ventana que se desplaza: cada
    // línea dura hasta que la tapa la siguiente.
    const automatic = events.some((ev) => ev.segs && ev.segs.some((s) => s.tOffsetMs !== undefined));
    return finalize(cues, { clampOverlaps: automatic });
  }

  // ------------------------------------------------------------- WebVTT / SRT

  function parseClock(s) {
    const m = s.trim().replace(',', '.').match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
    if (!m) return NaN;
    return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + parseFloat(m[3]);
  }

  function parseVtt(text) {
    const cues = [];
    for (const block of text.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
      const lines = block.split('\n');
      const timing = lines.findIndex((l) => l.includes('-->'));
      if (timing < 0) continue;
      const [a, b] = lines[timing].split('-->');
      const body = lines.slice(timing + 1).join('\n').replace(/<[^>]*>/g, '');
      cues.push({
        start: parseClock(a),
        end: parseClock((b || '').trim().split(/\s+/)[0]),
        text: cleanText(decodeEntities(body)),
      });
    }
    return finalize(cues);
  }

  // --------------------------------------------------------------- TTML/DFXP

  function attr(attrs, name) {
    const m = attrs.match(new RegExp(`(?:^|\\s)(?:[\\w-]+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
    return m ? (m[1] ?? m[2]) : null;
  }

  function parseTtmlTime(value, ctx) {
    if (value == null) return NaN;
    const v = value.trim();
    let m = v.match(/^(\d+(?:\.\d+)?)(h|ms|m|s|f|t)$/);
    if (m) {
      const n = parseFloat(m[1]);
      switch (m[2]) {
        case 'h':
          return n * 3600;
        case 'm':
          return n * 60;
        case 's':
          return n;
        case 'ms':
          return n / 1000;
        case 'f':
          return n / ctx.frameRate;
        default:
          return n / ctx.tickRate;
      }
    }
    m = v.match(/^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)(?::(\d+(?:\.\d+)?))?$/);
    if (m) {
      const frames = m[4] ? parseFloat(m[4]) / ctx.frameRate : 0;
      return Number(m[1]) * 3600 + Number(m[2]) * 60 + parseFloat(m[3]) + frames;
    }
    return NaN;
  }

  function ttmlText(inner) {
    const withBreaks = inner
      .replace(/\s+/g, ' ')
      .replace(/<(?:[\w-]+:)?br\b[^>]*>/g, '\n')
      .replace(/<[^>]*>/g, '');
    return cleanText(decodeEntities(withBreaks));
  }

  function ttmlCue(attrs, inner, ctx) {
    const start = parseTtmlTime(attr(attrs, 'begin'), ctx);
    let end = parseTtmlTime(attr(attrs, 'end'), ctx);
    if (!Number.isFinite(end)) end = start + parseTtmlTime(attr(attrs, 'dur'), ctx);
    return { start, end, text: ttmlText(inner) };
  }

  function parseTtml(text) {
    const head = text.match(/<(?:[\w-]+:)?tt\b([^>]*)>/);
    const rootAttrs = head ? head[1] : '';
    let frameRate = parseFloat(attr(rootAttrs, 'frameRate')) || 30;
    const multiplier = (attr(rootAttrs, 'frameRateMultiplier') || '').split(/\s+/).map(Number);
    if (multiplier.length === 2 && multiplier[0] > 0 && multiplier[1] > 0) {
      frameRate = (frameRate * multiplier[0]) / multiplier[1];
    }
    const tickRate = parseFloat(attr(rootAttrs, 'tickRate')) || (attr(rootAttrs, 'frameRate') ? frameRate : 1);
    const ctx = { frameRate, tickRate };

    const cues = [];
    const paragraph = /<((?:[\w-]+:)?p)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1\s*>)/g;
    let m;
    while ((m = paragraph.exec(text))) {
      const [, , attrs, inner = ''] = m;
      if (attr(attrs, 'begin') != null) {
        cues.push(ttmlCue(attrs, inner, ctx));
        continue;
      }
      // Algunos archivos ponen los tiempos en cada <span> en lugar del <p>.
      const span = /<((?:[\w-]+:)?span)\b([^>]*?)>([\s\S]*?)<\/\1\s*>/g;
      let s;
      while ((s = span.exec(inner))) {
        if (attr(s[2], 'begin') != null) cues.push(ttmlCue(s[2], s[3], ctx));
      }
    }
    return finalize(cues);
  }

  // ------------------------------------------------------------ tramos cortos
  //
  // Cada plataforma corta el texto a su manera: los subtítulos automáticos de
  // YouTube vienen en pedazos de renglón que cortan las frases por la mitad,
  // otras pistas traen bloques de cuatro renglones y las traducciones de
  // YouTube siguen los cortes del original. Para leer y traducir de a una idea,
  // el texto se vuelve a cortar en tramos de una oración, o de una parte de
  // oración si es larga.

  const MAX_CHARS = 70; // largo máximo de un tramo
  const MIN_CHARS = 14; // un tramo más corto se junta con el siguiente
  const PAUSE = 2.5; // segundos entre palabras que cortan la frase aunque no haya punto

  const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'sr', 'sra', 'srta', 'st', 'vs', 'etc', 'jr', 'prof']);

  function isSentenceEnd(token) {
    // Siglas y abreviaturas con puntos internos: U.S., a.m., e.g.
    if (/^(?:\p{L}\.)+["'”’»)\]]*$/u.test(token)) return false;
    const m = token.match(/([\p{L}\p{N}]*)([.!?…。！？]+)["'”’»)\]]*$/u);
    if (!m) return false;
    if (m[2] === '.' && (ABBREVIATIONS.has(m[1].toLowerCase()) || /^\p{Lu}$/u.test(m[1]))) return false;
    return true;
  }

  const isClauseEnd = (token) => /[,;:—–]["'”’»)\]]*$/.test(token);

  const width = (tokens) => tokens.reduce((n, t) => n + t.text.length, 0) + Math.max(0, tokens.length - 1);

  // Palabras de una cue sin tiempos propios: el tiempo se reparte según el largo.
  function plainTokens(cue) {
    const words = cue.text.split(/\s+/).filter(Boolean);
    const total = words.reduce((n, w) => n + w.length + 1, 0);
    const duration = cue.end - cue.start;
    let acc = 0;
    return words.map((text) => {
      const start = cue.start + (duration * acc) / total;
      acc += text.length + 1;
      return { text, start, end: cue.start + (duration * acc) / total };
    });
  }

  function timedTokens(cue) {
    return cue.words.map((w, i) => ({ text: w.text, start: w.start, end: i < cue.words.length - 1 ? cue.words[i + 1].start : cue.end }));
  }

  function sentences(tokens) {
    const out = [];
    let cur = [];
    tokens.forEach((t, i) => {
      cur.push(t);
      const next = tokens[i + 1];
      if (!next || isSentenceEnd(t.text) || next.start - t.start > PAUSE) {
        out.push(cur);
        cur = [];
      }
    });
    return out;
  }

  // Parte en tramos de largo parecido.
  function balance(tokens) {
    const parts = Math.ceil(width(tokens) / MAX_CHARS);
    const target = width(tokens) / parts;
    const out = [];
    let cur = [];
    for (const t of tokens) {
      if (cur.length && out.length < parts - 1 && width(cur) + 1 + t.text.length / 2 > target) {
        out.push(cur);
        cur = [];
      }
      cur.push(t);
    }
    out.push(cur);
    return out;
  }

  // Una oración larga se corta primero en las comas y, si un pedazo sigue
  // siendo largo, en partes parejas.
  function splitLong(tokens) {
    if (width(tokens) <= MAX_CHARS) return [tokens];
    const clauses = [];
    let cur = [];
    for (const t of tokens) {
      cur.push(t);
      if (isClauseEnd(t.text)) {
        clauses.push(cur);
        cur = [];
      }
    }
    if (cur.length) clauses.push(cur);
    const packed = [];
    cur = [];
    for (const clause of clauses) {
      if (cur.length && width(cur) + 1 + width(clause) > MAX_CHARS) {
        packed.push(cur);
        cur = [];
      }
      cur = cur.concat(clause);
    }
    if (cur.length) packed.push(cur);
    return packed.flatMap((p) => (width(p) <= MAX_CHARS ? [p] : balance(p)));
  }

  function mergeShort(pieces) {
    const out = [];
    for (const piece of pieces) {
      const prev = out[out.length - 1];
      if (
        prev &&
        width(prev) < MIN_CHARS &&
        width(prev) + 1 + width(piece) <= MAX_CHARS &&
        piece[0].start - prev[prev.length - 1].start <= PAUSE
      ) {
        out[out.length - 1] = prev.concat(piece);
      } else {
        out.push(piece);
      }
    }
    return out;
  }

  function toCues(pieces) {
    const cues = pieces.map((p) => ({
      start: p[0].start,
      end: p[p.length - 1].end,
      text: p.map((t) => t.text).join(' '),
    }));
    // Sin huecos cortos entre tramos (parpadea) y sin superposiciones.
    for (let i = 0; i < cues.length - 1; i++) {
      if (cues[i + 1].start - cues[i].end < 0.6) cues[i].end = cues[i + 1].start;
    }
    return cues.filter((c) => c.end > c.start);
  }

  function regroup(tokens) {
    return toCues(mergeShort(sentences(tokens).flatMap(splitLong)));
  }

  // Diálogo: renglones que empiezan con guion, uno por persona. Se muestran
  // juntos, como los armó quien hizo los subtítulos.
  function isDialogue(text) {
    const lines = text.split('\n');
    return lines.length > 1 && lines.every((l) => /^\s*[-–—]/.test(l));
  }

  // Arma el texto corrido de toda la pista y lo corta por oraciones. Las
  // palabras usan su propio tiempo si la pista lo trae (subtítulos automáticos
  // de YouTube); si no, el de cada cue se reparte según el largo.
  function resegment(cues) {
    const out = [];
    let tokens = [];
    const flush = () => {
      if (tokens.length) out.push(...regroup(tokens));
      tokens = [];
    };
    cues.forEach((c, i) => {
      const next = cues[i + 1];
      // Una cue que se pisa con la siguiente (ventana que se desplaza) termina
      // donde empieza la otra, para que las palabras queden en orden.
      const cue = next && next.start > c.start && next.start < c.end ? { ...c, end: next.start } : c;
      if (isDialogue(c.text)) {
        flush();
        out.push({ start: cue.start, end: cue.end, text: c.text });
        return;
      }
      tokens.push(...(c.words ? timedTokens(cue) : plainTokens(cue)));
    });
    flush();
    return out;
  }

  // ------------------------------------------------------------------ general

  function parseSubtitles(text, format) {
    const t = String(text).replace(/^﻿/, '');
    if (/^\s*\{/.test(t)) return parseJson3(t);
    if (/^\s*WEBVTT/.test(t)) return parseVtt(t);
    if (/<(?:[\w-]+:)?tt[\s>]/.test(t)) return parseTtml(t);
    if (format === 'json3') return parseJson3(t);
    if (format === 'ttml') return parseTtml(t);
    if (t.includes('-->')) return parseVtt(t);
    throw new Error('Formato de subtítulos desconocido');
  }

  // Índice de la última cue que empieza antes de t, o -1.
  function lastStartedIndex(cues, t) {
    let lo = 0;
    let hi = cues.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= t) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  }

  // Cues que se están mostrando en el instante t (puede haber más de una).
  function activeIndices(cues, t) {
    const out = [];
    const last = lastStartedIndex(cues, t);
    for (let i = last; i >= 0 && i > last - 6; i--) {
      if (cues[i].end > t) out.unshift(i);
    }
    return out;
  }

  const api = {
    parseSubtitles,
    parseJson3,
    parseVtt,
    parseTtml,
    resegment,
    decodeEntities,
    lastStartedIndex,
    activeIndices,
  };

  root.Dueto = root.Dueto || {};
  root.Dueto.subs = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
