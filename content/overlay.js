// Capa que dibuja los dos subtítulos sobre el video, el globo con la traducción
// de una palabra y los avisos cortos. Vive en un shadow DOM para que los
// estilos de la plataforma no la toquen, con position: fixed sobre el
// rectángulo del video. En pantalla completa se muda dentro del elemento que
// está en pantalla completa, porque es lo único que se ve.
(function () {
  const D = (globalThis.Dueto = globalThis.Dueto || {});

  const CSS = `
    .frame {
      position: absolute;
      left: 0;
      top: 0;
      width: 0;
      height: 0;
      pointer-events: none;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      --size: 24px;
      --scale: 1;
      --bottom: 10%;
    }
    .stack {
      position: absolute;
      left: 4%;
      right: 4%;
      bottom: var(--bottom);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: calc(var(--size) * var(--scale) * 0.22);
    }
    .stack[hidden], .popup[hidden], .toast[hidden] { display: none; }
    .line {
      max-width: 100%;
      text-align: center;
      line-height: 1.34;
    }
    .box {
      pointer-events: auto;
      white-space: pre-line;
      padding: 0.06em 0.42em;
      border-radius: 0.24em;
      background: rgba(10, 10, 14, 0.8);
      -webkit-box-decoration-break: clone;
      box-decoration-break: clone;
      text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
    }
    .learn {
      font-size: calc(var(--size) * var(--scale));
      font-weight: 600;
      color: #ffffff;
    }
    .native {
      font-size: calc(var(--size) * var(--scale) * 0.86);
      font-weight: 500;
      color: #ffd978;
    }
    .pending { opacity: 0.55; }
    .w {
      cursor: pointer;
      border-radius: 0.18em;
      transition: background-color 0.12s;
    }
    .w:hover { background: rgba(255, 255, 255, 0.22); }
    .w.selected { background: rgba(255, 217, 120, 0.38); }

    .popup {
      position: absolute;
      box-sizing: border-box;
      width: min(320px, 92%);
      max-height: 60%;
      overflow: auto;
      pointer-events: auto;
      background: #17171d;
      color: #f2f2f5;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 12px;
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.55);
      padding: 12px 14px 14px;
      font-size: max(14px, calc(var(--size) * 0.55));
      line-height: 1.4;
    }
    .head {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
    }
    .word {
      flex: 1;
      font-weight: 700;
      font-size: 1.15em;
      overflow-wrap: anywhere;
    }
    .icon {
      all: unset;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      border-radius: 8px;
      color: #c9c9d1;
    }
    .icon:hover { background: rgba(255, 255, 255, 0.1); color: #fff; }
    .icon svg { width: 18px; height: 18px; }
    .icon:focus-visible { outline: 2px solid #ffd978; }
    .icon:disabled { opacity: 0.35; cursor: default; background: none; }
    .icon[aria-pressed="true"] { color: #ffd978; }
    .icon[aria-pressed="true"] svg { fill: currentColor; }
    .main {
      color: #ffd978;
      font-size: 1.1em;
      font-weight: 600;
    }
    .muted { color: #9a9aa6; }
    .dict { margin-top: 8px; display: grid; gap: 6px; }
    .pos {
      font-size: 0.78em;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #9a9aa6;
    }
    .terms { color: #e4e4ea; }

    .toast {
      position: absolute;
      top: 7%;
      left: 50%;
      transform: translateX(-50%);
      max-width: 80%;
      background: rgba(10, 10, 14, 0.88);
      color: #fff;
      padding: 7px 16px;
      border-radius: 999px;
      font-size: max(13px, calc(var(--size) * 0.55));
      text-align: center;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  `;

  const SPEAKER = ['M11 5 6 9H3v6h3l5 4z', 'M15.5 8.5a5 5 0 0 1 0 7', 'M18.5 5.5a9 9 0 0 1 0 13'];
  const CLOSE = ['M6 6l12 12M18 6 6 18'];
  const BOOKMARK = ['M6 4h12v16l-6-4.5L6 20z'];

  // Palabras con letras, marcas y números, incluidas contracciones (don't) y
  // compuestas con guion (well-known).
  const WORD = /[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu;

  function tokenize(text) {
    const out = [];
    let last = 0;
    for (const m of text.matchAll(WORD)) {
      if (m.index > last) out.push({ text: text.slice(last, m.index), word: false });
      out.push({ text: m[0], word: true });
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push({ text: text.slice(last), word: false });
    return out;
  }

  // Todo el DOM se arma con createElement: YouTube exige Trusted Types y
  // rechaza que se le asigne HTML como texto.
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function icon(paths) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    for (const d of paths) {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  function iconButton(paths, title) {
    const button = el('button', 'icon');
    button.title = title;
    button.setAttribute('aria-label', title);
    button.append(icon(paths));
    return button;
  }

  D.createOverlay = function ({ onWord, onPopupClose, onToggleSave }) {
    const host = document.createElement('dueto-overlay');
    host.setAttribute(
      'style',
      'all: initial; position: fixed; inset: 0; display: none; pointer-events: none; z-index: 2147483647;',
    );
    const shadow = host.attachShadow({ mode: 'open' });
    const style = el('style', null, CSS);
    const frame = el('div', 'frame');
    const stack = el('div', 'stack');
    const popup = el('div', 'popup');
    const toastEl = el('div', 'toast');
    stack.hidden = popup.hidden = toastEl.hidden = true;
    frame.append(stack, popup, toastEl);
    shadow.append(style, frame);

    // Los clics sobre los subtítulos no tienen que llegar al reproductor, que
    // los usaría para pausar o pasar a pantalla completa.
    for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend']) {
      host.addEventListener(type, (e) => e.stopPropagation());
    }

    let selectedWord = null;
    let popupPos = null;
    let lastRect = '';
    let toastTimer = 0;

    stack.addEventListener('click', (e) => {
      const word = e.target.closest?.('.w');
      if (!word) return;
      selectedWord?.classList.remove('selected');
      selectedWord = word;
      word.classList.add('selected');
      onWord(word.textContent, word);
    });

    // Un clic fuera del globo lo cierra (salvo que sea en otra palabra, que lo reemplaza).
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (popup.hidden) return;
        const path = e.composedPath();
        if (path.includes(popup) || path.some((n) => n.classList?.contains('w'))) return;
        closePopup();
      },
      true,
    );

    function attach() {
      const fs = document.fullscreenElement;
      const parent = fs && fs !== document.documentElement && !(fs instanceof HTMLVideoElement) ? fs : document.body;
      if (parent && host.parentNode !== parent) parent.appendChild(host);
      host.style.display = 'block';
    }

    function detach() {
      host.style.display = 'none';
    }

    function place(r) {
      const key = `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
      if (key === lastRect) return;
      lastRect = key;
      frame.style.left = `${r.left}px`;
      frame.style.top = `${r.top}px`;
      frame.style.width = `${r.width}px`;
      frame.style.height = `${r.height}px`;
      frame.style.setProperty('--size', `${Math.min(46, Math.max(15, r.height * 0.042))}px`);
    }

    // lines: [{ role: 'learn' | 'native', text, clickable, pending }] en el orden en que se muestran.
    function render({ lines, scale, bottom }) {
      frame.style.setProperty('--scale', String(scale));
      frame.style.setProperty('--bottom', `${bottom}%`);
      stack.textContent = '';
      selectedWord = null;
      for (const line of lines) {
        if (!line.text && !line.pending) continue;
        const row = el('div', `line ${line.role}`);
        const box = el('span', 'box');
        if (!line.text) {
          box.classList.add('pending');
          box.textContent = '…';
        } else if (line.clickable) {
          for (const tok of tokenize(line.text)) {
            box.append(tok.word ? el('span', 'w', tok.text) : tok.text);
          }
        } else {
          box.textContent = line.text;
        }
        row.append(box);
        stack.append(row);
      }
      stack.hidden = !stack.childElementCount;
    }

    function hideSubtitles() {
      stack.hidden = true;
    }

    function positionPopup() {
      if (!popupPos) return;
      const fw = frame.clientWidth;
      const width = Math.min(320, fw * 0.92);
      const left = Math.min(Math.max(popupPos.x - width / 2, 8), Math.max(8, fw - width - 8));
      popup.style.left = `${left}px`;
      popup.style.bottom = `${Math.max(8, frame.clientHeight - popupPos.y + 10)}px`;
    }

    // data: { word, lang, state: 'loading' | 'ok' | 'error', translation, dict, error, saved }
    function showPopup(anchor, data) {
      if (anchor) {
        const fr = frame.getBoundingClientRect();
        const ar = anchor.getBoundingClientRect();
        popupPos = { x: ar.left + ar.width / 2 - fr.left, y: ar.top - fr.top };
      }
      popup.textContent = '';
      const head = el('div', 'head');
      head.append(el('span', 'word', data.word));
      // Se puede guardar recién cuando está la traducción, pero sacar siempre.
      const save = iconButton(BOOKMARK, data.saved ? 'Sacar de mis palabras' : 'Guardar palabra');
      save.setAttribute('aria-pressed', String(!!data.saved));
      save.disabled = !data.saved && !(data.state === 'ok' && data.translation);
      save.addEventListener('click', onToggleSave);
      const speak = iconButton(SPEAKER, 'Escuchar');
      speak.addEventListener('click', () => {
        const u = new SpeechSynthesisUtterance(data.word);
        if (data.lang) u.lang = data.lang;
        speechSynthesis.cancel();
        speechSynthesis.speak(u);
      });
      const close = iconButton(CLOSE, 'Cerrar');
      close.addEventListener('click', closePopup);
      head.append(save, speak, close);
      popup.append(head);

      if (data.state === 'loading') {
        popup.append(el('div', 'muted', 'Traduciendo…'));
      } else if (data.state === 'error') {
        popup.append(el('div', 'muted', data.error || 'No se pudo traducir'));
      } else {
        popup.append(el('div', 'main', data.translation || '—'));
        if (data.dict?.length) {
          const dict = el('div', 'dict');
          for (const entry of data.dict) {
            const item = el('div');
            item.append(el('div', 'pos', entry.pos), el('div', 'terms', entry.terms.join(', ')));
            dict.append(item);
          }
          popup.append(dict);
        }
      }
      popup.hidden = false;
      positionPopup();
    }

    function closePopup() {
      if (popup.hidden) return;
      popup.hidden = true;
      popupPos = null;
      selectedWord?.classList.remove('selected');
      selectedWord = null;
      onPopupClose();
    }

    function toast(message, ms = 2200) {
      toastEl.textContent = message;
      toastEl.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastEl.hidden = true;
      }, ms);
    }

    return {
      attach,
      detach,
      place,
      render,
      hideSubtitles,
      showPopup,
      closePopup,
      popupOpen: () => !popup.hidden,
      toast,
    };
  };
})();
