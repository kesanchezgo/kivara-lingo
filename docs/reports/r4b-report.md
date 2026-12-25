# R4B / R4B.1 — Cerebro semántico IA híbrido y tarjetas de alta calidad

**Fecha:** 2026-12-25  
**Rama:** `feat/r4b-hybrid-ai-cards`  
**Base R4B:** `442b049` (sobre `feat/r4a-lexical-foundations` @ `0c1cea9`, R4A.4 `aaa20b6` + fix de smoke)  
**Estado:** implementado, verificado y listo para auditoría local. Sin push, merge, rebase, amend, reset --hard ni reescritura de historial.

---

## 1. Resumen ejecutivo

R4B añade una capa de IA **100% opcional** (por defecto `DEFAULT_AI.provider === 'disabled'`) para un proxy local compatible con OpenAI, sin API key, que degrada en silencio cuando no hay proveedor o falla la red. R4B.1 corrige los 10 hallazgos de auditoría sobre `442b049` sin ampliar dependencias ni tocar notas/mazos reales de Anki.

En el benchmark live final contra `http://127.0.0.1:6660/v1` con `tr/deepseek/deepseek-v4.1-flash-1214-free`:

- conectividad OK y **0 fallos de parseo**;
- bloques de 12 cues + 2 de solapamiento (máx. 15), prompt v2 neutral, timeout de producción **30 s**;
- **held-out recuperado a 21/21 `strictJoint`**;
- **R3**: `strictJoint` 45/119 → 57/119 (+12), traducción 67 → 95 (+28), definición 71 → 84 (+13), MWE 20/1/1 estable;
- media de bloque R3 **16,4 s** (frente a 19,1 s de la corrida R4B), held-out **11,2 s** (frente a 16,5 s), con variabilidad del proxy gratuito;
- dry-run de 5 tarjetas completas con `kivara::expression` para expresiones y `nuance` limpia, sin escribir en Anki.

---

## 2. Cierre quirúrgico R4B.1 (10 hallazgos)

### 2.1 `subtitle-ai.ts` y `subtitle-ai-lookahead.ts`

1. **Prompt neutral y sin residuos**
   - `buildSubtitleAiSystemPrompt` usa `.replaceAll('__SRC__', src).replaceAll('__DST__', dst)` y ya no menciona `English`/`Spanish` hardcodeados: todo el contrato usa `__SRC__`/`__DST__`.
   - `SUBTITLE_AI_PROMPT_VERSION` sube a **2**; se eliminó el espacio final de la línea de esquema y se recortó el prompt de 1938 a 1453 caracteres para ahorrar tokens y bytes del SW.
2. **Ventana y timeout realistas**
   - `SUBTITLE_AI_BLOCK_SIZE = 12`, solapamiento de 2, máximo 15 cues por ventana.
   - `SUBTITLE_AI_TIMEOUT_MS = 30_000` (30 s, no bloquea reproducción ni hover); el comentario y el harness se actualizaron a 30 s de producción.
3. **`findSubtitleAiHint` consciente de spans y ocurrencias**
   - Acepta `offset?: { start; end }`.
   - Un MWE solo gana en hover de una palabra si el offset cae dentro de uno de sus `spans` exactos, nunca en el objeto intermedio de un phrasal discontinuo ni en otra aparición, y solo con categorías `phrasal_verb`/`idiom`/`slang`/`figurative` (una `collocation` no pisa el sustantivo individual).
   - Si `block.words` tiene glosa propia, `exactWord` gana salvo coincidencia de span exacto dentro de `phrasal_verb`/`idiom`.
   - `validateSubtitleAiBlock` + `resolveSurfaceSpans` resuelven phrasal verbs discontinuos de 2 palabras sin `spans` del modelo (`"turn down"` sobre `"turn the music down"`, hasta 3 palabras intermedias) devolviendo los dos spans exactos sin el objeto.
   - `findContiguousSpans` usa un mapa de índices plegado (`foldForSearch`) y es realmente insensible a mayúsculas/tildes conservando offsets UTF-16 originales.

### 2.2 Consumidores UI

4. **`mergeAiMwesIntoTokens` sin pérdida de texto**
   - Nunca reemplaza si el primer/último token no alinean con el rango exacto; no trunca un token `mwe` de rango distinto; maneja los trozos internos huérfanos que el tokenizador deja junto a un MWE ya existente de rango exacto.
   - En discontinuos asocia los spans al token verbo sin comerse los tokens intermedios.
   - Categoría real: `mweKind: 'phrasal'` solo para `phrasal_verb`; `'idiom'` para `idiom`/`slang`/`figurative`; `collocation` no lleva `mweKind`.
   - `SubtitleOverlay` verifica que `sourceText` coincide (colapsando espacios) con el cue analizado; si difiere, elimina `spans` para que el merge recalcule por superficie. También `resolve-word.ts` respeta la categoría real sin disfrazar `collocation` de `idiom`.
5. **Lookahead con reset por idiomas y cooldown**
   - `useSubtitleAiLookahead` incluye `sourceLang` y `targetLang` en la identidad de reset y en las dependencias de ambos efectos; respuestas de otro episodio/idioma/ajuste se ignoran.
   - Se elimina el blacklist permanente `attempted`: cada bloque fallido entra en cooldown de **60 s** con **máximo 2 reintentos** y un temporizador que reprograma la cola; tras agotar reintentos queda estable hasta reset.
6. **`App.tsx` guardado con cue exacto**
   - Nuevo helper puro `resolveAiCueForSentence`: usa el cue preferido si coincide; si no, busca la coincidencia exacta más cercana a `aiCueIndex` (no el primer `findIndex(0)`); si no hay coincidencia exacta devuelve `block: null` (nunca hereda el bloque de otro cue).
   - `offset` se pasa a `findSubtitleAiHint` desde `App.tsx` (`startOffset/endOffset`), `SubtitleOverlay.tsx` (offset del token) y `TranscriptRail.tsx` (`rawTarget`).

### 2.3 Enriquecimiento y tarjetas

7. **Campo `ai-nuance` limpio**
   - Nuevo helper compartido `src/shared/ai-nuance.ts`: nunca duplica `bilingual` (comparación plegada por partes), nunca expone `provider` crudo, `"IA"` ni `phrasal_verb` con guion bajo.
   - Compone solo información adicional real: `nuancedTranslation` distinto de `bilingual` o `appropriateness`, registro si no es `neutral`, y etiqueta localizada de categoría vía i18n (`nuance.catPv/catIdiom/catColl/catSlang/catFig`: Verbo frasal / Phrasal verb, Modismo / Idiom, Colocación / Collocation, Jerga / Slang, Figurado / Figurative). Si no hay matiz real devuelve `''`.
8. **Cierre de significado correcto**
   - `const meaningClosed = !aiGlossAuthority && (...)` (antes `!aiAuthority`): una definición IA sin glosa IA ya no mantiene abiertas traducciones/bilingües rechazadas por enriquecimiento.
9. **Caché por buckets y limpieza**
   - `ENRICHMENT_CACHE_VERSION = 10`; la clave incluye la firma ordenada de `neededBuckets` (`all` si no hay restricción). Una petición mínima nunca contamina una que pide más; una entrada completa (`all`) sí satisface subconjuntos mediante lectura de respaldo.
   - `abortTimer` y `hardTimer` se limpian siempre en un bloque `finally` de `runFanout`.
   - `POPOVER_BUCKETS` ya no solicita `etymology` (el hover no dispara Etymonline); los scrapers pesados `mobyThesaurus`, `thesaurusCom`, `wordHippo` y `etymonline` se omiten si el usuario no está en modo VIP o si la Capa 0 local ya cubrió bilingüe+monolingüe+IPA.
10. **Arbitraje del harness live y dry-run fiel**
    - `eval-r4b-live-ai.mts` evalúa en bloques de 12, pasa `offset: c.offsets`, solo usa el hint si pertenece a la ocurrencia exacta y no aplica MWEs contenedores a un objetivo de palabra (`expectedMweOf`), ni sobrescribe contracciones con variantes flexivas del modelo (la polaridad/expansión R4A queda como autoridad determinista).
    - Dry-run de 5 tarjetas usa el `kind` real (`/\s/.test(token) ? 'expression' : 'word'`) y emite `kivara::expression` o `kivara::word`; `nuance` usa `buildAiNuance` en formato real (sin repetir `bilingual`).

---

## 3. Arquitectura R4B heredada (resumen)

- **Bloque 1 — Loopback keyless:** `aiConfigured()` unifica la detección de proveedor (incluido loopback sin key); `extractJsonBlock` limpia razonamiento y extrae el primer objeto balanceado; `callAiJson` tolera HTTP 400 de `response_format` con un reintento sin ese campo; timeout por tarea.
- **Bloque 2 — Local-First:** caché de texto compartida hover→tarjeta; `neededBuckets` filtra fuentes según el mapeo Anki; Capa 0 local (Yomitan/WordNet/bundled) antes de red; familia Wiktionary colapsada a una petición; imágenes web perezosas.
- **Bloque 3 — Lookahead:** contrato compacto `translations/mwes/words`, validación estricta contra el texto original, caché IndexedDB `subtitle_ai_cache` (esquema v8, TTL 30 días, clave hash+idiomas+proveedor+modelo+promptVersion), cola de concurrencia 1, cancelación por episodio/búsqueda lejana, traducción IA con prioridad sobre MT.
- **Bloque 4 — Tarjetas:** autoridad semántica IA validada, tope de 3 glosas limpias (1 con alta confianza/AI), resaltado `<b class="kvl-target">` tras escapar HTML, filtro de imagen web, plantilla/modelo `KivaraLingo` v2 de 19 campos con `nuance`, selector de portada `Palabra`/`Palabra + Frase`, preview 1:1 y botón «Sugerir con IA» en cosecha de sesión.

---

## 4. Pruebas y puertas finales

| Puerta | Comando | Resultado |
|---|---|---|
| Suite completa | `pnpm test` | **390 archivos / 3170 pruebas — 3170 passed, 0 failed** |
| Probe no-IA | `pnpm test:probe` | **8 archivos / 68 pruebas — 68 passed, 0 failed** |
| Typecheck | `pnpm typecheck` | **exit 0** |
| ESLint estricto | `npx eslint --max-warnings=0 "src/**/*.{ts,tsx}" "tests/**/*.{ts,tsx}" "scripts/**/*.{ts,mts,cjs,mjs}"` | **exit 0** (0 errores, 0 warnings) |
| Knip | `pnpm knip` | **exit 0** |
| Build | `pnpm build` | **exit 0** |
| Presupuestos | `node scripts/measure-dist.mjs` | **exit 0** — ver tabla |
| Audio E2E | `pnpm test:e2e:audio` | **4 passed** |
| E2E focales | Playwright sobre `r3-deck`, `reused-note`, `overlap-save`, `looking-into-save`, `popover-human-path`, `popover-stability`, `r4a1-caption-stability`, `caption-plate-intrinsic`, `overlap-cues` | **17 passed, 1 skipped, 0 failed** (skip canónico de `r3-deck` que requiere mazo QA real; no se tocó Anki real) |
| Line endings | `node scripts/check-line-endings.mjs` | **exit 0** (930 archivos rastreados limpios, LF y newline final) |

### Presupuestos del build de producción final

| Artefacto | Medido | Presupuesto | Margen |
|---|---:|---:|---:|
| CONTENT | 1.419.125 bytes (1385,9 KB) | 1.536.500 bytes (1500,5 KB) | 114,6 KB |
| SW | 472.476 bytes (461,4 KB) | 473.248 bytes (462,2 KB) | **0,8 KB** |
| FONTS | 105.912 bytes (103,4 KB) | 112.640 bytes (110,0 KB) | bajo presupuesto |
| DICT | `yomitan-GtoO9f74.js` 2204,2 KB | — | — |

> El baseline SW (420.000 bytes) no se amplió en R4B.1. Para recuperar margen tras el primer build R4B.1 (que superaba el techo por 131 bytes) se recortó el prompt de subtítulos (1938→1453 chars), se simplificó `buildAiNuance` y se acortaron las claves i18n de categorías. El margen final es de 772 bytes: cualquier crecimiento futuro del SW debe justificarse o reducir código.

### Pruebas de regresión R4B.1 añadidas/actualizadas

- `r4b-subtitle-ai.test.ts` (+7): C1 placeholders `replaceAll`/sin English-Spanish; C2 `"music"` no hereda `"turn down"`, collocation no pisa `bank` y segunda aparición, discontinuo sin spans (`"turn down"` sobre `"turn the music down"` → `[[0,4],[15,19]]`), fallback de tildes; C3 solape parcial y MWE existente nunca borran texto; collocation sin `mweKind`; planificación 12/14/15 cues.
- `r4b-local-first.test.ts` (+3): C4 claves de caché por buckets no se contaminan y entrada completa satisface subconjunto; scrapers pesados omitidos sin VIP / con Capa 0; `POPOVER_BUCKETS` sin etymology/image/youglish; versión 10.
- `r4b-capture-quality.test.ts` (+3): `nuance` sin duplicar bilingual ni exponer provider/`phrasal_verb`/IA; `nuance` vacío sin información extra; `meaningClosed` con `aiGlossAuthority=false`.
- `r4b-lookahead-hook.test.tsx` (+3): reset por `targetLang`; reintento tras cooldown de 60 s; tope de 2 reintentos; M3 helper `resolveAiCueForSentence` (cue preferido, coincidencia más cercana, `block: null` sin coincidencia).
- Actualizadas expectativas de versión de caché (10), longitud de clave (13 con firma de buckets), timeout 30 s, promptVersion 2 y formato de `nuance`.

---

## 5. Benchmark live real R4B.1

Ejecutado con `scripts/eval-r4b-live-ai.mts` y variables de entorno solo en el harness (sin secretos ni endpoints por defecto en producción):

- `KIVARA_AI_BASE_URL=http://127.0.0.1:6660/v1`
- `KIVARA_AI_MODEL=tr/deepseek/deepseek-v4.1-flash-1214-free`
- `provider: openai-compatible`, API key vacía.
- Timeout de producción **30 s**; override de harness **90 s** por la variabilidad del proxy gratuito.

### Conectividad y fragmento de 25 cues

- Conectividad: **ok**, **0 fallos de parseo**.
- Ventanas de 12+2 (máx. 15) y bloques:
  - bloque 0 (cues 0–11, 12 cues): 12 traducciones, 9 MWEs, 9 palabras — 25,5 s; `phrasal_verb` 4, `idiom` 4, `collocation` 1;
  - bloque 1 (cues 10–23, 14 cues): 14 traducciones, 14 MWEs, 5 palabras — 22,8 s; `phrasal_verb` 8, `idiom` 4, `collocation` 2;
  - bloque 2 (cues 22–24, 3 cues): 3 traducciones, 3 MWEs, 2 palabras — 4,7 s; `phrasal_verb` 2, `idiom` 1;
  - media por bloque del fragmento: **17,6 s**.

### Evaluador objetivo v4.1 — sin IA vs con IA

| Corpus | Métrica | Sin IA | Con IA | Delta |
|---|---|---:|---:|---:|
| **R3** (119 casos) | traducción correcta | 67 | **95** | **+28** |
| | definición compatible | 71 | **84** | **+13** |
| | `strictJoint` | 45/119 | **57/119** | **+12** |
| | `glossLeak` | 1 | 1 | 0 |
| | MWE TP/FP/FN | 20/1/1 | 20/1/1 | 0 |
| **Held-out** (21 casos) | traducción correcta | 21 | **21** | 0 |
| | definición compatible | 21 | **21** | 0 |
| | `strictJoint` | 21/21 | **21/21** | **0 (recuperado)** |
| | `glossLeak` | 0 | 0 | 0 |
| | MWE TP/FP/FN | 2/0/0 | 2/0/0 | 0 |

- Latencia media de bloque: **16,4 s** (R3, 10 bloques, 0 fallos de parseo, 77 hints aplicados) y **11,2 s** (held-out, 2 bloques, 0 fallos de parseo, 2 hints aplicados).
- **Lectura honesta:** held-out vuelve a 21/21 tras el arbitraje de ocurrencia exacta (se descartan hints de superficies repetidas ambiguas, MWEs contenedores ajenos a objetivos de palabra y contracciones, preservando la observación determinista R4A). En R3 la IA mejora claramente traducción y definición; la mejora de `strictJoint` (+12) es menor que en la corrida R4B inicial por el arbitraje más conservador y la variabilidad del proxy gratuito. El `glossLeak` de R3 queda en 1 (sin regresión frente al baseline; el caso que antes lo eliminaba depende del hint y ahora cae en fallback). La latencia por bloque baja de 19,1→16,4 s en R3 y 16,5→11,2 s en held-out, pero el proxy gratuito es variable (bloques de 4,7–25,5 s en el fragmento; en corridas previas algún bloque superó 30 s). En producción, el timeout de 30 s degrada en silencio al baseline local; no se recomienda activación masiva sin revisar estos casos.
- Artefacto completo sin API key, sin rutas locales ni PII: `docs/reports/r4b-live-ai.json` (`r4b-live-ai-v2`).

### Dry-run de 5 tarjetas completas

Sin leer ni escribir notas/mazos reales de Anki; 5 objetos completos `fields` + `tags`:

- `turn the music down` → `kivara::expression`, `nuance: "Phrasal verb"`, lemma `turn-down`, sense `bajar-el-volumen`;
- `turn` → `kivara::word`, `nuance: ""`, lemma `turn`, sense `bajar-(el-volumen)`;
- `break the ice` → `kivara::expression`, `nuance: "Idiom"`, lemma `break-the-ice`, sense `romper-el-hielo`;
- `mean` → `kivara::word`, `nuance: ""`, lemma `mean`, sense `pretender`;
- `bank` → `kivara::word`, `nuance: ""`, lemma `bank`, sense `orilla`.

> En el harness Node las etiquetas localizadas salen en inglés (`Phrasal verb`/`Idiom`) porque `navigator.language` es `en-US`; en la extensión se resuelven por el locale activo (`es`: Verbo frasal/Modismo). `nuance` ya no repite `bilingual` ni expone proveedor o `phrasal_verb`.

---

## 6. Reglas y límites respetados

- Sin `push`, `merge` a `main`, `rebase`, `amend`, `reset --hard` ni reescritura de historial.
- Sin dependencias nuevas; presupuestos CONTENT/SW/FONTS verificados y baseline SW sin cambios.
- Nunca se tocaron notas/mazos reales de Anki; el E2E `r3-deck` quedó skip y el resto usa datos QA sintéticos.
- `DEFAULT_AI.provider` sigue siendo `'disabled'`; el proxy local solo se configura en Ajustes o por variables de entorno del harness live.
- Se respetan `layer-boundary.test.ts`, `content-db-boundary.test.ts`, paridad de manifest, i18n es/en, `check-line-endings.mjs` y todos los arreglos R4A.1–R4A.4.
- Sin rutas locales ni PII en `docs/reports/r4b-report.md`, `docs/reports/r4b-gates.json` ni `docs/reports/r4b-live-ai.json`.

---

## 7. Entregables

- `docs/reports/r4b-report.md` — este informe actualizado.
- `docs/reports/r4b-gates.json` — puertas y benchmark estructurados (`r4b-gates-v2`).
- `docs/reports/r4b-live-ai.json` — artefacto live final (`r4b-live-ai-v2`).
- `scripts/eval-r4b-live-ai.mts` — harness live reproducible.
- Código y pruebas R4B/R4B.1 en `src/**`, `tests/unit/r4b-*` y tests actualizados.
- Fuera del repo: `r4b1.patch` contra `442b049`, `SHA256SUMS.txt` e informes actualizados copiados para auditoría independiente.
