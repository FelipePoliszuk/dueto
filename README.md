# Dueto

![Una escena del corto Sintel con el subtítulo en inglés, su traducción debajo y el globo de la palabra "dark" abierto](docs/video.webp)

Extensión de Chrome para aprender idiomas con series y videos. Muestra dos subtítulos a la vez en YouTube, Netflix y Prime Video: el del idioma que estás aprendiendo y su traducción. La idea es parecida a Language Reactor, con una diferencia principal: elegís qué subtítulo va primero.

En YouTube está probada. En Netflix y Prime Video todavía no se probó con una cuenta real: ver [Estado por plataforma](#estado-por-plataforma).

Es un proyecto personal, sin relación con YouTube, Netflix, Amazon ni Language Reactor.

## Funciones

- Dos subtítulos sobre el video, uno arriba del otro. El orden se elige en el popup o con la tecla X mientras mirás.
- Frases cortas: el texto se vuelve a cortar en tramos de una oración (o de parte de una oración si es larga), así no quedan bloques de cuatro renglones ni frases cortadas por la mitad.
- Traducción con los subtítulos oficiales de la plataforma cuando existen en tu idioma, o traducción automática frase por frase cuando no.
- Clic en cualquier palabra del subtítulo: pausa el video y muestra la traducción, las acepciones del diccionario y un botón para escucharla. Al cerrar el globo, el video sigue.
- Palabras guardadas: el marcador del globo guarda la palabra con su traducción, la frase donde apareció y el link a ese momento del video. La lista se ve en el popup y se exporta para Anki.
- Atajos de teclado para moverse por frases.
- Si el video no tiene subtítulos en el idioma que aprendés, se traducen automáticamente desde la pista original, oración por oración.
- Los subtítulos propios del reproductor se ocultan mientras Dueto está activo, y Dueto se oculta durante los anuncios de YouTube.

## Instalación

La extensión no está publicada en la Chrome Web Store: se carga desde una carpeta.

1. Bajá `dueto.zip` de la [última versión](https://github.com/FelipePoliszuk/dueto/releases/latest) y descomprimilo.
2. Abrí `chrome://extensions`.
3. Activá el modo de desarrollador (arriba a la derecha).
4. Tocá "Cargar descomprimida" y elegí la carpeta `dueto`, la que tiene `manifest.json`. No la borres ni la muevas después: Chrome la sigue usando.
5. Fijá el ícono de Dueto en la barra para tener a mano los ajustes.

Funciona en Chrome y en los navegadores basados en Chromium: Brave, Edge y Opera. Hace falta Chrome 111 o posterior.

Para actualizarla, descomprimí el ZIP nuevo encima de la misma carpeta, tocá el botón de recargar de la extensión en `chrome://extensions` y recargá la pestaña del video. Si la cargás desde otra carpeta, Chrome la toma como una extensión distinta y empieza sin tus palabras ni tus ajustes.

## Uso

Abrí un video. Cuando Dueto carga los subtítulos muestra un aviso corto arriba del video con las pistas que eligió.

En el popup se configura:

- Estoy aprendiendo: el idioma del subtítulo principal.
- Mi idioma: el idioma de la traducción.
- Traducción: subtítulos oficiales si hay, o siempre traducción automática.
- Qué subtítulo va primero: el del idioma que aprendés o el tuyo.
- Tamaño y altura de los subtítulos.

El popup también muestra qué encontró en la pestaña actual: cuántas pistas tiene el video y cuáles se están mostrando.

### Palabras guardadas

<img src="docs/palabras.webp" alt="El popup con la lista de palabras guardadas" width="340">

Hacé clic en una palabra del subtítulo y tocá el marcador del globo. Con otro toque la sacás. El botón "Palabras" del popup abre la lista, de la más nueva a la más vieja, y si guardaste en más de un idioma se puede filtrar.

- Exportar para Anki: baja un archivo de texto que se importa desde Archivo > Importar. Adelante va la palabra con la frase original; atrás, la traducción, la frase traducida y el link al video. Cada tarjeta lleva las etiquetas `dueto` y la del idioma, por ejemplo `dueto::pl`.
- Copiar lista: copia una línea por palabra, con su traducción.

En Prime Video el link va a la página del título, sin el momento exacto.

### Atajos

| Tecla | Acción |
| --- | --- |
| A | Frase anterior |
| S | Repetir la frase actual |
| D | Frase siguiente |
| X | Invertir el orden de los subtítulos |
| Z | Mostrar u ocultar la traducción |
| Esc | Cerrar el globo de una palabra |

Los atajos solo funcionan cuando Dueto está mostrando subtítulos, y no se activan mientras escribís en un campo de texto.

## Privacidad

- Para la traducción automática, Dueto le manda a Google Translate el texto de los subtítulos, y también cada palabra en la que hacés clic. No manda el nombre ni la dirección del video.
- Las palabras que guardás quedan solo en ese navegador, en `chrome.storage.local`, junto con la frase y el link al video. Si desinstalás la extensión se borran: exportalas antes.
- Los ajustes se guardan con `chrome.storage.sync`: si tenés la sincronización de Chrome activada, viajan con tu cuenta de Google.
- La pronunciación usa las voces del navegador, y algunas pueden necesitar internet.
- No hay servidor propio, estadísticas ni registro de lo que mirás.

## Cómo funciona

```
manifest.json         Declaración de la extensión (Manifest V3)
background.js         Service worker: pedidos al traductor
page/hook.js          Corre dentro de la página y captura las pistas de cada plataforma
content/subtitles.js  Lectura de los formatos json3, WebVTT, SRT y TTML/DFXP, y corte por oraciones
content/platforms.js  Lo que cambia por plataforma del lado del content script
content/overlay.js    Capa visual: subtítulos, globo de palabras y avisos
content/main.js       Elección de pistas, sincronización, traducción y atajos
shared/languages.js   Idiomas disponibles y ajustes por defecto
shared/words.js       Palabras guardadas: claves, frase resaltada y exportación
popup/                Ventana de ajustes y lista de palabras
icons/                Íconos de la extensión
test/                 Tests de los parsers, el hook, las palabras y el manifest
```

Las plataformas no exponen los subtítulos en la página, así que `page/hook.js` se ejecuta dentro de la página (`world: "MAIN"`, al inicio de la carga) y observa los pedidos con los que el reproductor los consigue:

- YouTube: la lista de pistas sale de `getPlayerResponse()` del reproductor. Desde 2025 YouTube exige un token `pot` para descargar subtítulos, y lo genera el propio reproductor. El hook captura el pedido de subtítulos del reproductor y reusa sus parámetros de sesión para pedir cualquier otra pista del mismo video. Si los subtítulos de YouTube están apagados, los prende un momento para que el reproductor haga ese pedido y después los vuelve a apagar. Durante los anuncios el reproductor no pide subtítulos, así que la espera del token empieza a contar cuando termina el anuncio; si el token llega tarde, las pistas se vuelven a publicar y se recargan.
- Netflix: el reproductor pide un manifest con `JSON.stringify` y lee la respuesta con `JSON.parse`. El hook agrega al pedido los formatos WebVTT y DFXP y pide todos los idiomas, y de la respuesta toma `timedtexttracks`. Cambiar `video.currentTime` rompe el reproductor de Netflix, así que saltar, pausar y reanudar se hace con su API interna.
- Prime Video: el reproductor pide `GetVodPlaybackResources`; el hook busca en la respuesta `subtitleUrls` y `forcedNarrativeUrls`. Si la respuesta no los trae, repite el pedido pidiéndolos.

El hook le pasa la lista de pistas al content script con `window.postMessage`, y también descarga las pistas que le piden, porque desde la página los pedidos salen con el mismo origen y las mismas cookies que usa el reproductor.

Antes de mostrarlas, las pistas pasan por `resegment` (en `content/subtitles.js`), que arma tramos de hasta 70 caracteres:

- Si la pista trae el momento de cada palabra (los subtítulos automáticos de YouTube), se junta todo el texto y se corta por oraciones, con el tiempo exacto de la primera y la última palabra de cada tramo.
- Si no lo trae, el tiempo de cada cue se reparte entre sus palabras según el largo, y el texto se corta igual por oraciones: una oración partida entre dos cues se vuelve a unir y una cue de cuatro renglones se separa.
- Los diálogos (renglones que empiezan con guion) se muestran juntos, como vienen.
- Una oración larga se corta primero en las comas y, si sigue siendo larga, en partes parejas. Las abreviaturas (Mr., Dr., U.S., a.m.) no cuentan como fin de oración.

El content script arma las dos líneas a partir de una pista de origen:

- Si hay subtítulos en el idioma que aprendés, esa es la pista de origen. Entre varias, prefiere los subtítulos comunes, después los subtítulos para personas sordas (CC) y por último los automáticos. Los subtítulos forzados (solo carteles) se ignoran.
- Si no hay, la pista de origen es la del idioma original del video (el de los subtítulos automáticos), o si no la de tu idioma, o la que haya. La línea del idioma que aprendés es su traducción automática.
- La línea de tu idioma es la pista de origen si ya está en tu idioma, los subtítulos oficiales en tu idioma si hay y elegiste usarlos, o si no la traducción automática de la pista de origen. Los oficiales tienen sus propios tiempos y cortes, así que ahí las dos líneas pueden no coincidir oración por oración.

No se usa la traducción de YouTube (`tlang`): traduce cada renglón por separado y corta las oraciones por la mitad.

El content script sigue el tiempo del video y dibuja las dos líneas en una capa con shadow DOM sobre el rectángulo del video; en pantalla completa la capa se muda dentro del elemento que está en pantalla completa.

La capa se arma con `createElement` y nunca con `innerHTML`: YouTube exige Trusted Types y rechaza asignar HTML como texto.

La traducción automática usa el endpoint gratuito de Google Translate (`translate.googleapis.com/translate_a/single`) desde el service worker. Las frases se traducen de a 20, unidas por saltos de línea, a medida que avanza el video; si la cantidad de líneas de la respuesta no coincide, se traducen de a una.

## Estado por plataforma

- YouTube: probado en un navegador real con videos con subtítulos hechos a mano y automáticos, y con un idioma sin subtítulos (polaco) traducido desde el original.
- Netflix y Prime Video: sin probar con una cuenta. La captura sigue el método de los scripts de Tithen-Firion (ver [Créditos](#créditos)), y los tests la cubren con respuestas simuladas. Si algo falla, lo primero a revisar es si cambiaron los nombres de los campos de la respuesta o las clases CSS de `content/platforms.js`.

## Tests

```bash
npm test
```

Corren con el runner de Node (versión 18 o posterior), sin dependencias. Cubren los parsers de cada formato, el hook de las tres plataformas en un entorno simulado, la exportación de palabras y que existan todos los archivos que nombra el manifest.

```bash
npm run check
```

Revisa la sintaxis de todos los scripts.

## Versiones

GitHub corre los tests y arma el ZIP en cada pull request y en cada push a `main`. Al llegar a `main`, si cambió algo de la extensión, publica un release con `dueto.zip`. El número de versión es la cantidad de commits, así cada ZIP nuevo tiene un número más alto que el anterior. La extensión no avisa cuando hay una versión nueva.

Para trabajar con el código, cloná el repositorio y cargá esa carpeta en Chrome:

```bash
git clone https://github.com/FelipePoliszuk/dueto.git
```

## Agregar una plataforma

1. Agregar el dominio en los dos bloques de `content_scripts` de `manifest.json`.
2. En `page/hook.js`, detectar la plataforma, interceptar el pedido donde el reproductor recibe la lista de subtítulos, publicar las pistas con `publishSet` y sumar un cargador en `loaders`.
3. En `content/platforms.js`, indicar cómo encontrar el video, qué identifica al video actual, cómo detectar anuncios, qué selector tienen los subtítulos propios y cómo es el link a un momento del video.
4. Si el formato es nuevo, agregar el parser en `content/subtitles.js` con su test.

## Limitaciones conocidas

- El endpoint del traductor no es oficial: puede cambiar o limitar los pedidos si se usa mucho.
- Algunos subtítulos automáticos de YouTube vienen sin puntuación: ahí los tramos se cortan por las pausas y el largo, no por oraciones, y la traducción es más pobre.
- En Prime Video los anuncios van insertados en el mismo video; si eso corre el tiempo del video respecto de los subtítulos, se verían desfasados después de una pausa publicitaria.
- Netflix limita a veces la opción de mostrar todos los idiomas; en ese caso solo aparecen los de la región.

## Créditos

La captura de subtítulos en Netflix y Prime Video está adaptada de los [UserScripts de Tithen-Firion](https://github.com/Tithen-Firion/UserScripts), publicados con licencia MIT.

La imagen de arriba es de [Sintel](https://durian.blender.org), © Blender Foundation, con licencia [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).

## Licencia

[MIT](LICENSE)
