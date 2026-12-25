// Lo que cambia de una plataforma a otra del lado del content script: cómo
// encontrar el video, qué identifica al video actual, cómo detectar anuncios,
// qué elementos son los subtítulos propios del reproductor, que se ocultan, y
// cómo es el link a un momento del video (linkAt, para las palabras guardadas).
(function () {
  const D = (globalThis.Dueto = globalThis.Dueto || {});

  function largestVideo(scope) {
    let best = null;
    let bestArea = 0;
    for (const video of (scope || document).querySelectorAll('video')) {
      if (video.readyState === 0) continue;
      const r = video.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) {
        best = video;
        bestArea = area;
      }
    }
    return best;
  }

  const platforms = {
    youtube: {
      name: 'YouTube',
      findVideo() {
        if (location.pathname !== '/watch') return null;
        return document.querySelector('#movie_player video.html5-main-video') || document.querySelector('#movie_player video');
      },
      videoKey() {
        return new URLSearchParams(location.search).get('v') || '';
      },
      linkAt(seconds) {
        return { url: `https://www.youtube.com/watch?v=${this.videoKey()}&t=${Math.floor(seconds)}s`, timed: true };
      },
      isAd() {
        return !!document.querySelector('#movie_player.ad-showing');
      },
      nativeCaptions: ['.ytp-caption-window-container'],
      controlViaPage: false,
    },

    netflix: {
      name: 'Netflix',
      findVideo() {
        if (!location.pathname.startsWith('/watch')) return null;
        return largestVideo(document.querySelector('.watch-video')) || largestVideo();
      },
      videoKey() {
        return (location.pathname.match(/\/watch\/(\d+)/) || [])[1] || '';
      },
      linkAt(seconds) {
        return { url: `https://www.netflix.com/watch/${this.videoKey()}?t=${Math.floor(seconds)}`, timed: true };
      },
      isAd() {
        return false;
      },
      nativeCaptions: ['.player-timedtext'],
      controlViaPage: true,
    },

    prime: {
      name: 'Prime Video',
      findVideo() {
        const player = document.querySelector('.webPlayerSDKContainer, #dv-web-player');
        return largestVideo(player) || null;
      },
      // El id de la URL no coincide con el del reproductor: se usa la última
      // lista de pistas recibida.
      videoKey() {
        return '';
      },
      // Prime Video no tiene un link documentado a un momento: va a la página del título.
      linkAt() {
        return { url: `${location.origin}${location.pathname}`, timed: false };
      },
      isAd() {
        return !!document.querySelector('.atvwebplayersdk-ad-timer-text, .atvwebplayersdk-adtimeindicator-text');
      },
      nativeCaptions: ['.atvwebplayersdk-captions-overlay'],
      controlViaPage: false,
    },
  };

  D.detectPlatform = function (hostname) {
    if (/(^|\.)youtube\.com$/.test(hostname)) return { id: 'youtube', ...platforms.youtube };
    if (/(^|\.)netflix\.com$/.test(hostname)) return { id: 'netflix', ...platforms.netflix };
    if (/(^|\.)(primevideo|amazon)\./.test(hostname)) return { id: 'prime', ...platforms.prime };
    return null;
  };
})();
