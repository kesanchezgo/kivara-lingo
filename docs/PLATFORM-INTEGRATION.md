# Integrar una plataforma nueva (reglas)

Cada sitio nuevo tiene que entrar por las MISMAS cuatro puertas. Si una se salta,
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
  enviar a dispositivo) y `OWN_CONTROLS[platform]` (los que implementamos
  nosotros y el sitio también tiene: imagen en imagen). Al añadir un id a
  `MediaPlatform`, TypeScript obliga a rellenar las dos tablas.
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

## 6. Verificación mínima antes de decir «está»

1. La app monta (hosts + panel) y la barra propia sustituye a la del sitio sin
   duplicar botones.
2. Con el panel abierto, el vídeo se estrecha (medir la caja del `<video>` antes
   y después).
3. Las dos superficies enseñan la MISMA segunda línea (comparar el texto de la
   placa con el del rail en el mismo cue).
4. Play/pausa, ±10 s, velocidad, bucle, auto-pausa y «Escucha primero» responden.
5. Foto + los números medidos, en el informe.
