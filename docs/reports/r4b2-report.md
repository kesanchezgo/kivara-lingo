# R4B.2 — Cierre de auditoría exhaustiva pre-QA manual

**Fecha:** 2026-12-25  
**Rama:** `fix/r4b2-audit-closeout`  
**Base:** `main` @ `c3ed3adf85e59d97ee2c752197f8d1f927109cbe`  
**Estado:** todos los bloques R4B.2 cerrados, puertas en verde, sin `push`, `merge`, `rebase`, `amend`, `reset --hard` ni reescritura de historial. Sin dependencias nuevas. Sin tocar Anki real.

---

## 1. Resumen

Se corrigieron los defectos detectados en la auditoría de `main` (`c3ed3ad`): CI rota en clon limpio, regresión de deduplicación Anki por `htmlToPlain`, crash silencioso con `local === null` en hover, falsos positivos de caché en «Probar conexión» IA, glosas legítimas bloqueadas, cruce de sentidos en homógrafos/MWEs repetidos, fallo de caché `hover → save` con `KivaraLingo`, riesgos de prompt-injection en el transporte IA, y limpiezas de UX/rendimiento/privacidad.

**Resultado de puertas finales:** 394 archivos / **3195 pruebas** en verde (también en copia limpia sin `docs/reports/runtime`), typecheck/ESLint/knip/icons/quality audit exit 0, E2E audio 4/4, E2E focales 16/16, build determinista `development` vs `production`, **SW 471.244 B / 473.248 B (margen 2.0 KB, 2.004 B exactos)** y CONTENT 1.422.629 B / 1.536.500 B (margen 111.2 KB).

---

## 2. Bloque 0 — Transporte IA, seguridad y ahorro SW

| Hallazgo | Archivo / causa | Fix | Test de regresión |
|---|---|---|---|
| H17 + o1/o3/o4 + duplicación HTTP | `src/background/ai-providers.ts`: `buildPrompt` v1 en español interpolaba `token`/`sentence` entre comillas; `callOpenAi` no usaba `max_completion_tokens`; tres transportes duplicaban `callAiJson`. | `callAiProvider` delega en `callAiJson` para `openai`, `anthropic`, `google-ai` y `openai-compatible`, con `COMPAT_ENRICH_SYSTEM` e `input: { sourceLang, nativeLang, token, sentence, platform }`. Se eliminaron `buildPrompt`, `callOpenAi`, `callAnthropic`, `callGemini` y `callCompatibleEnrichment`. `callAiJson` conserva `max_completion_tokens` para `/^o\d/i` y los códigos de error por proveedor. | `r4b2-audit-closeout.test.ts` (INPUT como dato, `o4-mini` con `max_completion_tokens`, error de clave); `ai-timeouts.test.ts`, `gemini-thinking.test.ts`, `r4b-ai-http.test.ts`. |
| Rechazo 400/422 de `reasoning_effort` / `response_format` | `ai-providers.ts`: el reintento de `openai-compatible` quitaba `response_format` pero seguía enviando `reasoning_effort`. | `postCompat(includeResponseFormat, includeReasoningEffort)` reintenta una sola vez sin ambos campos ante HTTP 400 o 422 en formato `openai-chat`, manteniendo el prompt JSON estricto. | `r4b2-audit-closeout.test.ts` (422 → segundo intento sin `response_format` ni `reasoning_effort`) y `r4b-ai-http.test.ts`. |
| Logs ruidosos en producción | `console.info` incondicional en `enrichment/merge.ts`, `fetcher.ts`, `linguee.ts`, `britannica-dictionary.ts`. | Todos pasan por `devLog` de `src/shared/logger.ts` (silenciosos en build de producción sin `kivaraDebug`). | Sin dependencia de consola; suite completa y E2E verificadas. |

**Ahorro SW:** al eliminar los tres transportes duplicados y sus prompts se recuperó margen real en el service worker: de **772 B** en R4B.1 a **2.004 B** (1,96 KiB) en R4B.2, sin ampliar baselines. `SERVICE_WORKER_BASELINE_BYTES` sigue en 420.000 y `CONTENT_SCRIPT_BASELINE_BYTES` en 1.280.500.

---

## 3. Bloque 1 — CI y puertas en clon limpio

1. **`tests/unit/mw-thesaurus.test.ts`**: el test dependía de `docs/reports/runtime/fixtures/mw-thesaurus` (excluido del espejo público). Se crearon fixtures HTML deterministas y mínimos en `tests/fixtures/mw-thesaurus/` (`run.html`, `support.html`, `lit.html`, `piece-of-cake.html`), sin scripts ni datos reales; se actualizó la ruta del test y el comentario de `mw-thesaurus.ts`. Los 10 casos pasan.
2. **`scripts/evaluate-enrichment-quality.ts`**: `DEFAULT_REPORT` apuntaba a un archivo eliminado. Ahora resuelve automáticamente el `enrichment-hover-coverage-probe-*.json` más reciente (orden lexicográfico descendente) en `docs/reports/final-quality/` y falla con mensaje legible si no hay candidatos. `pnpm quality:audit` termina exit 0.
3. **Build determinista**: `vite.config.ts` pasa a función de config; en `command === 'build'` fija `process.env.NODE_ENV = 'production'` y `__DEV__ = false`, sin afectar a `vite dev` ni Vitest. `scripts/measure-dist.mjs` usa la misma regla de nombre `/(^|\/)yomitan-[A-Za-z0-9_-]+\.js$/` que `dist-artifacts.test.ts`. `NODE_ENV=development pnpm build` y `NODE_ENV=production pnpm build` producen medidas idénticas (`CONTENT 1422629`, `SW 471244`, `FONTS 105912`).

---

## 4. Bloque 2 — Bugs ALTA en runtime

1. **`htmlToPlain` (`src/shared/anki-text.ts`)**: las etiquetas de bloque/salto (`br`, `div`, `p`, `li`, `ul`, `ol`, `tr`, `td`, `th`, `h1-h6`, `hr`, `blockquote`) se sustituyen por espacio; las inline (`b`, `span`, etc.) se eliminan sin insertar espacio. Así `<b class="kvl-target">ring</b>.` → `ring.`, sin romper dedup/idempotencia de Anki. Tests en `r4b2-audit-closeout.test.ts`.
2. **Null-safety en `resolve-word.ts`**: `local!.translation` y `local!.bilingual ?? local!.translation` sustituidos por `local?.translation ?? ''` y `local?.bilingual ?? local?.translation ?? ''`; ternario redundante de `synonyms` limpiado. Test `r4b2-resolve-null.test.ts` con diccionario local nulo, traducción remota lenta y enriquecimiento válido: emite fase `enrichment` sin error.
3. **Glosas reales en español (`isLexicalGloss`, `capture-orchestrator.ts`)**: eliminada la lista negra ad-hoc que bloqueaba `regalo`, `taxista`, `cuando`, `porque`, `aunque`, `mientras`, `entonces`. Se mantienen los límites estructurales (≤5 palabras, ≤64 chars, sin puntuación de oración). Tests en `r4b-capture-quality.test.ts` para `gift → regalo`, `taxi driver → taxista`, `although → aunque`, `while → mientras`, con `kivara::sense::*`.
4. **Caché IA y «Probar conexión»**:
   - `aiCacheKey` incluye `model`, `baseUrl` y `apiFormat` (parámetros opcionales al final).
   - `AiEnrichRequest.bypassCache?: boolean`; `enrichWithAi` salta lectura/escritura de `ai_cache` y usa una clave de `inflight` separada cuando `bypassCache` es true.
   - `AiByokSection.tsx` envía `bypassCache: true` en `AI_ENRICH` de prueba.
   - Tests: `r4b2-ai-cache.test.ts` (modelo/endpoint A no produce falso OK en B; `bypassCache` fuerza llamada real sin leer/escribir caché) y `r4b-ai-ui.test.tsx` (el mensaje de prueba incluye `bypassCache: true`).
5. **Desambiguación por ocurrencia en subtítulos (`src/shared/subtitle-ai.ts`)**:
   - `SubtitleAiWord` admite `spans?` retrocompatible.
   - `validateSubtitleAiBlock` conserva spans válidos del modelo; si faltan, asigna ocurrencias contiguas no reclamadas en orden a entradas repetidas (`saw` → `[2,5]` y `[8,11]`) y hace lo mismo con MWEs repetidos (incluido phrasal discontinuo `turned off` → `turned` + `off` sin comerse `him`). Si hay una sola entrada para una palabra repetida ambigua, no inventa spans.
   - `findSubtitleAiHint` prioriza el MWE cuyo span contiene `offset` y no devuelve un MWE con spans explícitos en otra posición; para `words` prioriza el span que contiene `offset` y, sin spans, desempata por `lemma` exacto antes que por superficie.
   - Tests en `r4b-subtitle-ai.test.ts`: doble `saw` y doble `turned off` con spans distintos y hints correctos por offset.
6. **BaseUrl en clave de subtítulos (`Bloque 3.3`, adelantado aquí por dependencia)**: `SubtitleAiCacheKeyInput.baseUrl?` incluido en `subtitleAiCacheKey`; `subtitle-ai-lookahead.ts` pasa `settings.baseUrl`. Test de clave actualizado (7 segmentos y diferencia por `baseUrl`).

---

## 5. Bloque 3 — Caché R4B, rendimiento, manifest y UX

1. **Caché `hover → save` con `KivaraLingo` + etimología viva (`orchestrator.ts`)**:
   - `bucketIsActive(bucket, vip)` normaliza los buckets de texto: `image` nunca entra en la clave `|text|` (siempre lazy), `etymology` solo si `vip.enabled && vip.etymonline`, y synonym/audio/youglish solo si tienen fuentes activas para ese `vip`.
   - `POPOVER_BUCKETS` y el mapeo por defecto de `KivaraLingo` producen la misma clave efectiva en modo Standard → hit de caché de texto 0 ms al guardar (con o sin frame), manteniendo la separación cuando los conjuntos de buckets de texto difieren.
   - En VIP con `etymology` solicitado explícitamente, `etymonline` no se filtra por `localCovered`; en non-VIP/hover sigue sin ejecutarse. Los demás scrapers pesados (`mobyThesaurus`, `thesaurusCom`, `wordHippo`) siguen omitiéndose sin VIP o con Capa 0 cubierta.
   - Tests en `r4b-local-first.test.ts` (claves separadas/no contaminación, imagen fuera de la clave, hit `POPOVER_BUCKETS` → `KivaraLingo`, Etymonline vivo en VIP).
2. **`subtitle_ai_cache` en administración de caché**: `cache-admin.ts` suma la tabla al bucket `ai` en `getCacheStats` y la vacía con `clearCaches('ai')` y `clearCaches('all')`, sin nuevos strings UI ni cambios en los 5 buckets. `enrichment/cache.ts` añade barrido best-effort de filas expiradas de `subtitle_ai_cache`. Test nuevo en `cache-admin.test.ts` (contabiliza y vacía en `ai`/`all`, sin tocar `saved_notes`).
3. **`TranscriptRail`**: separa `baseLineTokens` (solo depende de `cues`/`lang`) y memoriza el merge de MWEs por cue con `WeakMap` indexado por el array base y la referencia `mwes`; los cues sin MWEs y las filas intactas conservan identidad referencial y no se re-tokeniza todo el episodio al llegar cada bloque IA.
4. **Cosecha de sesión (`App.tsx`, `SessionHarvestCard.tsx`)**:
   - `onCreateCards` pasa `item.gloss ? 'local-default' : undefined` (la glosa viene de `lookupDictionary`, no es contextual).
   - El flash/sonido/espera de 260 ms solo se ejecuta si `willCaptureLiveFrame` (frame vivo realmente capturable); los guardados desde rail/cosecha sin frame vivo no marcan falso `failed`.
   - `harvestCreating` mantiene `SessionHarvestCard` montada durante el lote (`captureView === null || harvestCreating`) y `SessionHarvestCard` añade estado `creating` que deshabilita el botón «Crear tarjetas» y evita doble clic. Test de doble clic en `r4b-harvest.test.tsx`.
5. **`manifest.json`**: añadido `*://*.mapple.fun/*` a `web_accessible_resources[0].matches`. Test en `manifest-hosts.test.ts` comprueba que todos los hosts de `content_scripts[0].matches` están cubiertos por `web_accessible_resources`.

---

## 6. Bloque 4 — Limpiezas menores

1. **`ai-presets.ts`**: regex OpenAI `/^(gpt|o\d|chatgpt)/i`; `o4-mini`/`o3-mini` se conservan. Test en `r4b2-audit-closeout.test.ts` y `ai-presets.test.ts`.
2. **`shouldUseWebImageFallback`**: normalización Unicode `\p{L}\p{N}`; `猫`, `사과`, `дом` devuelven `true`; palabras funcionales siguen `false`. Test en `r4b2-audit-closeout.test.ts`.
3. **`useSubtitleAiLookahead`**: cortocircuito cuando `sourceLang` y `targetLang` comparten los dos primeros caracteres (ni petición al SW ni reintentos); `rememberAiTranslation` solo se llama si el texto vivo del cue coincide exactamente con el cue analizado. Tests en `r4b-lookahead-hook.test.tsx`.
4. **`aiCueText`**: `SubtitleOverlay` acepta `aiCueText` y `App.tsx` le pasa `episode.cues[activeCueIndex]?.text`; `aiView` compara `sourceText` contra ese texto real en vez de contra `targetSentence` (ambos derivaban de `cue.text`).
5. **`ai-mwes.ts`**: los fallbacks `contiguousSpan` y `discontinuousTwoWordSpans` pliegan tildes y apóstrofos tipográficos con mapa de offsets UTF-16, igual que `subtitle-ai.ts`. Test de `cafe con leche` sobre `café con leche` en `r4b-subtitle-ai.test.ts`.
6. **`capture-orchestrator.ts`**: `safeFilename` añade secuencia monotónica (`_${Date.now()}_${seq}`) para evitar colisiones en el mismo ms; en el bucle de rescate de mazo/modelo se lanza el error real posterior al rescate (`rescued ? failure : err`) en lugar del `err` inicial obsoleto si el reintento falla. Test en `anki-autoprovision.test.ts`.
7. **`senseTag` (`word-identity.ts`)**: limpia comillas, paréntesis/corchetes decorativos y puntuación externa: `bajar (el volumen)` → `kivara::sense::bajar-el-volumen`, `"correr".` → `kivara::sense::correr`. Tests en `r4b2-audit-closeout.test.ts` y `audit-round5.test.ts`.
8. **`Slider` (`controls.tsx`)**: `numVal = Number.isFinite(Number(value)) ? Number(value) : lo`; evita `NaN` en `<input type="range">` con snapshots parciales. Test `r4b2-slider.test.tsx`.
9. **`PRIVACY.md` / `README.md`**: documentados `*.mapple.fun`, la exposición de recursos locales al content script y el fallback de subtítulos externos de Stremio (`v3-cinemeta.strem.io` / `opensubtitles-v3.strem.io`), en paridad con `manifest.json`.

---

## 7. Puertas finales reproducidas en el árbol final

| Puerta | Comando | Resultado |
|---|---|---|
| CI limpia simulada | copia temporal con `git ls-files --cached --others --exclude-standard` (sin `docs/reports/runtime`) + `pnpm test` | **394 archivos / 3195 pruebas — 3195 passed, 0 failed**; `runtime absent` confirmado |
| Suite completa local | `pnpm test` | **394 archivos / 3195 pruebas — 3195 passed, 0 failed** |
| Line endings | `node scripts/check-line-endings.mjs` | **exit 0** (archivos rastreados limpios, LF + salto final) |
| Typecheck | `pnpm typecheck` | **exit 0** |
| ESLint estricto | `npx eslint --max-warnings=0 "src/**/*.{ts,tsx}" "tests/**/*.{ts,tsx}" "scripts/**/*.{ts,mts,cjs,mjs}"` | **exit 0** (0 errores, 0 warnings) |
| Iconos | `pnpm icons:check` | **exit 0** (96 iconos · 118 variantes) |
| Knip | `pnpm knip` | **exit 0** |
| Quality audit | `pnpm quality:audit` | **exit 0** |
| Build dev | `NODE_ENV=development pnpm build && node scripts/measure-dist.mjs` | **exit 0** |
| Build prod | `NODE_ENV=production pnpm build && node scripts/measure-dist.mjs` | **exit 0**, salida idéntica a dev |
| Dist artifacts | `pnpm exec vitest run tests/unit/dist-artifacts.test.ts` | **15/15 passed** |
| E2E audio | `pnpm test:e2e:audio` | **4 passed** |
| E2E focales | Playwright sobre `reused-note`, `overlap-save`, `looking-into-save`, `popover-human-path`, `popover-stability`, `r4a1-caption-stability`, `overlap-cues` | **16 passed, 0 failed** |
| Privacidad/PII | escaneo del diff añadido y archivos nuevos | **0 rutas locales, 0 claves/emails, 0 endpoints locales en `src/`** |

### Presupuestos finales (idénticos en dev y prod)

| Artefacto | Medido | Presupuesto | Margen |
|---|---:|---:|---:|
| CONTENT | 1.422.629 B (1389,3 KB) | 1.536.500 B (1500,5 KB) | 111,2 KB |
| SW | 471.244 B (460,2 KB) | 473.248 B (462,2 KB) | **2.004 B (1,96 KiB)** |
| FONTS | 105.912 B (103,4 KB) | 112.640 B (110,0 KB) | bajo presupuesto |
| DICT | `yomitan-Dced3rm1.js` (2204,3 KB) | — | — |

Baselines sin cambios: CONTENT 1.280.500 B + 250 KiB; SW 420.000 B + 52 KiB. El margen SW pasó de 772 B (R4B.1) a 2.004 B (R4B.2) tras unificar el transporte IA.

### Pruebas nuevas/actualizadas principales

- Nuevas: `tests/unit/r4b2-audit-closeout.test.ts`, `r4b2-ai-cache.test.ts`, `r4b2-resolve-null.test.ts`, `r4b2-slider.test.tsx`.
- Ampliadas: `r4b-subtitle-ai.test.ts` (ocurrencias `saw`/`turned off`, plegado `ai-mwes`), `r4b-local-first.test.ts` (claves por buckets/imagen/Kivara/Etymonline), `cache-admin.test.ts` (`subtitle_ai_cache`), `r4b-capture-quality.test.ts` (glosas reales), `r4b-lookahead-hook.test.tsx` (mismo idioma/cue mutado), `r4b-harvest.test.tsx` (doble clic), `anki-autoprovision.test.ts` (error posterior al rescate), `manifest-hosts.test.ts` (cobertura mapple), `ai-presets.test.ts`, `word-identity.test.ts`, `mw-thesaurus.test.ts` (fixtures públicas).
- Eliminado `docs/reports/runtime` como dependencia de pruebas: los fixtures de M-W viven ahora en `tests/fixtures/mw-thesaurus/`.

---

## 8. Checklist breve de prueba manual final (Chrome + Anki real)

Ejecutar solo cuando des el visto bueno; no se tocó Anki real durante R4B.2.

1. **Carga `dist/`** de `fix/r4b2-audit-closeout` en `chrome://extensions` (build de producción final).
2. **Ajustes → IA (BYOK/local)**: configura `OpenAI compatible`, URL loopback, modelo y API key vacía; pulsa «Probar conexión» dos veces seguidas y cambia de modelo/puerto para confirmar que siempre mide conectividad real (sin falso OK cacheado).
3. **Ajustes → Tarjetas**: alterna `Palabra` / `Palabra + Frase` y comprueba vista previa con `nuance`/matiz y resaltado `<b class="kvl-target">`; confirma modelo `KivaraLingo` v2 con 19 campos.
4. **Diccionarios**: instala Wiktionary EN→ES y EN IPA; confirma lookup de `running` con español + IPA.
5. **YouTube/Netflix**:
   - AutoPause conserva frase/traducción; mover ratón no salta el subtítulo; slider vertical 70–85% funciona;
   - traducciones de escena IA y MWEs subrayados aparecen al cargar bloques; hover sobre `music` en «turn the music down» no hereda el phrasal; `saw`/`turn off` repetidos muestran el sentido de la ocurrencia correcta;
   - caché hover → save con `KivaraLingo`: segundo acceso/guardado no repite fuentes de texto; `etymology` sigue viva en VIP;
   - al llegar al final de un vídeo corto, «Sugerir con IA» en la cosecha no parpadea entre tarjetas y no permite doble creación.
6. **Anki real (mazo de prueba)**: guarda 1 palabra polisémica y 1 expresión; verifica `sentence` con `<b class="kvl-target">` y dedup correcto con puntuación (`ring.`, `run`, `turn it off`), `bilingual` 1–3 glosas, `nuance` sin duplicar bilingual ni `phrasal_verb` crudo, tag `kivara::expression`/`kivara::sense::…` sin paréntesis decorativos, audio/fotograma y anverso elegido.
7. **Caché**: «Limpiar caché → IA» debe vaciar también bloques de subtítulos (`subtitle_ai_cache`) y las estadísticas deben contabilizarlos.

---

## 9. Entregables

- `docs/reports/r4b2-report.md` — este informe.
- `docs/reports/r4b2-gates.json` — puertas y presupuestos estructurados.
- Código y pruebas en `src/**`, `tests/unit/r4b2-*`, `tests/fixtures/mw-thesaurus/**`.
- Sin push, merge a `main`, rebase, amend, reset --hard ni publicación; rama local `fix/r4b2-audit-closeout` creada desde `main` remoto `c3ed3ad`.
