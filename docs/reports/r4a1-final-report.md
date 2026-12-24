# Kivara Lingo — R4A.1: informe final de ronda

> Nota: el micro-parche posterior R4A.2 actualiza métricas lingüísticas (glossLeak/strictJoint) y puertas; ver `docs/reports/r4a2-report.md`.

**Rama local:** `feat/r4a-lexical-foundations` (sin push, sin merge a `main`, sin rebase/amend/reset --hard, sin reescritura de historial).
**Base R4A:** `1549e3bc24ff752acebb32e2168231ee5b2f13d7` (`feat(r4a): fundamentos léxicos, protección Anki y evaluación v4`).
**Commits R4A.1:** `ea66d2f` (A), `76400fd` (B), `18738c0` (C), `b0c962d` (D), `71eb4ae` (E), `d5d6f9e` (F), `9a1405c` (G), `3dd0e2d` (puertas/typecheck/E2E), `b593b44` (pista nativa por ocurrencia y QA Anki real), `0f30cb9` (verticalOffset explícito y altura reservada del popover), `1f7fdba` (acciones dentro de la tarjeta acotada y espera determinista de la traducción). El commit de cierre de documentación se referencia en el manifiesto de entrega (`MANIFEST.json` del ZIP) y en la respuesta final.

## 1. Alcance, preservación y honestidad

- Trabajo exclusivamente local en `feat/r4a-lexical-foundations`; no se tocó `main`, no se hizo push ni reescritura de historial.
- Sin dependencias pesadas nuevas; se conservaron MV3, Service Worker, AnkiConnect v6, WordNet, Yomitan/IndexedDB, bridges MAIN-world, adaptadores Netflix/Cadmium, DRM/Widevine, Shadow DOM, playback, captura audiovisual, offline, proveedores opcionales, otros idiomas, presupuestos de producción y prevención de duplicados.
- Frontera `src/shared/db.ts` respetada (`tests/unit/content-db-boundary.test.ts` verde); paridad `manifest.json ↔ provider-hosts.ts` verde; i18n completo es/en (incluido `sw.ts`) y sin literales hardcodeados en UI (`i18n-no-literals` verde).
- Corpus históricos V1 (`tests/golden/subtitles-corpus.json`) y R3 (`tests/golden/independent-corpus-r3.json`) intactos. Las anotaciones corregidas viven solo en el overlay separado `tests/golden/r4a-v4-annotations.json`. Informes históricos restaurados a HEAD tras las ejecuciones de probes que los reescriben.
- **Privacidad:** los ZIPs R4A.1 se generan fuera del repo con lista blanca y escaneo de PII; no incluyen capturas/notas reales de Anki, perfiles locales, credenciales ni `test-results`. Los diffs públicos omiten las rutas sensibles listadas en `docs/reports/r4a1-publication-privacy-proposal.md`, sin reescribir el historial actual.

## 2. Bloque A — Diccionarios: instalación fiable y streaming atómico

- `src/content/nlp/yomitan-zip.ts`: lector ZIP por Central Directory (con ZIP64 mínimo) que expone slices comprimidos bajo demanda; `streamZipEntryBytes` descomprime DEFLATE en chunks de 64 KB cediendo al event loop; valida métodos, cabeceras locales, tamaños y truncados.
- `src/content/nlp/yomitan.ts`: importador streaming sin descomprimir el archivo entero; parser incremental de arrays JSON; staging atómico `tmp-<id>` con commit transaccional (un fallo o cuota insuficiente preserva el `id` anterior y limpia solo el staging); chequeo de cuota vía `navigator.storage.estimate` (`dictpack.insufficientStorage`); progreso `parsing`/`writing`/`done`.
- Packs solo-IPA: `packType` (`phonetic`/`bilingual`/`monolingual`) inferido y preservado en `dict-types`/`dict-pack-store`; los términos fonéticos no se publican como traducción principal y se superponen como IPA en `resolve-word.ts`.
- `src/shared/dict-pack-installed.ts`: matching exacto normalizado de pack recomendado (sin `includes` laxo). `host-permissions.ts`: `originsForPackUrl` (R2 → `packs:cdn`, HTTPS manual). `DictStep`/`DictPacksSection`: petición de permiso dentro del gesto, callout `OPEN_SETTINGS`, reintento tras denegación, guarda de respuesta nula del SW, progreso en UI.
- `manifest.json`: `unlimitedStorage`. i18n es/en añadido en `dict.ts`/`sw.ts`.
- Evidencia: `tests/unit/r4a1-dict-install.test.ts` (7 pruebas: matching, orígenes, multi-bank streaming+commit atómico, banco corrupto preserva anterior, cuota, overlay IPA, fila IPA legada) y suite completa.

## 3. Bloque B — AutoPause conserva la frase exacta y separa propiedad de pausa

- `useStudyPlayback.ts`: `heldCue`/`heldCueIndex`/`heldCueRef`/`heldCueIndexRef`; al pausar por fin de frase o `replaySlow` se retiene la ocurrencia exacta terminada; `prev/next/replay/replaySlow` parten del índice retenido (corregido en `3dd0e2d`: `replaySlow` también usa el held cue); `seekCue`/`resume`/`togglePlay`/cambios de video limpian el hold; `replaySlow` reordena `seekCue` antes de armar `slowOnce` y rate para que el fin de la repetición lenta pare correctamente.
- `App.tsx`: `displayCue = heldCue ?? activeCue`; `displayAltCue` busca la línea nativa en el rango retenido; `SessionHarvestCard` no aparece durante `autoPaused`; propiedad de pausa explícita (`lookup`/`auto-cue`/`explain`/`manual`/`capture`) para que hover-out/watchdog no reanuden una pausa ajena; overlay/guardado/captura/popover usan `displayCue/displayAltCue`; toast `rail.autoPauseOff`.
- Adaptadores YouTube/genérico: retienen la última cue iniciada cuando el DOM queda vacío o el video pausa; re-anchor DOM al reanudar; limpieza de listeners.
- Evidencia: `r4a1-autopause-held-cue.test.ts` (4), `r4a1-autopause-adapters.test.ts` (2), `study-playback.spec.ts` (auto-pause/seek/loop), y E2E `r4a1-caption-stability.spec.ts` AutoPause+replaySlow (frase exacta conservada, sin desaparición, salto ≤1 px).

## 4. Bloque C — Geometría estable de subtítulos

- `overlay-geometry.ts`: constante `OWNED_BAR_NOMINAL_HEIGHT_PX=98`, reservas seguras nativas por plataforma (`youtube:72`, `disney:88`, `hbo:96`, `prime:88`), `isLowerCaptionZone` (bottom o offset >65) y `captionSafeBottomPx`; sin medir reactivamente `controlsVisibility.visible`.
- `SubtitleOverlay.tsx`: ancla inferior constante `bottom:${safeBottomPx}px` en zona inferior (sin transform), top/middle/custom centrados con `translateY(-50%)`; recuerda la última altura medida de barra para estabilidad; `data-kvl-lift`/`data-kvl-caption-anchor`; captura limpia en la misma posición.
- `App.tsx`: elimina altura reactiva de barra; pasa `platform` y altura medida estable a overlay/skip prompt.
- Evidencia: `r4a1-caption-stability.test.tsx` (8), actualización de `pr167-mock-deviations`/`pr171-caption-lift`/`pr177-drm-swapchain-stability`/`netflix-owned-chrome` y E2E `r4a1-caption-stability.spec.ts` (Netflix owned bar con modos de traducción/listenFirst/rail; YouTube nativo+lectura; AutoPause) verificando salto vertical ≤1 px y holgura ≥10 px sobre la barra.

## 5. Bloque D — Deduplicación por sentido, coherencia de decisión y caché

- `context-decision.ts`: `decisionDomains`, `applyDecisionToSense` filtra glosas nuevas por dominios de la decisión, mueve incompatibles a alternativas y limpia `contextualDefinition` contradictoria; `remapDecisionToSentence` y `decisionMatchesTarget` con comparación exacta de spans.
- `merge.ts`: con decisión fuerte elige una definición compatible entre candidatos/ordenadas o la degrada honestamente; publica `resolvedSense.contextualDefinition` en vez de la primera definición cruda; reglas de banco usan dominios locales a la ocurrencia, no toda la oración.
- `orchestrator.ts`: `ENRICHMENT_CACHE_VERSION=8`; clave de caché de 12 partes con firma de decisión (`senseId:mainGloss:compatibles:confidence:user`) antes de `targetKey`.
- `capture-orchestrator.ts`: `hasSameContext` exige misma oración Y mismo sentido (glosa/decision vs tags o gloss legado); `publishedPrimaryGloss` normaliza el campo publicado; `fieldStates` rejected/closed cierran todos los fallbacks de traducción/bilingüe/monolingüe; el tag `kivara::sense::*` se recalcula desde la glosa principal realmente publicada (o se elimina si no hay glosa válida). `resolve-word.ts` cierra translation/bilingual con `fieldStates`.
- Evidencia: `r4a1-block-d.test.ts` (6), `r4a-semantic-continuity.test.ts`, `r4a-fallback-rejections.test.ts`, `orchestrator-exports.test.ts`, `r4a-occurrence-matrix.test.ts` con enriquecimiento real.

## 6. Bloque E — Propagación de target/decisión, nueva acepción, remapeo y spans

- `lexical-target.ts`: `validateTargetSpans` (límites, orden estricto, sin solapamiento/duplicados, primer span = offsets primarios, número y texto de piezas coincidentes con `lookupKey/lexicalUnit` vía igualdad/prefijo/lema); `makeLexicalTarget`/`validateTarget` la aplican; `remapTargetToSentence` ancla por superficie exacta + contexto local y devuelve `null` ante ambigüedad/empate (sin fallback a primera aparición), remapea spans posteriores con límites de palabra y conserva polaridad/expansión/POS.
- `WordPopover.tsx`: cuando `isSaved`, ofrece `Guardar otra acepción` (`onSave(..., forceNewSense)`), conserva Ver en Anki/Añadir escena, publica la decisión actual vía `onDecisionChange`.
- `SubtitleOverlay.tsx`: target de selección; `handleSaveToken` acepta y reenvía `forceNewSense` (13º argumento sólo cuando true para no romper contratos de firma); guardado por atajo/hover usa target/decisión; decisión de hover en ref.
- `TranscriptRail.tsx`: targets por texto/oferta en `openTarget`, `saveExpression`, `saveFromWords`, guardado rápido y popover.
- `App.tsx`: `handleSaveCard` remapea target/decisión sincrónicamente, conserva target/decisión/nativeHint/pos/glossSource en `savedScene` y en `createSenseRef`; wrapper `onSaveCard` propaga `forceNewSense`.
- Evidencia: `r4a1-block-e.test.tsx` (4), 68 pruebas relacionadas de overlay/popover/rail, y la matriz de guardado con motor real.

## 7. Bloque F — Modelo Anki fail-closed y spec QA seguro

- `anki-model.ts`: migración fail-closed en dos fases: primero lee campos/plantillas/CSS; si falta API o falla lectura (modelFieldNames/modelTemplates/modelStyling) no escribe nada; exige ≥4 campos canónicos y ≥2 distintivos; añade campos sólo tras todas las lecturas; `writeStylingIfSafe` sólo escribe CSS si se leyó, y automáticamente sólo si el CSS es exactamente oficial conocido (o `forceRestore` explícito); plantillas personalizadas/desconocidas se preservan; restore explícito sigue sobrescribiendo.
- `tests/unit/r4a-anki-model-safety.test.ts` ampliado (15 pruebas) con missingFieldsApi/fieldReadThrows/templateReadThrows/missingCss/cssReadThrows; `audit-round12` actualizado; `tests/unit/r4a-anki-safety.test.ts` 10 pruebas.
- `tests/e2e/r3-deck.spec.ts`: guarda estática contra nombres destructivos fuera de comentarios; mazo QA único `KivaraQA-<runId>` (actualizado a la nomenclatura R4A.1), verificación de mazo vacío, manifiesto persistido **inmediatamente** tras verificar exactamente 1 nota nueva (antes de `notesInfo`/aserciones), sin `deleteNotes`/`deleteDecks` en el spec; transporte Node con conexión fresca (`agent:false`, corrige ECONNRESET de AnkiConnect) y `ANKI_URL`; TARGETS ampliados a 18 con las dos ocurrencias de `runs` en la misma oración, `shouldn't` negativa y ruta «Guardar otra acepción»/aviso de reutilización con acción explícita de crear nueva acepción. Los dos targets antiguos de `run` (mismos sentidos que las dos ocurrencias nuevas) se marcan como reutilización esperada por sentido (`forcedMatch`) para no crear duplicados del mismo sentido en el mazo; el resto (16) debe crear exactamente una tarjeta nueva cada uno.
- **Ejecución real:** `AnkiConnect v6 real sobre el árbol final: mazo único KivaraQA-r4a-1798070651050-si8n2n nacido vacío; 16 tarjetas nuevas verificadas por notesInfo (word/sentence/cloze/bilingual/monolingual/sense tag) + 2 objetivos run reutilizados por deduplicación por sentido (forcedMatch, sin duplicar); 18/18 objetivos OK; 0 borrados. Manifiesto persistido inmediatamente en qa-manifests/r4a-1798070651050-si8n2n.json (fuera de test-results y de los ZIPs).`. Los manifiestos de las ejecuciones reales se conservan localmente fuera de los ZIPs; no se borró ninguna nota ni mazo.

## 8. Bloque G — Léxico, contracciones, generalización, confianza y evaluador v4.1

- Diccionario curado: añadidas `shouldn't`, `mustn't`, `weren't`, `hasn't`, `hadn't`, `oughtn't`, `needn't`, `mightn't`, `dunno`; corregidas `should`, `shall`, `aren't`, `wasn't`, `carry`, `booked`, `parked`, `left`, `present`, `kind`, `spring`, `train`, `nail`, `waved`. `contractions.ts`/`lemma.ts` ampliados con `oughtn't`/`needn't`/`mightn't`. La traducción publicada de contracciones negativas conserva negación española (nunca `shouldn't→deberá` ni `mustn't→debe`).
- Generalización sin reglas por frase literal: aislamiento de ocurrencias repetidas por conjunción coordinada, continuación de cláusula relativa, `targetScopedSentence`, vocabulario de dominios (manage/motion/finance/water_edge/timepiece/right/direction/correct/entitlement) y regla de POS/forma; `run at dawn` ya no se traga como MWE keys-only (guarda de adjunto temporal) y un relativo `bank that offered` ya no se clasifica como verbo transitivo. Resultados verificados: bakery→dirigir/correr, dawn/charity→correr/dirigir, river bank/loans→orilla/banco, clock/broken watches→ver/reloj, Turn right/right address→derecha/correcto, más frases nuevas (bookstore/evening, right path/turn right, old watches/watch films). Además, cuando la oración ya acota dominio(s) para la ocurrencia, la pista nativa humana de toda la línea ya no añade dominios de otra cláusula (evita que «Él dirige una empresa y corre todas las mañanas» vuelva ambiguas las dos apariciones de `runs`).
- Confianza: `high` exige dominio positivo en glosa y definición, acuerdo de POS con la forma de glosa/definición y ninguna contradicción; desacuerdo de POS o definición contradictoria degrada a `low`.
- Evaluador v4.1 (`tests/helpers/evaluator-v4.ts`, versión `v4.1-r4a1`): `coverage`, `strictJoint` (traducción + definición + sin glossLeak + lema + lexicalUnit + POS/polaridad), `glossLeak` agregado, `clozeExact` separado de `cloze` estructural; `mwe.outcome='tp'` solo con `lexicalUnit/lookupKey` exactamente igual a la unidad esperada (`resolvedPhrase ?? expectedLemma`). Overlay v4.1 corrige `expectedCloze` contradictorios (`polysemy-15-turn-off` vs `separable-01-turn-off` → `<b>turn</b> it <b>off</b>`).
- Held-out separado `tests/golden/r4a1-heldout.json`: 21 casos (ocurrencias múltiples reales, 2ª ocurrencia, generalización, clozes discontinuos, contracciones negativas) → **21/21 strictJoint, 21/21 clozeExact, 21/21 traducción/definición, 0 glossLeak**.
- Probes sin trampas: `r4a-occurrence-matrix.test.ts` guarda con `capture-orchestrator` + `runEnrichment` real bundled, sin inyectar `nativeHint` ni mockear enriquecimiento; el probe y la prueba derivan `senseTag` de la glosa principal publicada real. Matriz de ocurrencias 10 casos/17 ocurrencias: 17/17 cloze exacto, 15/15 glosas evaluadas. Matriz de contracciones 25/25 filas con polaridad y negación española verificadas.
- Comparativa reproducida en `docs/reports/r4a1-v4-comparison.{json,md}`, auditoría en `docs/reports/r4a1-linguistic-audit.{json,md}`: R4A.1 V1 171/200 cobertura, 128/200 traducción correcta, 53/65 joint (53/200 strictJoint, 12 glossLeak, 173/200 clozeExact, MWE 65/9/3/123); R3 103/119 cobertura, 67/119 correcta, 52/112 joint (42/119 strictJoint, 14 glossLeak, 119/119 clozeExact, MWE 20/1/1/97); deltas R4A→R4A.1 en R3: +4 correctas, +8 definición, +7 joint, +4 strictJoint (V1 estable). Los 3 FN reales de MWE en V1 son `separable-06-put-on`, `separable-07-take-off`, `idiom-11-hit-the-nail-on-the-head`.

## 9. Checklist punto por punto R4A.1

| Requisito | Implementación | Evidencia | Estado |
|---|---|---|---|
| A: streaming ZIP atómico, cuota, packs IPA, permisos, progreso | `yomitan-zip.ts`, `yomitan.ts`, `host-permissions.ts`, `DictStep`/`DictPacksSection`, `dict-pack-installed.ts` | `r4a1-dict-install.test.ts` (7), suite completa | Cumplido |
| B: AutoPause conserva frase exacta y propiedad de pausa | `useStudyPlayback.ts`, `App.tsx`, adaptadores | `r4a1-autopause-*-test` (6), E2E AutoPause/replaySlow | Cumplido |
| C: anclaje inferior constante ≤1 px | `overlay-geometry.ts`, `SubtitleOverlay.tsx`, `App.tsx` | `r4a1-caption-stability.test.tsx` (8), E2E Netflix/YouTube/AutoPause | Cumplido |
| D: dedupe por sentido, decisión, rechazos, caché v8 | `context-decision.ts`, `merge.ts`, `capture-orchestrator.ts`, `orchestrator.ts`, `resolve-word.ts` | `r4a1-block-d` (6), `r4a-semantic-continuity`, `r4a-fallback-rejections` | Cumplido |
| E: propagación target/decisión, otra acepción, remapeo/spans | `lexical-target.ts`, `WordPopover`, `SubtitleOverlay`, `TranscriptRail`, `App` | `r4a1-block-e` (4), matriz guardado real (17/17) | Cumplido |
| F: modelo Anki fail-closed y QA seguro sin borrado | `anki-model.ts`, `r3-deck.spec.ts`, `anki-qa-safety.ts` | `r4a-anki-model-safety` (15), `r4a-anki-safety` (10), real Anki | Cumplido |
| G1: diccionario/contracciones/negación española | `audit-and-fix-en-dict.ts`, `en.json`, `contractions.ts` | `r4a-contractions-polarity` (27), matriz 25/25 | Cumplido |
| G2: generalización semántica | `sense.ts`, `merge.ts`, `tokenize.ts`, `pos-hint.ts` | `r4a1-block-g` (9) + held-out | Cumplido |
| G3: confianza sin high indebido | `sense.ts` | `r4a-confidence-calibration` + `r4a1-block-g` | Cumplido |
| G4: evaluador v4.1, MWE exacto, strictJoint/clozeExact/glossLeak, overlay | `evaluator-v4.ts`, overlay, probes, comparativa | `r4a-evaluator-v4` (9), artefactos v4.1 | Cumplido |
| G5: set held-out separado | `tests/golden/r4a1-heldout.json` | 21 casos / 21 strictJoint+clozeExact | Cumplido |
| G6: probes sin mocks trampa | `r4a-occurrence-matrix.test.ts`, probes | enriquecimiento real bundled, senseTag real | Cumplido |
| G7: comparativa baseline/R4A/R4A.1 | `build-r4a1-comparison.ts`, JSON/MD | `r4a1-v4-comparison.*`, auditoría | Cumplido |

## 10. Puertas finales

Las puertas se ejecutaron sobre el código de `1f7fdba`; los commits posteriores (`eb37902` y el cierre) solo añaden informes, `gates.json` y el script de comparativa, sin cambios en código de producto ni en pruebas.

| Puerta | Comando | Resultado | Evidencia |
|---|---|---|---|
| Vitest unitario completo | `pnpm test` | **exit 0** · 378 archivos / 3071 pruebas verdes, 0 fallos | ejecución final sobre el árbol entregado |
| TypeScript | `pnpm typecheck` | **exit 0** | `tsconfig.app.json` + `tsconfig.node.json` |
| ESLint estricto | `npx eslint --max-warnings=0 ...` | **exit 0** · 0 warnings / 0 errors | `src/**`, `tests/**`, `scripts/**` |
| Knip | `pnpm knip` | **exit 0** | avisos preexistentes de tipos exportados |
| Build producción | `pnpm build` | **exit 0** · SW no-dict 449051 / 449248 bytes | presupuesto §8 respetado |
| Probes (v4.1 + matrices) | `pnpm test:probe` | **exit 0** · 8 archivos / 68 pruebas | V1/R3/held-out, ocurrencias, contracciones |
| E2E audio | `pnpm test:e2e:audio` | **exit 0** · 4 passed, 0 failed, 0 skipped | build `KIVARA_E2E=1` |
| E2E completo | `KIVARA_E2E=1 pnpm test:e2e` | **exit 0** · 120 passed, 0 failed, 1 skipped | Playwright Chromium extensión compilada |
| AnkiConnect real QA | `KIVARA_R3_REAL_ANKI=1` spec segura | **exit 0** · AnkiConnect v6 real sobre el árbol final: mazo único KivaraQA-r4a-1798070651050-si8n2n nacido vacío; 16 tarjetas nuevas verificadas por notesInfo (word/sentence/cloze/bilingual/monolingual/sense tag) + 2 objetivos run reutilizados por deduplicación por sentido (forcedMatch, sin duplicar); 18/18 objetivos OK; 0 borrados. Manifiesto persistido inmediatamente en qa-manifests/r4a-1798070651050-si8n2n.json (fuera de test-results y de los ZIPs). | mazo único `KivaraQA-r4a-1798070651050-si8n2n`, manifiesto inmediato, 0 borrados |
| Line endings | `node scripts/check-line-endings.mjs` | **exit 0** | `line-endings: 906 tracked text files clean (LF, one final newline).` |

## 11. Qué se verificó en navegador real vs unit/E2E/simulación

- **AnkiConnect / Anki Desktop real:** `AnkiConnect v6 real sobre el árbol final: mazo único KivaraQA-r4a-1798070651050-si8n2n nacido vacío; 16 tarjetas nuevas verificadas por notesInfo (word/sentence/cloze/bilingual/monolingual/sense tag) + 2 objetivos run reutilizados por deduplicación por sentido (forcedMatch, sin duplicar); 18/18 objetivos OK; 0 borrados. Manifiesto persistido inmediatamente en qa-manifests/r4a-1798070651050-si8n2n.json (fuera de test-results y de los ZIPs).` (mazo QA único `KivaraQA-<runId>`, verificación de mazo vacío, manifiesto inmediato, sin borrado). Las notas QA creadas permanecen en la colección local del usuario; no se borraron ni se modificaron notas ajenas.
- **Navegador real (Chromium de Playwright con extensión compilada):** E2E completos sobre fixtures locales de reproductor (`player-*.html`) y rutas de plataforma simuladas (Netflix/YouTube), incluyendo subtítulos, AutoPause, owned chrome, popovers, rail, Anki con endpoints simulados y Mirador. **No** es una prueba manual en Chrome de escritorio ni contra Netflix/YouTube de producción con cuenta real.
- **Unit/Vitest y probes:** 378 archivos / 3071 pruebas verdes; probes offline/online (8 archivos, 68 pruebas) verdes; comparativa v4.1 y held-out offline deterministas.
- **Red/proveedores reales:** ejecutados los probes online existentes (`pnpm test:probe`); los resultados dependen de la red y de los proveedores vivos del momento; no se usó IA real ni credenciales BYOK en las pruebas de UI.
- **No ejecutado:** Chrome de escritorio manual, CI remoto, push/merge, publicación de ZIPs (solo generación local), revisión humana independiente del held-out, Standard/VIP/IA en corpus completos (la comparativa v4.1 es offline bundled/local).

## 12. Limitaciones declaradas

1. `leave` temprano vs dejar (`7-left-left`) sigue sin desambiguación automática de glosa; mantiene identidad/offsets/POS/cloze.
2. Corpus V1/R3 tienen anotaciones históricas imperfectas (offsets parciales en idioms/separables, `expectedLemma` superficial en contracciones/irregulares, definiciones con conceptos no ingleses en 135 filas V1 y 7 R3) que explican el `strictJoint` bajo en V1 (53/200) sin que se hayan mutado los corpus.
3. MWE: 9 FP en V1 y 1 FP en R3 por colocaciones/stubs sobre-segmentados; 3 FN reales V1 (`separable-06-put-on`, `separable-07-take-off`, `idiom-11-hit-the-nail-on-the-head`) y 1 FN R3 por anotación `turned on` vs `turn on`.
4. `clozeExact` V1 173/200: 27 discrepancias respecto a `expectedCloze` legado, mayoritariamente separables donde el corpus solo marcaba el verbo y v4.1 exige spans canónicos; 2 se corrigieron en overlay.
5. Gloss leak persiste en 12 filas V1 y 14 R3 (campo bilingüe principal con alternativa incompatible); se reporta explícitamente como métrica.
6. La confianza y la generalización semántica son heurísticas de dominio/POS/evidencia; el set held-out fue construido por el mismo agente y requiere revisión humana independiente. No se usan reglas de frases literales.
7. La prueba real de Anki crea notas en una colección local (mazos `KivaraQA-<runId>`) y no las borra por diseño; las ejecuciones fallidas previas dejaron mazos QA adicionales con notas propias. Los manifiestos de las ejecuciones previas se reconstruyeron sin borrar nada a partir de las notas reales de cada mazo QA y se conservan localmente fuera del repositorio y de los ZIPs (`qa-manifests/`); la corrida final y el soporte `KIVARA_QA_MANIFEST_DIR` escriben allí directamente para no depender de `test-results`. Si en el futuro se decidiera limpiar manualmente, usar solo el CLI de preview `tests/e2e/anki-qa-cleanup.ts` (sin `--apply`).
8. E2E usan Chromium/Playwright y fixtures, no Chrome real de escritorio ni sitios de streaming reales; Netflix/YouTube están simulados a nivel de DOM/red.
9. Los probes online dependen de red/proveedores y pueden variar; el probe standalone `all-enrichment-providers.probe.ts` es un script manual de ejecución directa y queda excluido de Vitest en `vitest.probe.config.ts` (no es una suite).

## 13. Entregables

- `docs/reports/r4a1-final-report.md` (este informe), `docs/reports/r4a1-linguistic-audit.{json,md}`, `docs/reports/r4a1-v4-comparison.{json,md}`, `docs/reports/r4a1-v4-final-bundled-v1/r3.json`, `docs/reports/r4a1-heldout-bundled.json`, `docs/reports/r4a-contractions-matrix.{json,md}`, `docs/reports/r4a-occurrence-matrix.{json,md}`.
- `docs/reports/r4a1-publication-privacy-proposal.md` (propuesta separada; no se reescribió historial ni se publicó).
- Fuera del repositorio: `Kivara-R4A1-Code-Review.zip`, `Kivara-R4A1-Linguistic-Audit.zip` y `SHA256SUMS.txt` en `~/Downloads/Kivara-R4A1-Review/` (directorio local de descargas, no incluido en los ZIPs).
