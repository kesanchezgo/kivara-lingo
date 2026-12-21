# Ronda 3 — Auditoría multimedia semántica (R2 real + diseño R3)

## Qué se ha podido inspeccionar

- **Imágenes**: inspección visual real de las 7 imágenes de las notas R2 en
  las capturas de Anki Desktop (`docs/reports/anki-captures/**_back-*.png`).
  Validez de formato/bytes: `docs/reports/anki-media-audit.json` (7/7 JPEG,
  >100 bytes). La validez de formato NO implica adecuación semántica.
- **Audio**: 7/7 archivos MP3 de palabra válidos (`anki-media-audit.json`),
  duración 0.46–1.18 s, bitrate 64–193 kbps (medido con `ffprobe`). No se ha
  podido verificar acústicamente el contenido (no hay STT/escucha humana
  disponible en esta sesión): se declara limitación y se dejan los archivos
  como artefacto QA en Anki. 0 audios de oración en R2.
- **Video/fotogramas reales**: las notas R2 no llevan frame capturado del
  video; las imágenes son de proveedores de enriquecimiento
  (`kivara_<word>_img_<ts>.jpg`), aunque el campo `source` diga
  `Stranger Things · S1 E1 · Netflix` (metadato QA; no es un frame real).

## Clasificación por pieza (R2)

| Pieza | Tipo | Contenido real observado | ¿Coincide con el sentido contextual? | Problema |
|---|---|---|---|---|
| ring imagen | imagen ilustrativa de diccionario/proveedor (`kivara_ring_img_…jpg`) | Anillo de diamantes sobre fondo negro | **NO** (sentido: llamada telefónica) | Refuerza aceición joyería; contradice `A phone call.` |
| ring audio | audio de palabra (MP3, 0.62 s) | MP3 de palabra (probable TTS/proveedor; procedencia exacta no registrada en la nota) | No verificable acústicamente | — |
| bank imagen | imagen de proveedor | Bolsa de arpillera con `BANK` y billetes de dólar | **NO** (sentido: orilla del río) | Refuerza aceición financiera; contradice definición/glosa |
| bank audio | audio de palabra (0.69 s) | MP3 válido | No verificable acústicamente | — |
| run imagen | imagen de proveedor | Corredor en pista de atletismo | **NO** (sentido: dirigir empresa) | Refuerza movimiento |
| run audio | audio de palabra (0.54 s) | MP3 válido | No verificable acústicamente | — |
| talk imagen | imagen de proveedor | Escenario TED con ponentes | Parcial (charla/conversación; no específica de `talk about`) | Genérica, no contradictoria |
| talk audio | audio de palabra (0.69 s) | MP3 válido | No verificable acústicamente | — |
| turn off imagen | imagen de proveedor | Mujer en ropa interior blanca/negra sobre fondo claro | **NO** (ni dispositivo ni desagrado) | Imagen sin relación semántica |
| turn off audio | — | **ausente** | — | Falta audio de palabra |
| piece of cake imagen | — | **ausente** | — | Ausencia segura para modismo; no deja hueco visual |
| piece of cake audio | audio de palabra (1.18 s, 64 kbps) | MP3 válido | No verificable acústicamente | — |
| id imagen | imagen de proveedor | Mujer con hiyab mostrando una tarjeta de identificación | Sí (documento de identidad) | — |
| id audio | audio de palabra (0.93 s) | MP3 válido | No verificable acústicamente | — |
| wait imagen | imagen de proveedor | Persona apoyada en una pared junto a ventanal (B/N) | Parcial/genérica (espera ilustrativa) | No es frame de escena; no contradice |
| wait audio | audio de palabra (0.46 s) | MP3 válido | No verificable acústicamente | — |
| sentence audio (todas) | — | **0/8** | — | No hay audio de oración capturado en R2 |

## Causa técnica y cobertura R3

En Ronda 2 el ranking de imágenes no consultaba el `ResolvedSense` ni el
dominio del contexto; elegía por metadatos/lexical match del lema, por eso
`ring`→diamante, `bank`→bolsa de dinero y `run`→corredor. En Ronda 3 se
añadió una pasada contextual tras construir `ResolvedSense`:

- rechaza candidatos cuyos metadatos nombran un dominio conceptual en
  conflicto con el contexto (`diamond/jewelry` en llamada, `money/finance` en
  río, `runner/motion` en dirigir, `woman/lingerie` sin dominio de
  dispositivo en `turn off`);
- si hay alternativas de sentido o el token es una expresión multi-palabra,
  exige evidencia positiva (dominio compartido o término del ancla
  oración+definición) en lugar de aceptar metadatos neutros;
- degradación honesta: si ninguna imagen cualifica, el campo queda vacío (no
  se sustituye silenciosamente un frame de escena por una imagen incompatible,
  ni se publica una imagen dudosa).

Pruebas unitarias: `tests/unit/r3-semantic-coherence.test.ts` (ring/bank/run/
turn off) y las pruebas existentes de `rankImageCandidates`/idioms.

## Audio y DRM

- No se ha eludido DRM ni modificado ningún mecanismo de Widevine/Netflix.
- El audio de palabra de R2 viene del pipeline de audio de enriquecimiento/TTS
  de la extensión (MP3 normalizado); la nota no guarda el proveedor exacto,
  lo que es una carencia de procedencia a documentar (el campo `source` es la
  fuente de la tarjeta, no del audio).
- El audio de oración (captura de clip de video) no está presente en R2
  (0/8). Para R3 se pedirá al pipeline real de captura si el entorno de video
  lo permite; si no, se reportará ausente sin simularlo.
- No se puede certificar la pronunciación (variedad regional, palabra vs
  expresión vs TTS) sin escucha humana/STT; se dejan los MP3 reales y las
  duraciones como artefactos para revisión manual. Para expresiones
  multi-palabra (`piece of cake`, `turn off`) el audio debe pronunciar la
  expresión completa; no verificable acústicamente aquí.
