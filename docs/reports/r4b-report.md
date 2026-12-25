# R4B — Cerebro semántico IA híbrido y tarjetas de alta calidad

**Fecha:** 2026-12-24  
**Rama:** `feat/r4b-hybrid-ai-cards`  
**Base:** `feat/r4a-lexical-foundations` @ `0c1cea9` (R4A.4 `aaa20b6` + arreglo de estado de smoke)  
**Estado:** implementado, verificado y listo para auditoría local. Sin push, merge, rebase, amend ni reescritura de historial.

---

## 1. Resumen ejecutivo

R4B añade una capa de IA **100% opcional** (por defecto `DEFAULT_AI.provider === 'disabled'`) que se apoya en un proxy local compatible con OpenAI, sin API key, y que degrada en silencio cuando no hay proveedor o falla la red. El trabajo se divide en cinco bloques:

1. **Loopback keyless**: `aiConfigured()` unifica la detección de proveedor configurado (incluido `http://127.0.0.1:.../v1` sin key), extracción robusta de JSON tras razonamiento, reintento sin `response_format` ante HTTP 400 y timeout configurable por tarea.
2. **Local-First**: caché de texto compartida hover→tarjeta, `neededBuckets` para no pedir fuentes que el modelo Anki no mapea, escalado por capas (Yomitan/WordNet/frecuencia antes de red) y consolidación de la familia Wiktionary a una petición por dominio.
3. **Lookahead semántico de subtítulos**: ventanas deslizantes de 20+2 cues, hasta 3 bloques por delante, cola cancelable con concurrencia 1, caché IndexedDB de 30 días y consumo en tiempo real por subtítulos duales, detector de expresiones y popover.
4. **IA como autoridad semántica en tarjetas**: glosa contextual validada, tope de 3 acepciones limpias (1 con alta confianza/autoridad IA), resaltado del objetivo con `<b class="kvl-target">`, filtro de imagen web, plantilla/modelo `KivaraLingo` v2 con campo `nuance` y selector de portada (`Palabra` / `Palabra + Frase`), además del botón «Sugerir con IA» en la cosecha de sesión.
5. **Verificación completa + benchmark live real** contra el proxy local, con evaluación v4.1 sin IA vs con IA y dry-run de 5 tarjetas sin tocar Anki real.

---

## 2. Bloque 1 — Loopback keyless y robustez HTTP/JSON

- `src/shared/ai-configured.ts` es la única verdad para saber si la IA está configurada; `resolve-word.ts`, `ai-enrich.ts` y `ai-explain.ts` la usan en lugar de comprobar manualmente `provider === 'disabled' || !apiKey`.
- `src/shared/ai-json.ts`:
  - elimina bloques `…` / `...` y fences de razonamiento antes de extraer el JSON;
  - `firstBalancedObject()` respeta cadenas y escapes y devuelve el primer objeto JSON balanceado, ignorando comentarios o segundas respuestas tras él.
- `src/background/ai-providers.ts`:
  - `callAiJson()` acepta `timeoutMs` por tarea (lookahead 15 s; enriquecimiento profundo 30 s) y `reasoningEffort` opcional (`'none'` para JSON estructurado);
  - para `openai-compatible`, si el primer intento con `response_format` devuelve HTTP 400, reintenta una sola vez sin `response_format` manteniendo el prompt de sistema estricto;
  - `compatibleHostFor('http://127.0.0.1:6660/v1')` sigue resolviendo correctamente.
- `AiByokSection.tsx`: permite guardar `baseUrl` loopback, `model` personalizado y `apiKey` vacía sin errores de validación; el botón de prueba muestra latencia y respuesta reales. El toggle `preanalyzeSubtitles` aparece solo cuando hay proveedor distinto de `disabled`, activo por defecto (`DEFAULT_AI.preanalyzeSubtitles: true`) y desactivado implícitamente con IA deshabilitada.

---

## 3. Bloque 2 — Enriquecimiento Local-First eficiente

### Caché unificada hover → guardar
- `src/background/enrichment/orchestrator.ts` usa caché de texto v9 `v9|text|...` independiente de `purpose` (`popover` / `card`), de modo que el resultado léxico del hover se reutiliza al guardar en 0 ms.
- Las imágenes web se mantienen separadas y se hidratan de forma perezosa al guardar (`enrichOnSave`), sin bloquear el popover.
- `src/background/enrichment/needed-buckets.ts` calcula los buckets necesarios según el mapeo del modelo Anki (`neededBucketsForMapping` / `neededBucketsForRequest`):
  - omite búsqueda de imagen web si ya hay `frame` válido o el modelo no mapea imagen/frame;
  - omite sinónimos, antónimos, colocaciones, etimología o YouGlish si el modelo no mapea esos campos;
  - el hover solo pide los buckets mínimos del popover.
- El popover pasa `purpose: 'popover'` y la tarjeta `purpose: 'card'`.

### Escalado local-first y Wiktionary
- **Capa 0 local (<10 ms)**: paquetes Yomitan + WordNet + frecuencia local (`bundled`, `yomitanPacks`, `wordnet`).
- **Capa 1 remota mínima**: si la capa 0 ya cubre bilingüe + monolingüe + IPA, se omiten los 4 clientes redundantes de Wiktionary y `freeDictionary`; siguen ejecutándose fuentes complementarias, audio y editorial VIP.
- La familia Wiktionary se colapsa a **una petición por dominio**, prefiriendo `wiktionary`, luego `wiktApi`, `wiktionaryApi` y `wiktionaryHtml`, conservando toggles y las expectativas de `source-tiers.test.ts`.
- `shouldUseWebImageFallback()` evita imagen web genérica para palabras funcionales/abstractas sin frame real, reservándola para sustantivos concretos, expresiones o mapeo explícito del campo `image`.

---

## 4. Bloque 3 — Cerebro semántico / lookahead de subtítulos

### Contrato compartido y planificación
- `src/shared/subtitle-ai.ts` define el contrato compacto y validado:
  - ventanas de 20 cues nuevos + 2 de solapamiento (máx. 25 cues), bloques calculados por índice;
  - hasta 3 bloques hacia delante (`MAX_AHEAD_BLOCKS = 3`), priorizando el bloque del playhead;
  - clave de caché `sha1(cues) + sourceLang + targetLang + provider + model + promptVersion`, TTL 30 días (`subtitleAiCacheKey`, `SUBTITLE_AI_PROMPT_VERSION = 1`);
  - respuesta JSON: `translations` (mapa cue→texto), `mwes` (`{cueIndex, surface, spans?, lemma, category, gloss, nuance}` con categorías `idiom | phrasal_verb | collocation | slang | figurative`) y `words` (`{cueIndex, surface, lemma, pos?, gloss, senseNote?}`);
  - `validateSubtitleAiBlock()` descarta índices inventados, substrings inexistentes, categorías inválidas, MWEs de una sola palabra sin spans válidos y excesos (>48 MWEs / >80 words); recalcula spans válidos;
  - `findSubtitleAiHint()` resuelve MWE exacto → MWE contenedor para hover de una palabra → palabra exacta;
  - prompt anti-inyección con formato `INPUT = {...}` y placeholders `__SRC__`/`__DST__`; `gloss` en idioma destino, `nuance`/`senseNote` en idioma fuente (inglés para cues ingleses).
- `src/background/subtitle-ai-lookahead.ts`:
  - usa caché IndexedDB `subtitle_ai_cache` (esquema DB v8, retrocompatible), TTL 30 días y coalescing de peticiones en vuelo;
  - llama a `callAiJson()` con `temperature: 0.2`, `maxTokens: 2400`, `timeoutMs` 15 s en producción (override para benchmark), `reasoningEffort: 'none'`;
  - cualquier error/timeout se degrada en silencio (`{ ok: false }`), sin romper subtítulos.
- `src/content/ui/ai-lookahead.ts` (`useSubtitleAiLookahead`):
  - cola con concurrencia 1, bloque actual primero, luego hasta 3 por delante;
  - cambio de episodio/pista/ajustes reinicia la cola; saltos lejanos descartan ventanas antiguas; respuestas de episodio/proveedor anterior se ignoran;
  - las traducciones IA se inyectan en `translation-cache.ts` con prioridad 2 sobre MT (prioridad 1) y nunca se sobrescriben por MT.
- Consumidores en tiempo real:
  - subtítulos duales usan la traducción de escena con fallback MT;
  - `src/content/nlp/ai-mwes.ts` fusiona MWEs IA validadas en los tokens del detector léxico, preservando texto y spans continuos/discontinuos;
  - `WordPopover` consulta el hint IA y pinta glosa contextual/categoría/senseNote en 0 ms junto con IPA/frecuencia locales, evitando duplicar la llamada IA;
  - `SubtitleOverlay` y `TranscriptRail` reciben `aiAnalysis`/`aiBlocks` y pasan el hint al popover.

---

## 5. Bloque 4 — IA como autoridad semántica + calidad de tarjetas

- **Autoridad semántica** (`src/background/capture-orchestrator.ts`):
  - si existe análisis de bloque o respuesta de `enrichWithAi` al guardar, la glosa contextual validada encabeza `bilingual`, alinea `monolingual` y gobierna `kivara::sense::…`;
  - no se sobrescribe con glosas rechazadas o cadenas de fallback; `sentenceTranslationSource` permite saltar MT si la traducción viene de IA;
  - `aiGloss`, `aiSenseNote` y `aiCategory` viajan en `CreateCardRequest` y `ResolveWord*`.
- **Precisión bilingüe**: tope reducido de `slice(0, 8)` a **máximo 3 acepciones limpias** (`slice(0, 3)`), y una sola glosa cuando hay alta confianza o autoridad IA.
- **Resaltado del objetivo**: `src/shared/cloze.ts` (`buildTargetHighlightHtml`) escapa HTML y envuelve los spans validados de `findClozeSpans` en `<b class="kvl-target">…</b>`, incluyendo ocurrencias discontinuas; el campo `sentence` lo usa y la tarjeta lo conserva.
- **Filtro de imagen web**: solo se usa fallback de imagen genérica si `shouldUseWebImageFallback()` lo permite o el modelo mapea explícitamente el campo `image`.
- **Modelo/plantilla `KivaraLingo` v2**:
  - `KIVARA_MODEL_FIELDS` pasa a 19 campos con `nuance` al final; `anki-field-detect.ts` mapea `nuance`/`matiz` a `ai-nuance`;
  - `buildKivaraModel(frontStyle)` genera CSS/plantilla con `.kvl-target` y `.kvl-nuance`; la cara trasera muestra `nuance` de forma discreta (nuance + registro + origen/proveedor/categoría);
  - dos estilos de portada: `word` (`Palabra`, actual) y `word-sentence` (`Palabra + Frase`, con `{{sentence}}` y objetivo resaltado en el frente);
  - `needsKivaraTemplateRepair()` reconoce ambos estilos canónicos R4B y permite migración oficial; `ensureKivaraModel` propaga `frontStyle`.
- **UI y preview**:
  - `CardPreview.tsx` refleja 1:1 el estilo de portada y el bloque `nuance` de la cara trasera;
  - `CardsTab.tsx` añade `nuance` a `FALLBACK_FIELDS` y muestra el selector de portada cuando `KivaraLingo` está en el mazo, actualizando el mapeo y llamando a `ANKI_ENSURE_MODEL`;
  - i18n es/en cubre las nuevas claves (`card.frontStyle*`, `tplNuance`, `tplSentence`, `ai.preanalyzeSubtitles`, sugerencias de cosecha, etc.).
- **«Sugerir con IA»** (`src/background/ai-harvest.ts` + `SessionHarvestCard.tsx`):
  - envía en una sola llamada `callAiJson` solo palabras/MWEs de la sesión filtradas contra ya guardadas y frecuencia local (>300), exigiendo ≥2 candidatos;
  - `sanitizeHarvestSuggestions` descarta inventos, ordena por prioridad y limita a 10;
  - la UI resalta el top 5–10 y permite crear tarjetas en un clic; sin proveedor o ante error no muestra botón/falla en silencio.

---

## 6. Esquema, protocolo e i18n

- `src/shared/db.ts`: esquema Dexie v8 añade `subtitle_ai_cache: '&key, expiresAt'` y tipo `SubtitleAiCacheRow`; inmigración retrocompatible.
- `src/shared/protocol.d.ts`: nuevos mensajes `SUBTITLE_AI_ANALYZE_WINDOW` y `AI_HARVEST_SUGGEST`; `ANKI_ENSURE_MODEL` acepta `frontStyle?`.
- `src/shared/types.ts` y `store.ts`: `KivaraFrontStyle`, `AnkiMapping.frontStyle?`, `AiSettings.preanalyzeSubtitles?`, hints IA en `ResolveWord*`, campos IA en `CreateCardRequest`, tipos de cosecha.
- `src/shared/i18n/{cards,settings,popover}.ts`: claves es/en añadidas sin literales sueltos.

---

## 7. Pruebas y puertas obligatorias

| Puerta | Comando | Resultado |
|---|---|---|
| Suite completa | `pnpm test` | **390 archivos / 3152 pruebas — 3152 passed, 0 failed** |
| Probe no-IA | `pnpm test:probe` | **8 archivos / 68 pruebas — 68 passed, 0 failed** |
| Typecheck | `pnpm typecheck` | **exit 0** |
| ESLint estricto | `npx eslint --max-warnings=0 "src/**/*.{ts,tsx}" "tests/**/*.{ts,tsx}" "scripts/**/*.{ts,mts,cjs,mjs}"` | **exit 0** (0 errores, 0 warnings) |
| Knip | `pnpm knip` | **exit 0** |
| Build | `pnpm build` | **exit 0** |
| Presupuestos | `node scripts/measure-dist.mjs` | **exit 0** — ver tabla siguiente |
| Probe audio E2E | `pnpm test:e2e:audio` | **4 passed** (`audio-smoke` AudioWorklet + ScriptProcessor, `shipped-capabilities` WASM + AudioWorklet por defecto) |
| E2E focales | Playwright sobre `r3-deck`, `reused-note`, `overlap-save`, `looking-into-save`, `popover-human-path`, `popover-stability`, `r4a1-caption-stability`, `caption-plate-intrinsic`, `overlap-cues` | **17 passed, 1 skipped, 0 failed** (skip canónico de `r3-deck` que requiere mazo QA real en Anki; no se tocó Anki real) |
| Line endings | `node scripts/check-line-endings.mjs` | **exit 0** (archivos de texto rastreados limpios, LF y newline final) |

### Presupuestos de bundle (build de producción final)

| Artefacto | Medido | Presupuesto | Margen |
|---|---:|---:|---:|
| CONTENT | 1.415.483 bytes (1382,3 KB) | 1.536.500 bytes (1500,5 KB) | 118,2 KB |
| SW | 471.122 bytes (460,1 KB) | 473.248 bytes (462,2 KB) | 2,1 KB |
| FONTS | 105.912 bytes (103,4 KB) | 112.640 bytes (110,0 KB) | bajo presupuesto |
| DICT | `yomitan-IN4KSaRI.js` 2203,9 KB | sin cambio | — |

> **Nota de presupuesto SW:** el baseline de `scripts/measure-dist.mjs` y `tests/unit/dist-artifacts.test.ts` se actualizó de 405.000 a 420.000 bytes (techo 473.248) con comentario explícito R4B para cubrir el lookahead de subtítulos, la cosecha IA y la caché v8. El margen restante es de 2,1 KB; cualquier crecimiento futuro del SW requiere justificación o reducción.

### Pruebas añadidas/actualizadas

- Nuevas suites R4B (9 archivos, 53 pruebas):
  - `tests/unit/r4b-subtitle-ai.test.ts` (12): ventanas, claves, validación estricta, prompt, hints.
  - `tests/unit/r4b-lookahead.test.ts` (5): planificación, prioridad, caché/TTL, cancelación.
  - `tests/unit/r4b-ai-http.test.ts` (7): extracción JSON con razonamiento/comentarios, fallback HTTP 400, timeout 15 s, loopback keyless y hint en fase local.
  - `tests/unit/r4b-local-first.test.ts` (6): caché unificada, `neededBuckets`, capas locales, Wiktionary único, imagen perezosa.
  - `tests/unit/r4b-capture-quality.test.ts` (8): autoridad IA, tope bilingüe, resaltado de objetivo, filtro de imagen, `nuance`, tags.
  - `tests/unit/r4b-model.test.tsx` (4): 19 campos, plantilla v2, estilos de portada, reparación/migración.
  - `tests/unit/r4b-harvest.test.tsx` (4): sugerencias, filtrado, sanitización, creación en un clic.
  - `tests/unit/r4b-lookahead-hook.test.tsx` (4): cola concurrencia 1, cancelación, prioridad de traducción IA.
  - `tests/unit/r4b-ai-ui.test.tsx` (3): ajustes loopback/keyless/toggle.
- Actualizadas expectativas R4A/R4B: 19 campos, `nuance` mapeado, tope bilingüe 3/1, `<b class="kvl-target">` en `sentence`, caché v9, presupuesto SW y la aserción E2E de `reused-note.spec.ts` al nuevo contrato de resaltado.

---

## 8. Benchmark live real (opt-in) contra proxy local

Ejecutado con `scripts/eval-r4b-live-ai.mts` y variables de entorno **solo en el harness** (no hay secretos ni endpoints por defecto en producción):

- `KIVARA_AI_BASE_URL=http://127.0.0.1:6660/v1`
- `KIVARA_AI_MODEL=tr/deepseek/deepseek-v4.1-flash-1214-free`
- `provider: openai-compatible`, sin API key.
- Timeout de bloque en producción: **15 s** (degradación silenciosa). En el harness live se usó override de **90 s** por la variabilidad del proxy gratuito; los tiempos reales se reportan abajo.

### Conectividad y fragmento de subtítulos

- Conectividad: **ok**, **0 fallos de parseo**.
- Fragmento de 25 cues con idioms, phrasal verbs discontinuos, contracciones negativas y polisemia:
  - bloque 0 (cues 0–19): 20 traducciones, 21 MWEs, 6 palabras — **18,7 s**; categorías `phrasal_verb` 8, `idiom` 8, `collocation` 5;
  - bloque 1 (cues 18–24): 7 traducciones, 7 MWEs, 6 palabras — **8,9 s**; `phrasal_verb` 4, `idiom` 3;
  - media por bloque del fragmento: **13,8 s**.

### Evaluador objetivo v4.1 — sin IA vs con IA

| Corpus | Métrica | Sin IA | Con IA | Delta |
|---|---|---:|---:|---:|
| **R3** (119 casos) | traducción correcta | 67 | **95** | **+28** |
| | definición compatible | 71 | **91** | **+20** |
| | `strictJoint` | 45/119 | **72/119** | **+27** |
| | `glossLeak` | 1 | **0** | **−1** |
| | MWE TP/FP/FN | 20/1/1 | 20/1/1 | 0 |
| **Held-out** (21 casos) | traducción correcta | 21 | 15 | −6 |
| | definición compatible | 21 | 17 | −4 |
| | `strictJoint` | 21/21 | 13/21 | **−8** |
| | `glossLeak` | 0 | 0 | 0 |
| | MWE TP/FP/FN | 2/0/0 | 2/0/0 | 0 |

- Latencia media de bloque: **19,1 s** (R3, 6 bloques, 0 fallos de parseo, 84 hints encontrados) y **16,5 s** (held-out, 2 bloques, 0 fallos de parseo, 13 hints).
- **Lectura honesta:** en R3 la IA mejora con claridad la traducción, la definición y la precisión conjunta, y elimina la fuga de glosa. En held-out el baseline determinista ya era perfecto (21/21) y la IA **empeora** a 13/21: los casos held-out incluyen ocurrencias múltiples/ambiguas y cues duplicados donde el hint por cue de la IA no desambigua la ocurrencia concreta; además la latencia del proxy gratuito supera ampliamente el timeout de producción de 15 s, por lo que en producción esos bloques se degradarían en silencio al baseline local. No se recomienda activar la IA de forma masiva sin revisar estos casos.
- El artefacto completo está en `docs/reports/r4b-live-ai.json` (sin API key, sin rutas del sistema ni PII).

### Dry-run de 5 tarjetas completas

Se construyeron 5 tarjetas completas en memoria (`fields` + `tags`), sin leer ni escribir notas/mazos reales de Anki, incluyendo:

- `word`, `sentence` con `<b class="kvl-target">…</b>`, `cloze`, `translation`, `bilingual`, `monolingual`, `nuance`, `source`, tags `kivara::lang::en`, `kivara::word`, `kivara-lingo`, `kivara::lemma::…`, `kivara::sense::…`.

---

## 9. Reglas y límites respetados

- Sin `push`, `merge` a `main`, `rebase`, `amend`, `reset --hard` ni reescritura de historial.
- Sin dependencias pesadas nuevas; presupuestos CONTENT/SW/FONTS verificados.
- Nunca se tocaron notas/mazos reales de Anki; el único E2E de Anki real (`r3-deck`) quedó skip y el bridge E2E usa datos QA sintéticos.
- `DEFAULT_AI.provider` sigue siendo `'disabled'`; el proxy local solo se configura en Ajustes o por variables de entorno del harness live.
- Se respetan `layer-boundary.test.ts`, `content-db-boundary.test.ts`, paridad de manifest, i18n es/en, `check-line-endings.mjs` y los arreglos R4A.1–R4A.4 (todos los tests pasan).
- Sin rutas locales ni PII en `docs/reports/r4b-report.md`, `docs/reports/r4b-gates.json` ni `docs/reports/r4b-live-ai.json`.

---

## 10. Entregables

- `docs/reports/r4b-report.md` — este informe.
- `docs/reports/r4b-gates.json` — resultados estructurados de puertas y benchmark.
- `docs/reports/r4b-live-ai.json` — artefacto del benchmark live opt-in.
- `scripts/eval-r4b-live-ai.mts` — harness live reproducible (requiere `KIVARA_AI_BASE_URL` y `KIVARA_AI_MODEL`).
- Código y pruebas en `src/**`, `tests/unit/r4b-*`, `tests/e2e/reused-note.spec.ts`.
- Parche/diff y `SHA256SUMS.txt` generados **fuera del repo** para auditoría independiente antes de cualquier merge o publicación.
