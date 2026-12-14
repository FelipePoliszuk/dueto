// Idiomas que se ofrecen en los ajustes. Lo usan el popup y el content script.
(function () {
  const D = (globalThis.Dueto = globalThis.Dueto || {});

  D.languages = [
    ['en', 'Inglés'],
    ['es', 'Español'],
    ['pt', 'Portugués'],
    ['fr', 'Francés'],
    ['de', 'Alemán'],
    ['it', 'Italiano'],
    ['pl', 'Polaco'],
    ['nl', 'Neerlandés'],
    ['sv', 'Sueco'],
    ['ru', 'Ruso'],
    ['uk', 'Ucraniano'],
    ['tr', 'Turco'],
    ['el', 'Griego'],
    ['ar', 'Árabe'],
    ['he', 'Hebreo'],
    ['hi', 'Hindi'],
    ['ja', 'Japonés'],
    ['ko', 'Coreano'],
    ['zh', 'Chino'],
    ['ca', 'Catalán'],
  ].map(([code, name]) => ({ code, name }));

  D.langName = function (code) {
    const primary = String(code || '').toLowerCase().split('-')[0];
    return D.languages.find((l) => l.code === primary)?.name || code;
  };

  D.DEFAULT_SETTINGS = {
    enabled: true,
    learnLang: 'en',
    nativeLang: 'es',
    // Qué subtítulo va arriba: 'learn' (el idioma que se aprende) o 'native'.
    first: 'learn',
    showNative: true,
    // 'auto': usa los subtítulos de la plataforma en tu idioma si existen;
    // 'machine': siempre traduce automáticamente la pista que estás aprendiendo.
    translation: 'auto',
    fontScale: 1,
    bottom: 12,
  };
})();
