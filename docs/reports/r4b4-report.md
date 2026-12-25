# R4B.4 — Cierre de hallazgos de QA manual sobre `main` (`67691f7a`)

**Fecha:** 2026-12-25  
**Rama:** `fix/r4b4-manual-qa-fixes`  
**Base:** `main` @ `67691f7a373c4bd5d03a7b350e2e3760269089ba`  
**Commit de código verificado en copia limpia:** `ea3aa61` (`fix(r4b.4): close manual QA findings`)  
**Estado:** bloques 1–3 implementados y bloque 4 documentado; puertas verificadas en copia limpia creada con `git archive HEAD` (solo archivos rastreados, sin `docs/reports/runtime` ni `*probe*.json` ignorados). Sin dependencias nuevas, sin cambios en `package.json`/`pnpm-lock.yaml`, sin tocar baselines de tamaño, `defaultAiProvider` sigue en `'disabled'`, sin tocar Anki real durante código/tests.

---

## 1. Bloque 1 [ALTO] — `ANKI_FIELDS` bajo demanda sin saturar AnkiConnect

### Causa corregida
`CardsTab.refreshAnki()` lanzaba `Promise.all(lists.models.map(... ANKI_FIELDS ...))` para todos los modelos. Con 53 modelos reales, AnkiConnect devolvía `Failed to fetch` en 46–48 peticiones; el catch del service worker respondía `{ fields: [] }` sin indicar error y `CardsTab` guardaba `fieldsByModel[model] = []`, pisando `FALLBACK_FIELDS['KivaraLingo']`. Resultado: «This note type has no fields» y vista previa vacía.

### Cambios
- `src/shared/types.ts`: `AnkiFieldsResponse` añade `ok?: boolean` y `error?: string` manteniendo `fields: string[]`.
- `src/background/service-worker.ts`: el catch de `ANKI_FIELDS` devuelve `{ fields: [], ok: false, error }` (retrocompatible).
- `src/app/components/tabs/CardsTab.tsx`:
  - eliminado el `Promise.all` sobre todos los modelos;
  - `ANKI_FIELDS` se pide solo para `mapping.modelName`, primero en `refreshAnki()` y de forma lazy en un `useEffect` al cambiar de modelo con `conn === 'connected'`;
  - caché por `(ankiUrl, modelName)` en `fieldsCacheRef`/`fieldsByKey`, invalidada al reconectar, cambiar URL o API key, con `fieldsSeqRef` y `mountedRef`;
  - un reintento de 200 ms si la respuesta falla (`ok: false`, `error` o excepción);
  - nunca se guarda `[]` ante un fallo: solo se cachea una respuesta válida; si ambos intentos fallan se conserva `FALLBACK_FIELDS['KivaraLingo']`.
- `tests/helpers/anki-messages.ts`: el fake de mensajes refleja `ok: false, error` en el catch de `ANKI_FIELDS`.

### Tests añadidos (`tests/unit/r4b4-cards-fields.test.tsx`, 5 tests)
- Anki con 55 modelos: abrir `CardsTab` hace **1 sola** llamada `ANKI_FIELDS` (la del modelo seleccionado) y carga `19/19` campos de `KivaraLingo`.
- Cambiar a otro modelo dispara una llamada bajo demanda y al volver al primero no repite la llamada (caché).
- Primer `ANKI_FIELDS` fallido + reintento correcto → carga 19 campos.
- Dos intentos fallidos → conserva los 19 campos de `FALLBACK_FIELDS` y no muestra «no fields».
- Vista previa con `buildPreviewData()` real: `nuance` visible con IA activa y oculta con IA desactivada (ver bloque 2).

---

## 2. Bloque 2 [MEDIO] — Vista previa de tarjeta con `nuance` de muestra

- `src/shared/preview-data.ts`: `PreviewData` añade `ai?: { synonyms?, collocations?, nuance?, register? }`; `SAMPLE` incorpora una muestra determinista para `these days`:
  - `nuance: 'Colloquial — refers to the current period in contrast with the past'`
  - `register: 'informal'`
- `CardsTab.tsx` ya propagaba `mockData` a `previewCard`, por lo que `CardPreview.fieldValue('ai-nuance')` recibe ahora `card.ai?.nuance` sin llamadas de red.
- `CardPreview` sigue ocultando el bloque `Matiz y contexto` cuando `aiOn === false` y lo muestra en Back cuando hay IA configurada.
- El resaltado visual del objetivo en la vista previa usa los spans de React de `ClozeSentence`; las notas reales de Anki sí llevan el HTML literal `<b class="kvl-target">` (verificado en QA manual).

### Tests
Incluidos en `tests/unit/r4b4-cards-fields.test.tsx`: montaje real de `CardsTab` con `buildPreviewData()` (sin inyectar `card.ai` a mano), flip a Reverso con IA configurada → aparece `Matiz y contexto` y la cadena de muestra; con IA desactivada no aparece. No se rompen `i18n-no-literals`, `mock-copy-parity`, `cards-tab-parity` ni `r4b-model`.

---

## 3. Bloque 3 [MEDIO] — Clasificación honesta de errores en «Probar conexión»

### Transporte (`src/background/ai-providers.ts`)
- En `postJson`, cuando `!resp.ok` y el status es `400`/`404`, se lee de forma segura y acotada (`readBounded` con timeout de 1000 ms) un fragmento del cuerpo de error.
- Si el cuerpo (JSON `error.message` / `error` / `message` o texto) indica modelo inexistente (`model ... not found` / `does not exist` / `unknown`, o `not found ... model`), se añade el sufijo fijo `: model not found` al error (`Endpoint 404: model not found`), sin volcar nunca el cuerpo ni secretos.
- Un 404 genérico (p. ej. `404 page not found`) sigue devolviendo `Endpoint 404` (compatible con los tests existentes).

### Clasificador e i18n
- `src/shared/ai-test-errors.ts`: nueva clase `'modelNotFound'` y `'unreachable'`; nuevas claves `aicompat.errModelNotFound` y `aicompat.errUnreachable`.
  - `modelNotFound` tiene prioridad sobre el 404 genérico;
  - `Failed to fetch` / `NetworkError` / `connection refused` / `connection reset` / `ERR_CONNECTION_REFUSED` → `unreachable`; en loopback (`isLocalBaseUrl`) devuelve `aicompat.errUnreachable`; fuera de loopback conserva `aicompat.errCors` salvo `connection refused/reset` explícito;
  - un CORS explícito (`cors`, `cross-origin`, `blocked by client`) sigue devolviendo `aicompat.errCors`.
- `src/shared/i18n/common.ts` (ES/EN, paridad exacta):
  - ES: `404 · El modelo no existe en este servidor. Comprueba el ID exacto del modelo.`
  - ES: `No se pudo conectar al servidor local. Comprueba que está en marcha y que el puerto es correcto; en Ollama, revisa también OLLAMA_ORIGINS=chrome-extension://*`
  - EN: `404 · Model not found on this server. Check the exact model ID.`
  - EN: `Could not reach the local server. Check it is running and the port is correct; in Ollama, also check OLLAMA_ORIGINS=chrome-extension://*`

### Tests
- `tests/unit/ai-test-errors.test.ts` actualizado (14 tests): 404 modelo ≠ 404 endpoint, loopback `Failed to fetch` → `errUnreachable`, CORS explícito → `errCors`.
- `tests/unit/r4b4-ai-errors.test.ts` (4 tests): 404 con cuerpo `{"error":{"message":"model 'bad-model' not found"}}` → `Endpoint 404: model not found` + `aicompat.errModelNotFound`; 404 genérico → `Endpoint 404` + `err404`; loopback `Failed to fetch` y `net::ERR_CONNECTION_REFUSED` → `errUnreachable`; CORS explícito → `errCors`.

---

## 4. Bloque 4 [DECISIÓN] — `nuance` con `enrichOnSave = false`

No se modifica `capture-orchestrator.ts` (decisión de diseño):

- `request.aiSenseNote` ya alimenta el campo `monolingual` en `capture-orchestrator.ts` (`authoritativeAiDefinition` → `ctx.monolingual`), por lo que copiarlo también a `nuance` duplicaría información en dos campos.
- Para MWEs, `ctx.aiCategory` ya permite que `buildAiNuance` rellene `nuance` (p. ej. «Phrasal verb») incluso con `enrichOnSave = false`.
- Cuando no hay datos de enriquecimiento suficientes, `nuance` queda vacío y el template `{{#nuance}}` lo oculta en la tarjeta; no se fuerza relleno artificial.
- Con `enrichOnSave = true`, la QA manual verificó `nuance` limpia (`Natural in conversation. — informal`, `matiz contextual de la escena — informal — Phrasal verb`), sin `phrasal_verb` crudo ni paréntesis decorativos. Este comportamiento se mantiene.

---

## 5. Puertas en copia limpia (solo archivos rastreados)

Copia creada con `git archive HEAD | tar -x -C <temp>` desde `ea3aa61`; verificado `docs/reports/runtime` ausente y ausencia de `*probe*.json`; `node_modules` enlazado como junction y `PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false`. El script de line endings se ejecutó dentro de un `git init` temporal de la copia.

| Puerta | Comando | Resultado en copia limpia |
|---|---|---|
| Line endings | `node scripts/check-line-endings.mjs` | **exit 0** — 944 archivos rastreados limpios (LF + salto final) |
| Suite completa | `pnpm test` | **398 archivos / 3222 pruebas — 3222 passed, 0 failed** |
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
| Privacidad/PII | escaneo de líneas añadidas del diff completo (`src/`, `tests/`, `scripts/`, `docs/`) | **0 rutas locales, 0 claves, 0 correos, 0 endpoints locales en `src/`** |

### Presupuestos exactos (idénticos en dev y prod)

| Artefacto | Medido | Presupuesto | Margen |
|---|---:|---:|---:|
| CONTENT | 1.423.669 B (1390,3 KB) | 1.536.500 B (1500,5 KB) | 110,2 KB |
| SW | 472.095 B (461,0 KB) | 473.248 B (462,2 KB) | **1.153 B (1,1 KB)** |
| FONTS | 105.912 B (103,4 KB) | 112.640 B (110,0 KB) | bajo presupuesto |
| DICT | `yomitan-Dced3rm1.js` (2204,3 KB) | — | — |

Baselines intactos: `SERVICE_WORKER_BASELINE_BYTES = 420000`, `CONTENT_SCRIPT_BASELINE_BYTES = 1280500`; sin cambios en `package.json`/`pnpm-lock.yaml`. El margen SW pasa de 1.599 B a **1.153 B** (consumo de 446 B por la lectura acotada del cuerpo de error en `postJson` y el estado `ok/error`), manteniéndose dentro del techo sin tocar baselines.

### Archivos modificados/nuevos en el commit de código

- Modificados: `src/shared/types.ts`, `src/background/service-worker.ts`, `src/background/ai-providers.ts`, `src/app/components/tabs/CardsTab.tsx`, `src/shared/preview-data.ts`, `src/shared/ai-test-errors.ts`, `src/shared/i18n/common.ts`, `tests/helpers/anki-messages.ts`, `tests/unit/ai-test-errors.test.ts`.
- Nuevos: `tests/unit/r4b4-cards-fields.test.tsx` (5 tests), `tests/unit/r4b4-ai-errors.test.ts` (4 tests).
- Informes: `docs/reports/r4b4-report.md`, `docs/reports/r4b4-gates.json` (commit posterior solo de documentación; sin cambios de código).

---

## 6. Re-validación manual pendiente sobre `dist/` final de `main`

Tras publicar y actualizar `main`, se re-verificarán en Chrome aislado y Anki real (mazo `Kivara QA R4B3 Manual`, sin tocar el resto de la colección) únicamente los 3 casos que fallaron:

1. Ajustes → Tarjetas con 53 modelos reales: `KivaraLingo` carga 19/19 campos sin errores `ANKI_FIELDS failed` y sin proxy.
2. Vista previa de `KivaraLingo` en Options con IA activa muestra `NUANCE` en Back y lo oculta con IA desactivada.
3. Ajustes → IA → Probar conexión: `bad-model` (404) muestra modelo no encontrado; `127.0.0.1:11439` muestra servidor local no alcanzable.
