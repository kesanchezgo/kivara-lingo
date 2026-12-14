# Integrar una plataforma nueva (reglas)

Cada sitio nuevo tiene que entrar por las MISMAS puertas. Si una se salta,
aparece un bug que ya hemos visto: el rail traduciendo por su cuenta, la barra
duplicada, o el panel tapando el vídeo. Esto es la lista, en orden.

## 1. Dónde se declara

| Pieza | Archivo | Qué se añade |
|---|---|---|
| Hosts + inyección | `manifest.json` | el host en `host_permissions` y en los DOS `content_scripts` (aislado y MAIN) |
| Detección | `src/content/platform-adapters/index.ts` | una rama por host |
| Identidad de plataforma | `src/shared/types.ts` → `MediaPlatform` | un id propio si el sitio necesita reglas propias (como `mapple`) |
| Adaptador | `src/content/platform-adapters/<sitio>.ts` | vídeo, cues, playback, media info |
| Controles del reproductor | `src/content/ui/player-controls.ts` | `NATIVE_BRIDGES` (los que sólo el sitio sabe hacer) y `OWN_CONTROLS` (los que la barra implementa y él también tiene) |
| Manías al buscar | `src/content/platform-adapters/playback.ts` | `AUTOPLAY_ON_CANPLAY`, si el sitio arranca el vídeo en cada `canplay` (§6) |

Al añadir el id a `MediaPlatform`, TypeScript señala TODAS las tablas que faltan:
`columns-css.ts`, `native-bar-slot.ts`, `cleanup-css.ts`,
`study-bar-safe-zone.ts`, `cards.ts`, `player-controls.ts`. Eso es a propósito:
son las reglas por sitio y ninguna puede quedarse sin entrada.

## 2. La segunda línea tiene UNA sola fuente

La placa la sirve `adapter.getAltCueAt(...)` y el rail lee `nativeLines`. Tienen
que leer la MISMA pista, en este orden:

1. **La pista de la plataforma** (subtitle alternativo que la plataforma ya
   entrega: cue alternativo de YouTube, DASH/MPD, el manifest de Netflix). Llega
   por el bus (`getTrackByLanguage`).
2. **La pista del propio adaptador**, cuando los subtítulos vienen de fuera
   (`getNativeTrack()` + `onNativeTrack()`; mapple.fun los descarga de un addon
   libre).
3. **Traducción automática** (la cadena de proveedores) sólo si no hay ninguna
   de las dos.

Si el rail no ve la pista 1 o 2 y la placa sí, cada superficie enseña un texto
distinto: es el bug reportado en mapple («la traducción del transcriptor es
diferente a la del vídeo»).

En español, **Latino primero**: se prefiere el archivo cuyo nombre lo diga, luego
la entrada genérica y el castellano sólo si no hay nada mejor.

## 3. La barra es NUESTRA, y no se duplica

- El sitio se declara en `OWNED_BAR_PLATFORMS` (`native-bar-slot.ts`) cuando
  tiene su propio reproductor con controles: la app pinta su barra completa
  (play, ±10 s, volumen, velocidad, pistas, episodios, rail, panel, pantalla
  completa).
- **Los controles del sitio se declaran en la TABLA**, no con literales sueltos:
  `src/content/ui/player-controls.ts` → `NATIVE_BRIDGES[platform]` (botón propio
  que despierta y pulsa el control real del sitio: episodios, ajustes, fuentes,
  enviar a dispositivo, respaldo de pantalla completa, bandera de reporte) y
  `OWN_CONTROLS[platform]` (los que implementamos nosotros y el sitio también
  tiene: imagen en imagen). Al añadir un id a `MediaPlatform`, TypeScript obliga
  a rellenar las dos tablas.
  - `TOP_BAR_BRIDGES[platform]` decide **en qué barra** vive cada puente: la de
    abajo pinta los del reproductor (episodios, pistas, siguiente…), la de
    arriba los que en el sitio están arriba (la bandera de Netflix).
  - Un puente **sólo se pinta mientras su control nativo exista** (presencia
    pegajosa por episodio, `native-controls.ts`): en una vista donde el
    reproductor no monta ese control —la vista minimizada de Netflix, medida— no
    aparece un botón muerto, y cuando lo monta, aparece solo.
  - `native-controls.ts` guarda lo único que las dos barras comparten: la
    presencia y la pulsación (despertar la fila + `click` a los 80 ms).
  - Un control que la plataforma NO tiene es `null` y la barra **no pinta el
    botón** (nada de botones muertos), en vez de caer a un selector de Netflix.
  - El CSS del chrome oculto sale de la misma declaración: `OWNED_BAR_SELECTORS`
    (`cleanup-css.ts`) + `OWNED_BAR_POPUP_SELECTORS` (los menús que viven DENTRO
    de lo que se oculta, que hay que eximir porque `visibility: hidden` se
    hereda).
  - **Si ocultas un contenedor, oculta sólo los botones si dentro vive un menú
    que abrimos**: en mapple «Fuentes de vídeo» se monta dentro del cluster de
    arriba, así que se ocultan los dos botones y NO su contenedor.
- Su fila de controles se oculta con `OWNED_BAR_SELECTORS` (`cleanup-css.ts`),
  sólo mientras la barra propia está activa. Ninguna función se ofrece dos veces.
- `PLAYER_ROOT_SELECTORS[platform]` es el contenedor del reproductor: la barra y
  las columnas se anclan ahí.

## 4. Las columnas RESERVAN espacio; nunca tapan el vídeo

- `columns-css.ts` → `RULES[platform]`: `resize` (el contenedor se estrecha con
  `width: calc(100% - Npx)`) o `shrink` (`right: Npx`, para contenedores
  absolutos). Medir en el sitio: en Netflix y mapple el que mueve el vídeo es
  `width`; en HBO/Disney/Prime, `right`.
- Si las columnas se abren sobre el vídeo, es un bug de integración, no una
  decisión de diseño: el mock y Netflix estrechan la imagen.
- `STUDY_BAR_SAFE_ZONES[platform]` da los márgenes de la barra FLOTANTE (cuando
  la propia no aplica) y los selectores del chrome que no debe tocar.

## 5. Subtítulos de fuera (addons libres)

Para sitios que no traen subtítulos (mapple.fun: su menú dice «No hay
subtítulos disponibles»):

- `src/background/external-subtitles.ts` resuelve título → id de IMDb
  (Cinemeta) y baja los subtítulos (OpenSubtitles v3 de Stremio), **sin clave**.
- El adaptador usa `createExternalSubtitleAdapter` (`external-subs.ts`) y
  expone `getNativeTrack`/`onNativeTrack` para que el rail comparta la línea.
- `parsers.ts` reconoce SRT además de VTT/TTML/JSON3.
- Si el addon no tiene ese título o ese idioma: la segunda línea cae a la cadena
  de traducción y la principal se queda sin texto (el sitio puede permitir subir
  un archivo a mano; no inventamos texto).

## 6. Buscar en pausa deja el vídeo en pausa

Medido en mapple.fun (2026-12-13): su reproductor llama a `video.play()` en
CADA `canplay` (pila: `onCanPlay` de `_next/static/chunks/…`), y todo seek
termina en `canplay`. Con eso, ±10 s, la línea de tiempo o «frase anterior» con
el vídeo en pausa lo ARRANCABAN, al revés que el prototipo.

El invariante vive en el controlador HTML5 (`playback.ts`,
`holdPauseAfterSeek`): si el vídeo estaba en pausa antes del seek y el sitio lo
arranca, se vuelve a pausar — salvo que alguien haya pedido `play()` por el
controlador desde entonces (la app encadena `seek().then(play)` en la
navegación por frases, y ahí el play gana).

Sólo se arma en las plataformas de la tabla `AUTOPLAY_ON_CANPLAY` (`playback.ts`),
no en todas: la corrección vuelve a pausar un vídeo que el sitio acaba de
arrancar, y en un sitio que NO tiene la manía podría pisar un play de verdad
del usuario durante el buffer de un seek. **Al integrar un sitio, medir esto**:
pausar, buscar, y mirar `video.paused` un segundo después; si arranca, añadirlo
a la tabla. Ojo: el adaptador tiene que pasarle su `platform` al controlador
(`createMediaPlaybackController(getVideo, { platform })`), o la fila no aplica.

## 7. Verificación mínima antes de decir «está»

1. La app monta (hosts + panel) y la barra propia sustituye a la del sitio sin
   duplicar botones.
2. Con el panel abierto, el vídeo se estrecha (medir la caja del `<video>` antes
   y después).
3. Las dos superficies enseñan la MISMA segunda línea (comparar el texto de la
   placa con la del rail en el mismo cue).
4. Play/pausa, ±10 s, velocidad, bucle, auto-pausa y «Escucha primero» responden.
5. **Cada control de la barra, con el estado del vídeo antes y después**: en
   especial «buscar en pausa sigue en pausa» (§6) y que «frase siguiente» /
   «repetir» sí reproducen (es su diseño).
6. Los puentes a los controles del sitio abren SU menú real (con texto).
7. **Guardar termina**: con el vídeo sano y con la fuente atascada, la tarjeta
   llega a Anki y el aviso de guardado se cierra (§8).
8. Foto + los números medidos, en el informe.

Dos trampas de medición, aprendidas a golpes: en una pestaña **oculta**
Chromium congela las animaciones y los diálogos del sitio se quedan en opacidad
0 (parecen «no abiertos»); y mover el ratón por encima de los subtítulos
dispara «Pausar al consultar», que pausa y luego **reanuda** el vídeo — una
sonda que pasee el ratón puede ver arrancar un vídeo que ella misma pausó.

## 8. Guardar no se queda colgado: el pase de audio va con tope

Medido en mapple.fun (2026-12-14): pulsar «Guardar» con el sitio fallando las
fuentes dejaba la fila del panel en «Guardando tarjeta… Preparando captura,
au…» y la nota **no llegaba nunca a Anki** (`added:1` vacío todavía 12 s
después). Rastreando ese camino, todas las esperas están acotadas — muestreo de
fotogramas (`captureBestFrame`), `waitForVideoTime`, el seek del controlador
(`SEEK_TIMEOUT_MS` / el puente MAIN de Netflix) y los 15 s de AnkiConnect con
`AbortController` — menos una: `await videoElement.play()`. Es la causa que
queda en pie: `play()` resuelve cuando el vídeo reproduce DE VERDAD, así que
sobre un stream atascado la promesa se queda pendiente para siempre (la fuente
caída no la rechaza, no la resuelve).

El tope vive en `src/content/ui/media-wait.ts` (`playWithinDeadline`, con
`waitForVideoTime` al lado) y el caso de agotarlo NO es un error nuevo: cae al
respaldo que el guardado ya preveía — ancla en la posición original + TTS — así
que la nota se crea igual. Fijado por `tests/unit/media-wait.test.ts` (la
carrera, el rechazo inmediato del propio `play()`, el rechazo tardío de la
promesa abandonada y que el punto de uso llame a la espera acotada).

Honesto sobre el estado: el **síntoma** (fila «Guardando…» sin llegar a Anki) y
que `play()` era el único `await` sin tope están medidos/leídos en mapple, y el
respaldo está fijado por pruebas unitarias; **la medición en vivo con una fuente
atascada sigue pendiente** (las 11 fuentes de mapple no arrancaron en todo el
2026-12-14 y en Netflix, ese mismo día, la app no recibía cues en esa sesión, así
que no había palabra que consultar). El script de medición está listo en
`qa/netflix/save-stall.mjs`: hace A) guardado normal, B) guardado con la red
cortada, C) «Deshacer» de esa fila en el panel.

**Al integrar un sitio**: cualquier operación del vídeo que el guardado ESPERE
tiene que tener tope. `play()` es la que no termina nunca cuando la fuente no
responde; no la esperes a pelo en un camino que el usuario no puede cancelar.
Los dos controladores de `playback.ts` lo llevan escrito al lado del `await`
para que la próxima plataforma no lo repita.

## 9. Netflix: la URL del TTML vive en el playgraph, y la descargamos nosotros

Medido en vivo el 2026-12-14, con los subtítulos de Netflix pintándose en
pantalla y nuestra app con **0 cues**:

| dónde se miró | qué había |
|---|---|
| `session.getTimedTextTrack()` / `getTextTrack*` | el descriptor PÚBLICO: 11 claves (`trackId`, `bcp47`, `displayName`, `trackType`, `rawTrackType`…), **ninguna URL** |
| `JSON.parse` del manifiesto (el seam del gancho) | 131 + 98 cargas grandes y **ni una** con `timedtexttracks`/`ttDownload*` |
| `…currSession.player.playback.tracks.timedTextTrack` (playgraph) | `hydrated: true`, `downloadableId` y **`urls: [{ cdnId, url }]` con tres CDNs firmados** |
| red, mientras su tapa pintaba texto | **0 peticiones** a esas URLs |
| `video.textTracks` | 0 pistas nativas |

Dos conclusiones que cuestan horas si no se miden:

1. **El reproductor no pide el TTML por la página.** Capturar esa respuesta —lo
   que hacíamos— no puede funcionar, por muy bien que esté la lista blanca. Se
   descarga NOSOTROS con el `fetch` original, sin credenciales: esa URL responde
   200 `text/xml` (163 678 B de TTML IMSC 1.1, 953 cues en el episodio medido).
2. **El descriptor público es el camino muerto** (ya estaba escrito en el código
   para la hidratación; el error fue medirlo a él). La URL está en el playgraph.

El flujo (`syncManifest`, mundo MAIN) recuerda las tres URLs en la lista blanca
y, si nadie ha entregado la fuente, sondea la pista hidratada (≤ 6 s), la
descarga y la publica como pista fuente con el idioma de la PISTA (no el
`xml:lang` del documento). El pedido va en la MISMA llamada diferida que ya
existía: PR #177 prohíbe tráfico Cadmium al inicio.

**Al integrar un sitio**: si el texto de los subtítulos lo pinta el reproductor
pero no lo pide por la red, no hay nada que capturar — hay que buscar la URL
firmada en el objeto del reproductor y descargarla. Y medir el sitio, no el
descriptor que parece más cómodo.
