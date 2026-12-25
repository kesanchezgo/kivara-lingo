# R4B.3 — Cierre de hallazgos de auditoría pre-QA manual

**Fecha:** 2026-12-25  
**Rama:** `fix/r4b3-pre-qa-closeout`  
**Base:** `main` @ `1c78b1922d5bf5fcf2fecb307db715ddfd80aa7a`  
**Commit de código verificado en copia limpia:** `a1b00bf` (`fix(r4b.3): validate target sentence in alignAiBlockForSave`, sobre `7d734a4`)  
**Estado:** bloques 1–4 cerrados; puertas verificadas en copia limpia creada con `git archive HEAD` (solo archivos rastreados, sin `docs/reports/runtime`, sin `*probe*.json` ignorados). Sin `push`, `merge`, `rebase`, `amend`, `reset --hard` ni reescritura de historial. Sin dependencias nuevas. Sin tocar Anki real.

---

## 1. Bloque 1 (ALTA) — Regresión de `word.spans` y alineación exacta de offsets

### Causas corregidas
- `validateSubtitleAiBlock` adjuntaba `spans` sintéticos también a palabras que aparecían una sola vez. Ahora solo conserva `spans` si el modelo los envió explícitamente (`validateSpans`) o si una misma superficie se repite y hay varias entradas (`occurrences.length > 1 && wordCounts > 1`), asignando ocurrencias no reclamadas en orden. Una palabra única y sin spans explícitos ya no lleva offsets que puedan quedar desfasados.
- `SubtitleOverlay.aiView` comparaba textos con `collapse(...)` (normalizaba espacios), por lo que un `\r\n`, espacio antes de salto, espacios dobles o salto doble podía dejar offsets obsoletos. Ahora exige igualdad exacta `sourceText === analyzedText`; si difiere elimina `spans` **tanto de `mwes` como de `words`**.
- `App.handleSaveCard` llamaba a `findSubtitleAiHint` con offsets sobre `identitySentence` aunque `episode.cues[aiCueIndex].text` difiriera. Nuevo helper puro `alignAiBlockForSave` (endurecido en `a1b00bf`): la vía rápida solo se usa si `cueText === undefined` o si `cueText === saveSentence` **y** `(!target || targetSentence === cueText)`, con `targetSentence = target?.sentence ?? saveSentence`; en caso contrario remapea `target` desde `targetSentence` hacia `cueText`, y si falla elimina todos los spans (mwes + words) y omite `offset` para no devolver `null` ni asignar una ocurrencia errónea. Cubre el caso de un remapeo previo fallido en cue solapado donde `target.sentence` aún apunta al texto combinado.

### Archivos y utilidades
- `src/shared/subtitle-ai.ts`: validación de `pendingWords` sin spans sintéticos para apariciones únicas.
- `src/content/ui/ai-view.ts` (nuevo): `stripBlockSpans`, `buildAiView`, `alignAiBlockForSave`; usado por `SubtitleOverlay.tsx` y `App.tsx`.
- `src/content/ui/SubtitleOverlay.tsx`: `aiView` delega en `buildAiView` con igualdad exacta y limpieza de `words` + `mwes`.
- `src/content/ui/App.tsx`: ruta de guardado usa `alignAiBlockForSave` antes de `findSubtitleAiHint`.

### Tests de regresión (`tests/unit/r4b3-ai-view.test.ts`, 8)
- `alignAiBlockForSave` con `cueText === saveSentence` pero `target.sentence` apuntando a un plate combinado: remapea al `saw` correcto y desambigua `ver` / `sierra`; si el remapeo falla elimina spans, omite `offset` y conserva el bloque no nulo y los hints por lemma.
- Palabra única en `"Hello \nworld"` sin spans sintéticos y hint resoluble.
- Homógrafo repetido `saw` en cue CRLF conserva spans `[2,5]` / `[9,12]` y resuelve `ver` / `sierra` por offset.
- Phrasal discontinuo repetido `turned off` en cue CRLF conserva ambos spans y resuelve `apagar` / `aburrir`.
- `buildAiView` con texto renderizado no idéntico elimina spans de MWEs **y** palabras; los hints por lemma siguen resolviendo (`saw` → `sierra`/`ver`, MWE → glosa).
- Cue solapado (`"Look out!\nI saw the bear."` con `aiCueText = "I saw the bear."`): hints de palabra y MWE siguen resolviéndose sin spans.
- `alignAiBlockForSave` remapea `target` a cue CRLF y a `"Hello \nworld"` (`Second` / `world`).
- `alignAiBlockForSave` cuando el remapeo falla devuelve bloque sin spans, sin `offset`, y el hint sigue disponible.

---

## 2. Bloque 2 (ALTA) — `pnpm quality:audit` en clon limpio + knip

- **Problema:** `.gitignore` ignora `docs/reports/**/*probe*.json`; en un clon limpio no existe ningún `enrichment-hover-coverage-probe-*.json` en `docs/reports/final-quality/`, y `quality:audit` fallaba con exit 1.
- **Fix:** nuevo fixture sintético determinista versionado `tests/fixtures/enrichment-hover-coverage-baseline.json` (30 filas, 15 tokens esperados × standard/vip, sin datos de red ni PII, con un `cada día` para ejercitar `suspiciousGloss`). `scripts/evaluate-enrichment-quality.ts` mantiene la prioridad del probe local más reciente si existe, y si no hay ninguno cae explícitamente al fixture (`sourceReport` = `tests/fixtures/enrichment-hover-coverage-baseline.json`). En copia limpia devuelve exit 0 con `evaluatedRows: 30`, `primaryCorrect: 30`, `expectedMissing: 0`, `suspiciousVariantCount: 1`, `vipRegressions: []`.
- **Knip/tailwindcss:** eliminado `tailwindcss` de `ignoreDependencies` en `knip.jsonc`; `pnpm knip` sigue saliendo exit 0 y sin aviso de configuración (los únicos avisos son los tipos exportados preexistentes).

---

## 3. Bloque 3 (MEDIA) — Presupuesto de tokens y prefill Anthropic

- **Gemini Pro:** cuando `geminiThinkingConfig(model) === undefined` (Pro), `maxOutputTokens = Math.max(maxTokens, 1500)`; Flash/Flash-Lite mantienen el `maxTokens` solicitado (600 en el test existente) y `thinkingBudget: 0`.
- **OpenAI `o*`:** `max_completion_tokens = Math.max(maxTokens, 1600)` para dejar margen a razonamiento + respuesta; sin `temperature` ni `max_tokens`. Actualizada la expectativa de `r4b2-audit-closeout.test.ts` a 1600.
- **Anthropic y `openai-compatible`/`anthropic-messages`:**
  - nuevo `anthropicPrefillAllowed(model)` que desactiva el prefill `{ role: 'assistant', content: '{' }` para `/claude-(sonnet|opus|haiku)-4-([6-9]|\d{2,})/i` (`claude-sonnet-4-6`, `claude-opus-4-7`, etc.) y lo mantiene en `claude-haiku-4-5`;
  - `compatBody` acepta `includePrefill`; `callAiJson` no envía prefill en Claude 4.6+;
  - si Anthropic o un endpoint `anthropic-messages` responde HTTP 400 cuando se envió prefill, reintenta **una vez** sin el mensaje de prefill y parsea con `anthropicJsonText(json, false)`.
- **Tests (`tests/unit/r4b3-ai-transport.test.ts`, 6):** Gemini Pro ≥1500 sin `thinkingConfig`; Flash 600 + `thinkingBudget: 0`; `o4-mini` ≥1600 sin `temperature`/`max_tokens`; `claude-sonnet-4-6` y `claude-opus-4-7` sin prefill y JSON completo; `claude-haiku-4-5` conserva prefill; modelo custom con 400 reintenta una vez sin prefill; `anthropic-messages` compatible sin prefill en 4.6+ y con reintento único en custom.

---

## 4. Bloque 4 (MEDIA/latente) — `wantsEtymology` y `bucketIsActive`

- `orchestrator.ts`: `wantsEtymology = needed == null || needed.has('etymology')`. Una solicitud VIP completa (`neededBuckets` omitido, `needed === null`) ya no filtra Etymonline cuando Capa 0 cubrió bilingüe+monolingüe+IPA, preservando la coherencia con `fullCacheKey` como superset de subconjuntos.
- `bucketIsActive`: `mobyThesaurus`, `thesaurusCom` y `wordHippo` quedan bajo `vip.enabled && (...)`, igual que `merriamWebsterThesaurus`/`ozdic`; `datamuse` sigue siendo Standard y cuenta aunque VIP esté apagado.
- Tests en `tests/unit/r4b-local-first.test.ts` (12 tests): VIP con Capa 0 cubierta y `neededBuckets` omitido ejecuta Etymonline y omite Moby/Thesaurus/WordHippo; con VIP apagado y `datamuse:false`, `core+synonyms` produce la misma clave normalizada que `core`.

---

## 5. Puertas en copia limpia (solo archivos rastreados)

Copia creada con `git archive HEAD | tar -x -C <temp>` desde el commit `a1b00bf`; verificado `docs/reports/runtime` ausente y ausencia de `*probe*.json` versionados/ignorados; `node_modules` enlazado como junction y `PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false` para no reinstalar. El script de line endings se ejecutó dentro de un `git init` temporal de esa copia (solo cambia el índice local de la copia).

| Puerta | Comando | Resultado en copia limpia |
|---|---|---|
| Line endings | `node scripts/check-line-endings.mjs` | **exit 0** — 942 archivos rastreados limpios (LF + salto final) |
| Suite completa | `pnpm test` | **396 archivos / 3211 pruebas — 3211 passed, 0 failed** |
| Typecheck | `pnpm typecheck` | **exit 0** |
| ESLint estricto | `npx eslint --max-warnings=0 "src/**/*.{ts,tsx}" "tests/**/*.{ts,tsx}" "scripts/**/*.{ts,mts,cjs,mjs}"` | **exit 0** (0 errores, 0 warnings) |
| Iconos | `pnpm icons:check` | **exit 0** — 96 iconos · 118 variantes |
| Knip | `pnpm knip` | **exit 0** |
| Quality audit | `pnpm quality:audit` | **exit 0** — usa `tests/fixtures/enrichment-hover-coverage-baseline.json` (30 filas, 30 primarias correctas, 0 missing, 1 variante sospechosa, 0 regresiones VIP) |
| Build dev | `rm -rf dist && NODE_ENV=development pnpm build && node scripts/measure-dist.mjs` | **exit 0** |
| Build prod | `rm -rf dist && NODE_ENV=production pnpm build && node scripts/measure-dist.mjs` | **exit 0**, salida y bytes idénticos a dev |
| Dist artifacts | `pnpm exec vitest run tests/unit/dist-artifacts.test.ts` | **15/15 passed** |
| E2E audio | `pnpm test:e2e:audio` | **4/4 passed** |
| E2E focales | Playwright: `reused-note`, `overlap-save`, `looking-into-save`, `popover-human-path`, `popover-stability`, `r4a1-caption-stability`, `overlap-cues` | **16/16 passed** (sin tocar Anki real) |
| Privacidad/PII | escaneo de líneas añadidas del diff (`src/`, `tests/`, `scripts/`, `docs/`) | **0 rutas locales, 0 claves, 0 correos, 0 endpoints locales en `src/`** (756 líneas añadidas revisadas) |

### Presupuestos exactos (idénticos en dev y prod)

| Artefacto | Medido | Presupuesto | Margen |
|---|---:|---:|---:|
| CONTENT | 1.423.006 B (1389,7 KB) | 1.536.500 B (1500,5 KB) | 110,8 KB |
| SW | 471.649 B (460,6 KB) | 473.248 B (462,2 KB) | **1.599 B (1,6 KB)** |
| FONTS | 105.912 B (103,4 KB) | 112.640 B (110,0 KB) | bajo presupuesto |
| DICT | `yomitan-Dced3rm1.js` (2204,3 KB) | — | — |

Baselines intactos: `SERVICE_WORKER_BASELINE_BYTES = 420000`, `CONTENT_SCRIPT_BASELINE_BYTES = 1280500`; sin cambios en `package.json`/`pnpm-lock.yaml`. El margen SW baja de 2.004 B a 1.599 B por los helpers añadidos, pero sigue dentro del techo sin tocar baselines.

### Archivos modificados/nuevos en el commit de código

- Modificados: `src/shared/subtitle-ai.ts`, `src/background/ai-providers.ts`, `src/background/enrichment/orchestrator.ts`, `src/content/ui/App.tsx`, `src/content/ui/SubtitleOverlay.tsx`, `scripts/evaluate-enrichment-quality.ts`, `knip.jsonc`, `tests/unit/r4b-local-first.test.ts`, `tests/unit/r4b2-audit-closeout.test.ts`.
- Nuevos: `src/content/ui/ai-view.ts`, `tests/fixtures/enrichment-hover-coverage-baseline.json`, `tests/unit/r4b3-ai-view.test.ts` (8 tests), `tests/unit/r4b3-ai-transport.test.ts` (6 tests).
- Informes: `docs/reports/r4b3-report.md`, `docs/reports/r4b3-gates.json` (commit posterior solo de documentación; sin cambios de código).

---

## 6. Checklist manual pendiente (Chrome + Anki real)

1. Cargar `dist/` de la rama en `chrome://extensions` (build de producción).
2. Ajustes → IA → “Probar conexión” con loopback sin key, cambiando modelo/puerto; confirmar latencia real y que un endpoint/modelo B inválido no devuelve OK cacheado.
3. Ajustes → Tarjetas → estilos `Palabra` y `Palabra + Frase`, preview con `nuance` y resaltado del objetivo.
4. YouTube/Netflix: AutoPause, slider vertical, subtítulos duales IA, hover sobre palabra única (con cue CRLF/espacios), palabras dentro de phrasal discontinuo sin heredar el verbo (`music`), homógrafos repetidos (`saw`) y MWEs repetidos (`turned off`) en la ocurrencia correcta; guardado desde overlay y rail con cue normalizado/CRLF.
5. Anki real en mazo de prueba: `<b class="kvl-target">`, dedup con puntuación (`ring.`), `bilingual` 1–3 glosas, `nuance` limpia, tags `kivara::expression`/`kivara::sense::…` sin paréntesis decorativos, audio/fotograma.
6. Ajustes → caché → limpiar IA: debe vaciar `subtitle_ai_cache` y contabilizarlo en estadísticas.
