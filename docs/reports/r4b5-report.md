# R4B.5 — Higiene y carreras menores sobre `main` (`7f1a0fa8`)

**Fecha:** 2026-12-26  
**Rama:** `fix/r4b5-hygiene-polish`  
**Base:** `main` @ `7f1a0fa8ef33964bfcb89ec1abd0686765827ed4`  
**Commit de código verificado en copia limpia:** `85ca44b3` (`fix(r4b.5): close hygiene and race findings`)  
**Estado:** cambios 1–4 implementados; puertas verificadas en copia limpia creada con `git archive HEAD` (solo archivos rastreados, sin `docs/reports/runtime` ni `*probe*.json` ignorados). Sin dependencias nuevas, sin cambios en `package.json`/`pnpm-lock.yaml`, sin tocar baselines de tamaño, `defaultAiProvider` sigue en `'disabled'`, sin tocar Anki real.

---

## 1. `AiByokSection.tsx` — Carrera de pruebas de conexión solapadas

### Causa corregida
`runTest` actualizaba `setTest` y `lastValidatedKey.current` al resolver la promesa de `AI_ENRICH` sin comprobar si la prueba seguía siendo la vigente. Una prueba lenta anterior (modelo A) que resolvía después de una rápida (modelo B) podía sobrescribir el resultado visible y dejar `lastValidatedKey` apuntando a una configuración ya cambiada.

### Cambios
- `src/app/components/tabs/AiByokSection.tsx`:
  - nuevos `testSeqRef` (secuencia monotónica) y `mountedRef` (limpiado al desmontar; el cleanup incrementa `testSeqRef` para invalidar respuestas en vuelo);
  - `testSeqRef.current += 1` al cambiar de preset (`selectPreset`), al desactivar IA (`disable`) y cuando el efecto de autovalidación ve proveedor `disabled` o sin validación posible;
  - `runTest` captura `const seq = ++testSeqRef.current` al iniciar y descarta la respuesta (éxito o error) si `!mountedRef.current || seq !== testSeqRef.current`.

### Test de regresión (`tests/unit/r4b5-ai-test-race.test.tsx`, 1 test)
- Modelo A lento (promesa pendiente) y modelo B rápido (111 ms): al resolver A tarde con 999 ms, la UI mantiene `111 ms` y no muestra `999 ms`; además A no envenena `lastValidatedKey`, de modo que volver a `model-a` vuelve a validar y muestra `222 ms`.

---

## 2. `CardsTab.tsx` — Edición de URL/API key estando conectado

### Causa corregida
El `useEffect` lazy de campos dependía de `mapping.ankiUrl` y `mapping.apiKey`, así que teclear una URL nueva estando conectado disparaba `ANKI_FIELDS` con cada pulsación (y el efecto de invalidación vaciaba la caché de campos).

### Cambios
- `src/app/components/tabs/CardsTab.tsx`:
  - nuevo `connectedAuthRef = useRef<{ url?: string; apiKey?: string } | null>(null)`, actualizado **solo** dentro de `refreshAnki()` tras conectar (`{ url: mapping.ankiUrl, apiKey: mapping.apiKey }`) y puesto a `null` al iniciar una conexión;
  - `fieldsKey` usa `connectedAuthRef.current.url` cuando `conn === 'connected'` y `mapping.ankiUrl` en caso contrario;
  - el efecto de invalidación de caché no actúa mientras `conn === 'connected'` (solo al desconectar o cambiar de endpoint fuera de conexión);
  - el efecto lazy de `mapping.modelName` usa `connectedAuthRef.current` y depende de `[conn, mapping.modelName]`, no de las pulsaciones intermedias en `mapping.ankiUrl`/`mapping.apiKey`.

### Test de regresión (`tests/unit/r4b5-cards-url-edit.test.tsx`, 1 test)
- Estando conectado, editar `ankiUrl` carácter a carácter de `http://127.0.0.1:8765` a `http://127.0.0.1:8766` no dispara ninguna llamada `ANKI_FIELDS` adicional (sigue habiendo 1) y los campos siguen visibles; al pulsar «Reconectar» se realiza una segunda llamada con `{ url: 'http://127.0.0.1:8766', modelName: 'KivaraLingo' }`.

---

## 3. `Onboarding.tsx` y `AIStep.tsx`

- `src/onboarding/Onboarding.tsx` (`loadFields`): si `r.ok === false || r.error`, limpia `fields` y reporta el error en `ping` (`status: 'error'`, `error: r.error || 'unknown'`), en lugar de tratar silenciosamente la respuesta como un modelo con 0 campos.
- `src/onboarding/steps/AIStep.tsx`:
  - la detección de endpoint local sin clave usa `isLocalBaseUrl(baseUrl)` de `../../shared/ai-test-errors` en vez del regex inline `/localhost|127\.0\.0\.1/` (así `http://[::1]:11434/v1` es local y `https://localhost.evil.example/v1` no);
  - al cambiar de proveedor se reutiliza `pickModelForProvider(p.value, aiModel)` de `../../shared/ai-presets`, el mismo selector que Ajustes, evitando divergencias entre superficies.

### Tests
- `tests/unit/onboarding-behavior.test.tsx` (+1): `ANKI_FIELDS` con `{ fields: [], ok: false, error: 'fields boom' }` deja el paso en estado `error` mostrando `fields boom` en vez de asumir un modelo vacío.
- `tests/unit/onboarding-ai-step.test.tsx` (+2): reutiliza `pickModelForProvider` y conserva un modelo válido al cambiar de proveedor; solo trata URLs loopback reales como sin clave.

---

## 4. `capture-orchestrator.ts` y `enrichment/cache.ts`

- `src/background/capture-orchestrator.ts`:
  - `generateAiImage` pasa a import estático (`import { generateAiImage } from './ai-providers'`) y se elimina `await import('./ai-providers')` en la ruta DALL·E: desaparece el warning de Vite por import dinámico y baja el tamaño del SW;
  - `console.info(...)` en `retryPendingNotes` reemplazado por `devLog(...)` (`../shared/logger`).
- `src/background/enrichment/cache.ts`:
  - las dos funciones previas (`pruneExpiredExplainRows` y `pruneExpiredSubtitleAiRows`) se unifican en una única `pruneExpiredRows(now)` que recorre `explain_cache`, `subtitle_ai_cache`, `ai_cache` y `translation_cache`, ejecutando `where('expiresAt').belowOrEqual(now).delete()` en cada una con su propio `try/catch` (best-effort: un fallo en una tabla no bloquea las demás ni la escritura que disparó el pase);
  - menos código y menos bytes en el SW.

### Test (`tests/unit/cache-prune-ttl.test.ts`, +1)
- `pruneExpiredCaches()` elimina las filas con `expiresAt <= now` de las cuatro tablas (`explain_cache`, `subtitle_ai_cache`, `ai_cache`, `translation_cache`) y conserva las vigentes (`expiresAt > now`).

---

## 5. Puertas en copia limpia (solo archivos rastreados)

Copia creada con `git archive HEAD | tar -x -C <temp>` desde `85ca44b3`; verificado `docs/reports/runtime` ausente y ausencia de `*probe*.json`; `node_modules` enlazado como junction y `PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false`. El script de line endings se ejecutó dentro de un `git init` temporal de la copia. Los E2E focales se ejecutaron con el build instrumentado `KIVARA_E2E=1` (como en CI), tras confirmar las medidas de producción.

| Puerta | Comando | Resultado en copia limpia |
|---|---|---|
| Line endings | `node scripts/check-line-endings.mjs` | **exit 0** — 946 archivos rastreados limpios (LF + salto final) |
| Suite completa | `pnpm test` | **400 archivos / 3228 pruebas — 3228 passed, 0 failed** |
| Typecheck | `pnpm typecheck` | **exit 0** |
| ESLint estricto | `npx eslint --max-warnings=0 "src/**/*.{ts,tsx}" "tests/**/*.{ts,tsx}" "scripts/**/*.{ts,mts,cjs,mjs}"` | **exit 0** (0 errores, 0 warnings) |
| Iconos | `pnpm icons:check` | **exit 0** — 96 iconos · 118 variantes |
| Knip | `pnpm knip` | **exit 0** |
| Quality audit | `pnpm quality:audit` | **exit 0** — usa `tests/fixtures/enrichment-hover-coverage-baseline.json` (30 filas, 30 primarias correctas, 0 missing, 1 variante sospechosa, 0 regresiones VIP) |
| Build dev | `rm -rf dist && NODE_ENV=development pnpm build && node scripts/measure-dist.mjs` | **exit 0** |
| Build prod | `rm -rf dist && NODE_ENV=production pnpm build && node scripts/measure-dist.mjs` | **exit 0**, salida y bytes idénticos a dev; **0 warnings** de import dinámico |
| Dist artifacts | `pnpm exec vitest run tests/unit/dist-artifacts.test.ts` | **15/15 passed** |
| E2E audio | `pnpm test:e2e:audio` | **4/4 passed** |
| E2E focales | Playwright: `reused-note`, `overlap-save`, `looking-into-save`, `popover-human-path`, `popover-stability`, `r4a1-caption-stability`, `overlap-cues` | **16/16 passed** (sin tocar Anki real) |
| Privacidad/PII | escaneo de líneas añadidas del diff completo (`src/`, `tests/`, `scripts/`, `docs/`) | **0 rutas locales, 0 claves, 0 correos, 0 endpoints locales en `src/`** (405 líneas añadidas revisadas) |

### Presupuestos exactos (idénticos en dev y prod)

| Artefacto | Medido | Presupuesto | Margen |
|---|---:|---:|---:|
| CONTENT | 1.423.664 B (1390,3 KB) | 1.536.500 B (1500,5 KB) | 110,2 KB |
| SW | 470.589 B (459,6 KB) | 473.248 B (462,2 KB) | **2.659 B (2,6 KB)** |
| FONTS | 105.912 B (103,4 KB) | 112.640 B (110,0 KB) | bajo presupuesto |
| DICT | `yomitan-Dced3rm1.js` (2204,3 KB) | — | — |

Baselines intactos: `SERVICE_WORKER_BASELINE_BYTES = 420000`, `CONTENT_SCRIPT_BASELINE_BYTES = 1280500`; sin cambios en `package.json`/`pnpm-lock.yaml`. El margen SW **mejora** de 1.153 B a **2.659 B** (+1.506 B) gracias al import estático de `generateAiImage` y a la unificación del barrido de cachés; el SW medido baja de 472.095 B a 470.589 B.

### Archivos modificados/nuevos en el commit de código

- Modificados: `src/app/components/tabs/AiByokSection.tsx`, `src/app/components/tabs/CardsTab.tsx`, `src/background/capture-orchestrator.ts`, `src/background/enrichment/cache.ts`, `src/onboarding/Onboarding.tsx`, `src/onboarding/steps/AIStep.tsx`, `tests/unit/cache-prune-ttl.test.ts`, `tests/unit/onboarding-ai-step.test.tsx`, `tests/unit/onboarding-behavior.test.tsx`.
- Nuevos: `tests/unit/r4b5-ai-test-race.test.tsx` (1 test), `tests/unit/r4b5-cards-url-edit.test.tsx` (1 test).
- Total: 11 archivos, 405 inserciones, 52 eliminaciones.
- Informes: `docs/reports/r4b5-report.md`, `docs/reports/r4b5-gates.json` (commit posterior solo de documentación; sin cambios de código).
