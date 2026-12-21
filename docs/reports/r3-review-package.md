# Ronda 3 — Paquete de revisión independiente

Este documento inventaría los artefactos producidos en la ronda para que un
revisor externo pueda auditar sin acceso a la máquina ni a datos privados. No
contiene secretos, credenciales, API keys, perfiles de navegador, colecciones
Anki privadas ni datos personales: las notas exportadas son las 8+15 notas QA
sintéticas de los mazos `Kivara QA R2` y `Kivara QA R3`, con identificadores y
campos de tarjeta; las capturas son recortes de la ventana Preview de Anki
(no de pantalla completa).

## 1. Baseline y commits

- Baseline de Ronda 2: `9297988` (main); rama actual
  `feat/semantic-coherence-round2`; commits previos de R2: `c31f8aa`,
  `8d8270e`, `3034633`.
- Los cambios de Ronda 3 se registran en un commit local sobre la rama (sin
  push ni merge a `main`); `git status --short` y el diff/stat frente a
  `9297988` están en `docs/reports/r3-git-state.md`.

## 2. Código evaluador y corpus

- `tests/probes/golden-benchmark.probe.ts` — evaluador original (intacto).
- `tests/probes/golden-per-case.probe.ts` — re-ejecución con detalle por caso
  (mismas fórmulas originales).
- `tests/probes/r3-modes.probe.ts` — matriz de modos + metodología revisada.
- `scripts/build-golden-corpus.ts` + `tests/golden/subtitles-corpus.json` —
  corpus v1 (200 casos, intacto, versionado).
- `scripts/build-r3-independent-corpus.mjs` +
  `tests/golden/independent-corpus-r3.json` — corpus R3 (119 casos sintéticos,
  95 dev / 24 eval, CC0, `same-agent-annotated`, revisión humana pendiente).
- `docs/reports/r3-evaluator-audit.md` — auditoría del evaluador (fórmulas
  exactas, 14 preguntas, defectos).
- `docs/reports/r3-failures.md` / `r3-failures.json` — clasificación A–P de
  todos los fallos (73 Top-1, 142 definición, 2 otros) con detalle por caso.
- `docs/reports/r3-modes-matrix.md` — matriz de modos y respuestas Fase 4.
- `docs/reports/r3-performance.md` — etapas de rendimiento y optimizaciones.
- `docs/reports/r3-wsd-audit.md` — auditoría WSD, frases adversarias, procedencia de nativeHint.
- `docs/reports/r3-final-report.md` — informe final de 21 secciones.

## 3. Informes de benchmark por modo (JSON)

- `docs/reports/golden-benchmark-offline-all.json` (R2 original, intacto).
- `docs/reports/golden-benchmark-full-all.json` (R2 original, intacto).
- `docs/reports/golden-per-case-full-baseline.json` (R3 baseline con
  metodología original, 200 filas).
- `docs/reports/r3-mode-local-all.json` (local, offline real).
- `docs/reports/r3-mode-bundled-all.json` (bundled, offline real).
- `docs/reports/r3-mode-bundled-wordnet-all.json`.
- `docs/reports/r3-mode-bundled-yomitan-all.json`.
- `docs/reports/r3-mode-standard-all.json` (Standard con red).
- `docs/reports/r3-mode-vip-all.json` (VIP real `enabled: true`).
- `docs/reports/r3-corpus-r3-bundled.json` (corpus R3, bundled).
- `docs/reports/r3-corpus-r3-standard.json` (corpus R3, Standard con red).
- `docs/reports/r3-final-report.md` (informe final 21 secciones).

## 4. Auditoría léxica y multimedia

- `docs/reports/lexicon-audit.json` (R2).
- `docs/reports/anki-media-audit.json` (R2, formatos/bytes).
- `docs/reports/anki-r2-notes.json` (8 notas R2, campos y distribución).
- `docs/reports/anki-r3-notes.json` (15 notas R3, campos y procedencia).
- `docs/reports/r2-multimedia-audit.md` (contenido visual real, audio medido
  con ffprobe, limitaciones de escucha).

## 5. Evidencia visual real de Anki Desktop

Directorio `docs/reports/anki-captures/`:

- R2 claro y oscuro, anverso/reverso de las 8 tarjetas:
  `anki-r2-{ring,bank,run,talk,turn-off,piece-of-cake,id,wait}-{front,back}-{light,dark}.png`.
- R2 `ring` con definición y traducción reveladas (hover real):
  `anki-r2-ring-back-definition-revealed.png`,
  `anki-r2-ring-back-translation-revealed.png`.
- R3 (15 tarjetas) anverso/reverso reales desde Preview:
  `anki-r3-{ring-llamada,ring-anillo,bank-orilla,bank-banco,run-dirigir,run-correr,talk-about,wait,turn-off-apagar,turn-off-desagradar,piece-of-cake,look-into,light-ligero,right-correcto,get-over}-{front,back}.png`.
- Hojas de contacto de verificación: `_sheet-light.jpg` (R2),
  `_sheet-r3-backs.jpg`, `_sheet-r3-images.jpg`.
- `docs/reports/r2-anki-visual-audit.md` — observaciones R2.

Nota de limitación: las capturas R3 se tomaron con Anki en modo oscuro (tema
activo en la colección local en el momento de la captura); las R2 incluyen
claro y oscuro. No se respondió ninguna tarjeta: no se alteró la programación.

## 6. Cambios de código de Ronda 3 (diff completo con `git diff`)

- `src/background/enrichment/sense.ts`: dominios nuevos (piggy_bank,
  investigate, recover, color_shade, arena, timepiece, naming, physical_grasp,
  event), alcance por cláusula y proximidad (`domainsNearTarget`,
  `clauseAroundTarget`), dominios estrechos (`NARROW_DOMAINS`), `collectContextDomains`
  con `nativeHintKind`, `glossPosShape`/POS en `ResolvedSense`, evidencia por
  cláusula, filtro de ejemplos con POS y conflicto de traducción, split de
  definiciones por frases además de `;`.
- `src/background/enrichment/merge.ts`: separación de `bilingual` principal
  (solo compatibles), pasada de imagen consciente de sentido + `phraseKind`,
  puerta de etimología por dominio, regla `about`-frame, concisión de
  definiciones, rechazo de remisiones `See also`, `surface-form` para formas
  flexivas, regla de pasado finito, `to <token>` rechazado como ejemplo,
  `time wasted`/reducciones relativas rechazadas como sinónimo, `glossPosShape`
  re-exportado desde `sense`.
- `src/background/enrichment/orchestrator.ts`: `EnrichmentTimings`, presupuesto
  duro por fuente con `AbortController` + timer, backfill de ejemplos limitado a
  4 y 800 ms, `skipExampleBackfill`, timings de caché caliente, clave de caché
  `v6` con `nativeHintKind`.
- `src/background/capture-orchestrator.ts`: no reenvía `sentenceTranslation`
  como `nativeHint` (procedencia MT/sistema); `bilingual` construido desde
  `ResolvedSense.compatibleTranslations` y filtra alternativas.
- `src/background/enrichment/normalize-definition.ts`: conserva glosas cortas
  alfabéticas; solo descarta restos de claves de máquina.
- `src/background/enrichment/types.ts`, `src/shared/types.ts`,
  `src/background/resolve-word.ts`, `src/background/enrichment/stream.ts`,
  `src/background/service-worker.ts`, `src/content/ui/WordPopover.tsx`,
  `src/content/ui/SubtitleOverlay.tsx`, `src/content/ui/TranscriptRail.tsx`,
  `src/shared/i18n/popover.ts`: propagación de `nativeHintKind`, separación de
  "Otros significados" en el popover, `lexicalUnit` en `ResolvedSense`.
- `src/assets/dictionaries/en.json` + `scripts/audit-and-fix-en-dict.ts`:
  corrección de `talk` (definición de conversación + ejemplo `What are you
  talking about?`).
- `tests/unit/r3-semantic-coherence.test.ts` (21 pruebas) y
  `tests/unit/r3-regression-fixes.test.ts` (9 pruebas): RED/GREEN de R3.
- `tests/e2e/r3-deck.spec.ts` + `tests/e2e/r3-deck-seed.mjs`: ruta UI real
  para 15 tarjetas R3 (solo con `KIVARA_R3_REAL_ANKI=1`).
- `tests/e2e/fixtures/player-dual.html`: hook de override de caption para R3
  (no usado finalmente; el spec usa una página nueva por objetivo con
  `timedtext`).

## 7. Decisiones arquitectónicas (resumen)

1. **Un único `ResolvedSense`** (`vip.sense`) gobierna traducción principal,
   definición, sinónimos, colocaciones, ejemplos e imagen. No se añadieron
   campos al modelo Anki de 18 campos: las alternativas quedan en
   `sense.alternativeTranslations` y se muestran como "Otros significados" en
   el popover, no en el campo `bilingual` principal.
2. **Separación de categorías**: `ResolvedSense` distingue `lexicalUnit` (lema
   o expresión), `surface`, `pos`, `senseId` (dominios), `contextualGloss`,
   `contextualDefinition`, `compatibleTranslations`, `alternativeTranslations`,
   `confidence`, `evidence` (fuente: `sentence`, `nativeHint`, `pos`).
3. **Evidencia humana únicamente**: `nativeHintKind` viaja por el puerto y por
   el orquestador; una traducción automática (`machine-translation`) no activa
   dominios ni bonus de glosa. El subtítulo nativo real (`native-track`) sí.
4. **WSD por cláusula y proximidad** con léxico bilingüe de ~40 dominios
   (no modelos pesados, sin dependencias nuevas, compatible MV3). Se documenta
   la limitación de que sigue siendo un léxico de conceptos, no un WSD neuronal.
5. **Degradación honesta**: definición vacía antes que definición de otra
   aceición; imagen vacía antes que imagen de otra aceición; etimología vacía
   antes que etimología de otra aceición.
6. **Protección de personalizaciones Anki**: no se tocó el modelo ni las notas
   R2/QA; R3 se creó en mazo aislado con la ruta real de guardado.

## 8. Qué debe compartirse si no se puede exportar todo

Si el revisor no puede recibir el directorio completo, los archivos mínimos
son: este `r3-review-package.md`; `r3-evaluator-audit.md`; `r3-failures.md`;
`r3-modes-matrix.md`; `r3-performance.md`; los JSON de
`docs/reports/golden-*` y `r3-mode-*`; `docs/reports/anki-r2-notes.json` y
`anki-r3-notes.json`; `docs/reports/r2-multimedia-audit.md`;
`docs/reports/r2-anki-visual-audit.md`; el directorio
`docs/reports/anki-captures/` (imágenes reales); el diff de código
(`git diff 9297988`); `tests/golden/subtitles-corpus.json` y
`tests/golden/independent-corpus-r3.json`; y los probes/scripts citados.
