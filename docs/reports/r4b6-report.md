# R4B.6 — Endurecimiento de seguridad y límites de red sobre `main` (`1bb441cf`)

**Fecha:** 2026-12-27  
**Rama:** `fix/r4b6-network-hardening`  
**Base:** `main` @ `1bb441cfefcc7ebff3782eefad59304c2bac11bc`  
**Commit de código verificado en copia limpia:** `424eb7435ea584dc7a58229a4d24bc55a8ff8ee9` (`fix(r4b.6): harden network fetch limits and payload validation`)  
**Estado:** cambios 1–3 implementados; puertas verificadas en copia limpia creada con `git archive HEAD` (solo archivos rastreados, sin `docs/reports/runtime` ni `*probe*.json` ignorados). Sin dependencias nuevas, sin cambios en `package.json`/`pnpm-lock.yaml`, sin tocar baselines de tamaño, `defaultAiProvider` sin cambios y sin tocar Anki real.

---

## 1. `external-subtitles.ts` — Validación de payload y SSRF (ALTA)

### Validación en runtime de `getExternalSubtitles`
- `kind` se valida estrictamente como `'series'` o `'movie'`; cualquier otro valor (incluido `'../evil'`) devuelve `{ ok: false, error: 'invalid-kind' }` antes de tocar caché o red.
- `title`, `learn` y `native` se normalizan con `typeof ... === 'string'`; un valor no-string se convierte en cadena vacía en vez de romper la petición o construir una clave inválida.
- `year` solo se acepta si es un número finito.
- `season` y `episode` se aceptan solo si son enteros finitos `>= 0` (helper `nonNegativeInt`); si no, se descartan (`undefined`) antes de construir la clave de caché y la ruta del addon.

### Red acotada y sin destinos privados
- Nuevo helper `fetchBoundedText(url)` usado por `fetchSubtitleCues` y `getJson`:
  - `assertPublicHttpUrl(url)` antes del fetch: solo HTTPS público, rechaza loopback, RFC1918, IPv6, `.local`/`.internal` y credenciales embebidas;
  - `fetchTextWithLimits(url, { timeoutMs: TIMEOUT_MS, maxBytes: MAX_BODY_BYTES })`, que aplica `assertResponseDestination(res)` sobre la URL final tras redirecciones, cancela el cuerpo si el destino no es público, acota el tiempo (`TIMEOUT_MS = 9_000`) y el tamaño (`MAX_BODY_BYTES = 2 MiB`) tanto por `content-length` como leyendo el stream.
- `getJson` hace `JSON.parse` del texto acotado (no `res.json()` sin límite) y `fetchSubtitleCues` parsea el texto acotado con `parseAny`.

### Tests (`tests/unit/external-subtitles.test.ts`: 11 → 17)
- Se conservan los 11 casos existentes.
- 6 nuevos: `entry.url` con `http://127.0.0.1:8765/...`, `http://192.168.1.1/...` y `file://...` sin fetch al destino; redirección a loopback sin leer el cuerpo (`getReader`/`text` no llamados, `cancel` sí); `kind: '../evil'` rechazado sin red; `season`/`episode` inválidos descartados y `learn`/`native` no-string normalizados sin lanzar.

---

## 2. `intercepted-bus.ts` y `dash-subtitle-loader.ts` — Límites de red en contenido (MEDIA-BAJA)

### Helpers compartidos en `dash-subtitle-loader.ts`
- `MAX_TRACK_TEXT_BYTES = 8 MiB` y `isHttpsUrl(raw)` (`new URL(raw).protocol === 'https:'`, con URL inválida rechazada).
- `fetchTrackTextHttpsBounded(raw, opts)`:
  - rechaza cualquier URL no-HTTPS antes de llamar a `fetch`;
  - añade timeout `AbortSignal.timeout(15_000)` con guard de entorno (`typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'`);
  - descarta respuestas `!ok` y cuerpos `> 8 MiB` (por `content-length`, por lectura acotada del stream con cancelación, y por longitud de texto si no hay stream).

### `handleNetflixManifest` (`intercepted-bus.ts`)
- Valida `isHttpsUrl(url)` antes de recordar el manifiesto o descargar.
- Limita también el `nativeBody` reutilizado del MAIN world a `MAX_TRACK_TEXT_BYTES`.
- Sustituye `fetch(url, { credentials: 'include' })` + `res.text()` por `fetchTrackTextHttpsBounded(url, { credentials: 'include' })`.
- Sustituye los `seenUrls.add(url)` directos de Netflix, DASH y YouTube traducido por `rememberSeen(seenUrls, url, INTERCEPT_LIMITS.seenUrls)` (LRU de 500).
- `translatedRequested` usa `rememberSeen(..., INTERCEPT_LIMITS.seenUrls)` en lugar de `has` + `add` sin cota; `__resetInterceptedBusForTests()` ahora lo limpia y se expone `__translatedRequestedCountForTests()` para verificar el límite.

### `downloadDashSubtitleTrack` (`dash-subtitle-loader.ts`)
- Cada segmento pasa por `fetchTrackTextHttpsBounded`: solo `https:`, timeout de 15 s con guard de entorno y descarte de cuerpos `> 8 MiB`; los segmentos inválidos o demasiado grandes se ignoran manteniendo el comportamiento tolerante a fallos por segmento.

### Tests
- Nuevo `tests/unit/dash-subtitle-loader.test.ts` (6 tests): rechazo sin fetch de `http://127.0.0.1`, `http://192.168.1.1`, `file://` y `ftp://`; descarga HTTPS con señal de timeout y cues parseadas; descarte de cuerpo > 8 MiB.
- `tests/unit/netflix-bus-manifest.test.ts` (+4): rechazo sin fetch de URLs no-HTTPS (loopback, LAN, `file://`) y descarte de cuerpo > 8 MiB.
- `tests/unit/intercept-limits.test.ts` (+1): `translatedRequested` se mantiene en `INTERCEPT_LIMITS.seenUrls` tras 520 URLs distintas y cada petición única se dispara.

---

## 3. `phonetic-augment.ts` y `yomitan-zip.ts` (BAJA)

- `src/background/phonetic-augment.ts` (`fetchIpa`): importa `readBodyBounded` de `shared/net-guard` y lee la respuesta con `readBodyBounded(response, REQUEST_TIMEOUT_MS, 'phonetic-augment')` antes de `JSON.parse`.
- `tests/unit/phonetic-augment.test.ts`: los dobles de `fetch` exponen `text()` (cuerpo nulo) para respetar el nuevo camino de lectura; los 16 casos siguen verdes.
- `src/content/nlp/yomitan-zip.ts` (`readZipEntryBytes`): rechaza entradas con `entry.uncompressedSize > 16 MiB` antes de tocar el slice/inflar y vuelve a comprobar `out.length > 16 MiB` tras inflar; error `ZIP entry too large for in-memory read`.
- `tests/unit/yomitan-zip-integrity.test.ts` (+1): entrada que declara `16 * 1024 * 1024 + 1` bytes se rechaza antes de inflar.

---

## 4. Puertas en copia limpia (solo archivos rastreados)

Copia creada con `git archive HEAD | tar -x -C <temp>` desde `424eb743`, con `docs/reports/runtime` ausente y sin `*probe*.json`; `node_modules` enlazado como junction y `PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false`. El script de line endings se ejecutó dentro de un `git init` temporal de la copia. Los E2E focales se ejecutaron con el build instrumentado `KIVARA_E2E=1` (como en CI), después de medir producción.

| Puerta | Comando | Resultado en copia limpia |
|---|---|---|
| Line endings | `node scripts/check-line-endings.mjs` | **exit 0** — 947 archivos rastreados limpios (LF + salto final) |
| Suite completa | `pnpm test` | **401 archivos / 3246 pruebas — 3246 passed, 0 failed** |
| Typecheck | `pnpm typecheck` | **exit 0** |
| ESLint estricto | `npx eslint --max-warnings=0 "src/**/*.{ts,tsx}" "tests/**/*.{ts,tsx}" "scripts/**/*.{ts,mts,cjs,mjs}"` | **exit 0** (0 errores, 0 warnings) |
| Iconos | `pnpm icons:check` | **exit 0** — 96 iconos · 118 variantes |
| Knip | `pnpm knip` | **exit 0** (solo avisos preexistentes de tipos exportados, `types: warn`) |
| Quality audit | `pnpm quality:audit` | **exit 0** — 30 filas evaluadas, 30 primarias correctas, 0 missing, 1 variante sospechosa, 0 regresiones VIP |
| Build dev | `rm -rf dist && NODE_ENV=development pnpm build && node scripts/measure-dist.mjs` | **exit 0** |
| Build prod | `rm -rf dist && NODE_ENV=production pnpm build && node scripts/measure-dist.mjs` | **exit 0**, salida y bytes idénticos a dev; **0 warnings de import dinámico** |
| Dist artifacts | `pnpm exec vitest run tests/unit/dist-artifacts.test.ts` | **15/15 passed** |
| E2E audio | `pnpm test:e2e:audio` | **4/4 passed** |
| E2E focales | Playwright: `reused-note`, `overlap-save`, `looking-into-save`, `popover-human-path`, `popover-stability`, `r4a1-caption-stability`, `overlap-cues` | **16/16 passed** (sin tocar Anki real) |
| Privacidad/PII | escaneo de líneas añadidas del diff completo (`src/`, `tests/`, `scripts/`, `docs/`) | **0 rutas locales, 0 claves, 0 correos, 0 endpoints locales en `src/`** (350 líneas añadidas revisadas) |

Nota de build: dev y prod imprimen el aviso estándar de Vite por el chunk `yomitan-*.js` > 500 kB, ya presente en el build de la base `1bb441cf`; no hay avisos nuevos ni warnings de import dinámico.

### Presupuestos exactos (idénticos en dev y prod)

| Artefacto | Medido | Presupuesto | Margen |
|---|---:|---:|---:|
| CONTENT | 1.424.745 B (1391,4 KB) | 1.536.500 B (1500,5 KB) | 109,1 KB |
| SW | 471.405 B (460,4 KB) | 473.248 B (462,2 KB) | **1.843 B (1,8 KB)** |
| FONTS | 105.912 B (103,4 KB) | 112.640 B (110,0 KB) | bajo presupuesto |
| DICT | `yomitan-BEHZX8_q.js` (2204,5 KB) | — | — |

Baselines intactos: `SERVICE_WORKER_BASELINE_BYTES = 420000`, `CONTENT_SCRIPT_BASELINE_BYTES = 1280500`; sin cambios en `package.json`/`pnpm-lock.yaml`. El margen SW baja de 2.659 B a **1.843 B** (-816 B) por la validación de payload y la reutilización de `net-guard` en `external-subtitles.ts` (+35 B adicionales por `readBodyBounded` en `phonetic-augment.ts`), manteniéndose dentro del presupuesto.

### Archivos modificados/nuevos en el commit de código

- Modificados: `src/background/external-subtitles.ts`, `src/background/phonetic-augment.ts`, `src/content/nlp/yomitan-zip.ts`, `src/content/platform-adapters/dash-subtitle-loader.ts`, `src/content/platform-adapters/intercepted-bus.ts`, `tests/unit/external-subtitles.test.ts`, `tests/unit/intercept-limits.test.ts`, `tests/unit/netflix-bus-manifest.test.ts`, `tests/unit/phonetic-augment.test.ts`, `tests/unit/yomitan-zip-integrity.test.ts`.
- Nuevo: `tests/unit/dash-subtitle-loader.test.ts` (6 tests).
- Total: 11 archivos, 350 inserciones, 37 eliminaciones.
- Informes: `docs/reports/r4b6-report.md`, `docs/reports/r4b6-gates.json` (commit posterior solo de documentación; sin cambios de código).
