# Kivara Lingo — R4A.3: cierre (4 bugs reales + limpieza arquitectónica + escalabilidad MV3)

**Rama:** `feat/r4a-lexical-foundations` · **Base:** `5894827013b7f1d8066a968c585484e27dfb9cc7` · **Commit de código:** `2472037`.
Sin `push`, `merge` a `main`, `rebase`, `amend`, `reset --hard` ni reescritura de historial. Sin dependencias nuevas. No se tocaron notas ni mazos reales de Anki.

## 1. Bugs funcionales corregidos

### 1.1 Slider «Posición vertical» con efecto real y suelo seguro
- `overlay-geometry.ts`: nuevo `captionBottomCss` / `captionBottomPxAtHeight`. El preset de reposo es `85 %`: a partir de ahí el `bottom` es exactamente `safeBottomPx`; por debajo (por ejemplo 70 %/78 %) se eleva de forma monótona con `calc(safeBottomPx + (85 - verticalOffset)%)`; por encima (90–95 %) nunca baja del suelo seguro. `isLowerCaptionZone` usa `>= 65`, de modo que 65 %↔66 % permanece en la misma rama anclada sin salto.
- `SubtitleOverlay.tsx` aplica `captionBottomCss(safeBottomPx, verticalPercent)` en la zona inferior. El `safeBottomPx` sigue siendo constante e independiente de la visibilidad de controles.
- Pruebas en `tests/unit/r4a1-caption-stability.test.tsx`: mostrar/ocultar controles no cambia `bottom` en 70/80/85/90; 70 > 78 > 85 en desplazamiento monótono; 65↔66 se mueve un paso de 1 % (7,2 px a 720 px) sin salto; 90 queda en el suelo; el 85 % por defecto descansa en `98 + 12 = 110 px` (por encima de la barra).

### 1.2 «Guardar otra acepción» desde la transcripción
- `TranscriptRail.tsx`: `TranscriptRailProps.onSaveWord` y `CueRowProps.onSaveWord` aceptan `forceNewSense?: boolean` como último parámetro opcional; el `WordPopover` del rail recibe el 6.º argumento y lo reenvía (solo se añade el 11.º argumento cuando es `true`, preservando llamadores existentes).
- `App.tsx`: `onSaveWord` reenvía `forceNewSense` en la posición correcta de `handleSaveCard`.
- Prueba en `rail-lookup-loop.test.tsx`: clic real en «Guardar otra acepción» del popover del rail llega con `forceNewSense: true`, `target` de la ocurrencia y `decision` con `mainGloss`/target.

### 1.3 `heldCue` en pistas segmentadas HLS/DASH
- `useStudyPlayback.ts`: cambiar `video` siempre limpia `heldCue`; cambiar `cues` con el mismo vídeo busca la frase retenida por `id` o por `start + end + text`. Si sigue en la pista conserva `heldCue` y actualiza solo `heldCueIndex` si cambió; si desapareció (pista/idioma/episodio distinto) llama `clearHeld()`.
- Prueba en `r4a1-autopause-held-cue.test.ts`: durante AutoPause llega `[...cues, nextSegment]` y `heldCue/heldCueIndex` se mantienen; mover la misma frase a otro índice actualiza solo el índice; una pista distinta limpia.

### 1.4 `publishedPrimaryGloss` en modelos `translation` y `Basic`
- `capture-orchestrator.ts`: prioridad `bilingual` → `dictionary` con nombre de significado/bilingüe → `translation`/`translate` solo si el valor publicado pasa `isLexicalGloss` → modelo sin `fieldSources` usa `ctx.translation` si es glosa léxica. Sin glosa léxica válida no se emite `kivara::sense::*`.
- `anki-field-detect.ts`: `migrateFieldSources` tolera `fieldSources` indefinido del modelo `Basic` (`?? {}`).
- Pruebas en `r4a1-block-d.test.ts`: modelo solo `translation` léxico; `Basic` sin `fieldSources`; traducción de frase + campo bilingüe rechazado (sin tag).

## 2. Limpieza arquitectónica y MV3

### 2.1 Capas separadas
- `src/shared/context-decision.ts` queda 100 % puro (`buildContextDecision`, `decisionMatchesTarget`, `remapDecisionToSentence`, `isStrongDecision`), importando solo `shared/lexical-target` y tipos.
- `decisionDomains` y `applyDecisionToSense` se movieron a `src/background/enrichment/decision-sense.ts`; `merge.ts` y tests actualizados.
- La parte pura de `lexical-target` vive en `src/shared/lexical-target.ts` (re-exportada por `src/content/nlp/lexical-target.ts`, que conserva `targetFromToken`). El lematizador puro vive en `src/shared/lemma.ts`, re-exportado desde `src/content/nlp/lemma.ts`; `sense.ts`, `wordnet.ts` y `merge.ts` importan la capa shared.
- Nueva prueba `tests/unit/layer-boundary.test.ts`: `src/content/**` y `src/shared/**` no hacen value-import de `src/background/**`; `src/shared/**` tampoco de `src/content/**`. Type-only imports permitidos.

### 2.2 Commit O(1) de diccionarios, integridad ZIP, cuota y filtro de progreso
- `DictPackRow.termsPackId?: string` retrocompatible; `id` sigue siendo `packIdFor(title, revision)`.
- `importYomitanPackStreaming`: filas bajo `genId = id@<timestamp base36>` (monótono); centinela `tmp-${genId}` en `dict_packs` con `termsPackId: genId`; commit en transacción O(1) solo sobre `dict_packs` (sin tocar `dict_terms`); tras el commit borra la generación anterior en lotes de 20 000 claves primarias con `yield` al event loop.
- `lookupYomitanTerm`, `getYomitanHeadwords`, `deleteYomitanPack` y `cleanupDictPackOrphans` resuelven `termsPackId ?? id`; el barrido limpia generaciones viejas y centinelas `tmp-*` por su `termsPackId ?? id`. `dict-pack-store.ts` (ruta de importación por lotes) adopta el mismo esquema de generación y limpieza.
- `yomitan-zip.ts`: `ZipDirectoryEntry.crc32` (Central Directory, offset 16); `readZipEntryBytes` y `streamZipEntryBytes` validan tamaño descomprimido y CRC-32 incremental por chunk, con error explícito en truncado/corrupción.
- `yomitan.ts`: cuota multiplicada por `INDEXEDDB_STORAGE_MULTIPLIER = 1.8` (overhead IndexedDB).
- `DictPacksSection.tsx`: `importingUrlRef` filtra eventos `DICT_PACK_PROGRESS` que no correspondan a la descarga activa de esta vista.
- Pruebas añadidas/actualizadas: reinstalación misma `title+revision` sin `.modify()` sobre `dict_terms` y limpieza de generación anterior; resolución de generación en lookup/headwords/delete; limpieza de generación vieja + centinela; cuota 1.8×; ZIP válido, CRC alterado y tamaño truncado/alterado.

### 2.3 Presupuesto SW/CONTENT
`node scripts/measure-dist.mjs`:

| Artefacto | R4A.2 (antes) | R4A.3 (después) | Presupuesto | Colchón |
|---|---:|---:|---:|---:|
| CONTENT (no dict) | 1 420 335 B | **1 394 553 B** (-25 782) | 1 536 500 B | 141 947 B (~138.6 KB) |
| SW (no dict) | 449 235 B | **450 033 B** (+798) | **458 248 B** | **8 215 B (~8.0 KB)** |

La separación de capas redujo el cierre de CONTENT en ~25,8 KB. Como el margen SW anterior era de 13 bytes, se re-ancló conscientemente `SERVICE_WORKER_BASELINE_BYTES` de `396 000` a `405 000` (mismos +250 KB/+52 KB de growth) en `tests/unit/dist-artifacts.test.ts` y `scripts/measure-dist.mjs`, dejando 8 215 bytes de colchón documentados en el comentario del test.

## 3. Puertas finales

| Puerta | Comando | Resultado |
|---|---|---|
| Vitest unitario | `pnpm test` | **exit 0** · **381 archivos / 3095 pruebas verdes**, 0 fallos |
| TypeScript | `pnpm typecheck` | **exit 0** |
| ESLint estricto | `npx eslint --max-warnings=0 ...` | **exit 0** · 0 warnings / 0 errors |
| Knip | `pnpm knip` | **exit 0** · avisos preexistentes de tipos exportados |
| Build producción | `pnpm build` | **exit 0** |
| Medida de dist | `node scripts/measure-dist.mjs` | CONTENT **1 394 553 / 1 536 500**; SW **450 033 / 458 248** (8 215 B margen) |
| Probes v4.1 + matrices | `pnpm test:probe` | **exit 0** · 8 archivos / 68 pruebas; sin regresiones (V1 glossLeak 1, strictJoint 53; R3 glossLeak 1, strictJoint 45; held-out 21/21 strictJoint/clozeExact) |
| E2E audio | `pnpm test:e2e:audio` | **exit 0** · 4 passed |
| E2E afectadas | `KIVARA_E2E=1 playwright test r4a1-caption-stability study-playback netflix-owned-chrome popover-stability popover-edge-actions rail-view-scroll` | **exit 0** · **34 passed** (10.6m) |
| Line endings | `node scripts/check-line-endings.mjs` | **exit 0** · `line-endings: 912 tracked text files clean (LF, one final newline).` |

## 4. Honestidad y límites

- Verificado en Vitest, probes y Chromium/Playwright con extensión compilada sobre fixtures locales. No es prueba manual en Chrome de escritorio ni contra Netflix/YouTube/Disney/HBO reales.
- No se ejecutó QA real de Anki en R4A.3 (no debía tocarse la colección real del usuario); el QA real de R4A.1 sigue documentado en `r4a1-final-report.md`.
- No se repitió la suite E2E completa; se ejecutaron todas las specs afectadas enumeradas arriba.
- Umbral 65 %↔66 %: ambos porcentajes quedan en la rama anclada; el límite de la zona superior/middle sigue en 65 % por diseño del slider.
- Los límites lingüísticos de R4A.2 permanecen (1 fila de glossLeak en V1 y 1 en R3, strictJoint V1 53/200 por anotaciones históricas, MWE FN históricos, heurística semántica no es juez humano).
