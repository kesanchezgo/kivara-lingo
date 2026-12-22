# Kivara Lingo — R4A: informe final de ronda

**Rama local:** `feat/r4a-lexical-foundations` (creada desde baseline `2a27568d906ee253349bbf376142f65db3c470db`, rama original `feat/semantic-coherence-round2`).
**Estado:** trabajo local; sin push, sin merge a `main`, sin reescritura de historial y sin tocar el prototipo Figma Make. Commit R4A al cierre de esta ronda (SHA en la entrega final).

Esta ronda se limita a los fundamentos R4A (bloques 0–9) y a sus puertas/evidencia (bloque 10); no implementa Ronda 4B ni 4C.

---

## 1. Estado de rama, baseline y preservación

- Baseline verificado: `2a27568d906ee253349bbf376142f65db3c470db` (`2a27568`).
- Rama de trabajo: `feat/r4a-lexical-foundations`.
- Commits existentes preservados; no se hizo rebase, reset ni reescritura.
- Corpus históricos `tests/golden/subtitles-corpus.json` y `tests/golden/independent-corpus-r3.json` intactos (no modificados en el diff).
- Benchmarks/informes históricos de R3 intactos; la evaluación v4 se guarda en artefactos nuevos `r4a-*`.
- Sin dependencias pesadas añadidas; MV3, Service Worker, AnkiConnect v6, WordNet, Yomitan/IndexedDB, bridges MAIN-world, adaptadores Netflix/Cadmium, DRM/Widevine, Shadow DOM, playback, captura audiovisual, offline, proveedores opcionales, otros idiomas, presupuestos de producción y prevención de duplicados conservados.

## 2. Diff por subsistema

Agrupado sobre `git diff HEAD` + ficheros nuevos de la rama (antes del commit final):

| Subsistema | Ficheros | Líneas añadidas/modificadas | Contenido principal |
|---|---:|---:|---|
| Anki: protección de datos y modelo versionado | 11 | +264 / −~150 | `anki-qa-safety`, `anki-qa-cleanup`, `r3-deck.spec` no destructivo, `anki-model-versions`, migración por huella exacta |
| Identidad léxica, tokenizer, POS, spans y cloze | 10 | +293 / −~50 | `LexicalTarget`, `TokenSpan`, occurs/offsets UTF-16, separables discontinuos, `contractions.ts`, POS por ocurrencia, `cloze.ts` por spans |
| Enriquecimiento, continuidad y rechazos | 10 | +448 / −~100 | `fieldStates`, rechazos sin resurrección, `ContextDecision`, `ResolvedSense` con target/confianza/evidencia, cache key 11 partes |
| UI hover/rail/preview y plumbing SW | 7 | +161 / −~40 | target/decisión/pista nativa propagados desde SubtitleOverlay/TranscriptRail/WordPopover/App/CardPreview/SW |
| Evaluador v4, probes e informes | 18 | +56 / artefactos | `evaluator-v4.ts`, overlay, baseline/final/probes, comparativa, matrices |
| Pruebas unitarias de bloques | 9 archivos `r4a-*` | +~1900 | anki safety/model, evaluator, occurrence identity/matrix, contractions, continuity, fallback/confidence |
| Ajustes de pruebas existentes | 6 | +~90 | expectativas actualizadas a contrato R4A (cache key 11, target en save, fixture Anki, evidencia humana explícita) |

Los artefactos `docs/reports/r4a-*.json` son salidas derivadas y no modifican los JSON históricos.

## 3. Evidencia TDD RED → GREEN

Se aplicó TDD por bloque: cada bloque tiene su archivo de pruebas propio, escrito antes o junto con el cambio y ejecutado en rojo cuando el contrato aún no existía, y en verde al cerrar el bloque. Los logs RED intermedios de la sesión no se persistieron como artefacto; la evidencia reproducible es la suite GREEN final y los archivos de prueba citados:

| Bloque | Archivo de pruebas | Pruebas finales |
|---|---|---:|
| 0 | `tests/unit/r4a-anki-safety.test.ts` | 10 |
| 1 | `tests/unit/r4a-evaluator-v4.test.ts` | 8 |
| 2/3 | `tests/unit/r4a-occurrence-identity.test.ts` | 25 |
| 4 | `tests/unit/r4a-contractions-polarity.test.ts` | 18 |
| 5 | `tests/unit/r4a-semantic-continuity.test.ts` | 13 |
| 6 | `tests/unit/r4a-fallback-rejections.test.ts` | 9 |
| 7 | `tests/unit/r4a-confidence-calibration.test.ts` | 7 |
| 8 | `tests/unit/r4a-anki-model-safety.test.ts` | 10 |
| 9 | `tests/unit/r4a-occurrence-matrix.test.ts` | 13 |

(Los conteos por archivo son los reportados por Vitest al ejecutar cada bloque: 113 pruebas R4A en 9 archivos; la suite completa suma 371 archivos / **3015 pruebas** verdes.)

Evidencia de correcciones surgidas de la propia evaluación final:
- `ResolvedSense` conserva `lexicalUnit` y `lemma` del target (no el texto de búsqueda): pruebas añadidas en `r4a-contractions-polarity.test.ts` para `Don't` y `’em`.
- Coma tras partícula separable (`Throw it away, it is broken.`): caso añadido en `r4a-occurrence-matrix.test.ts`.
- `right to…` como sustantivo y phrasal separable aislado con spans como verbo: casos añadidos en `r4a-occurrence-matrix.test.ts`.

## 4. Contrato definitivo de identidad de ocurrencia

`LexicalTarget` (en `src/shared/types.ts`, construido en `src/content/nlp/lexical-target.ts`) es el contrato compartido hover → preview → enriquecimiento → guardado:

- `surface`: texto exacto de la ocurrencia (case/punctuation original).
- `lookupKey`: clave de resolución/diccionario; en contracciones negativas es la superficie canónica (`don't`), separada del lema morfológico (`do`).
- `lemma`: lema morfológico/curated (`do`, `see`, `think`, `leave`, `turn off`, `them`).
- `lexicalUnit`: unidad léxica de la ocurrencia; para MWEs/separables es la unidad (`turn off`), no el token parcial.
- `startOffset` / `endOffset`: índices UTF-16 exactos sobre `sentence`; validados con `sentence.slice(start, end) === surface`.
- `occurrenceIndex`: 1-based entre apariciones de la misma superficie; `occurrenceIndexAt` lo calcula y `validateTarget` lo comprueba.
- `spans?`: rangos discontinuos ordenados (verbo + partícula) donde el primer span es el rango primario; `findClozeSpans`/`buildClozeHtml` los consumen tal cual sin caer silenciosamente a la primera aparición.
- `polarity?` / `expansion?` / `pos?`: polaridad explícita (negativa/afirmativa), expansión curada (`do not`, `could have`, `do not know`) y POS contextual.
- `remapTargetToSentence` re-mapea por occurrenceIndex al cambiar de oración; devuelve `null` si no hay correspondencia.

**Separación de identidades:**
- Contextual: la clave de caché de enriquecimiento tiene 11 partes (`version|...|targetKey`) y distingue ocurrencias de la misma superficie en la misma oración; no usa offsets en la identidad persistente de vocabulario.
- Persistente: `wordIdentity({token: lookupKey, lang, kind})` + `senseTag(gloss)`; los offsets no entran en la clave de vocabulario. Los sentidos distintos se separan con `kivara::sense::…` y `forceNewSense` / `allowDuplicate` solo cuando procede.

**Cloze:** `findClozeSpans` acepta spans exactos; si son inválidos devuelve oración escapada (no primer-match). `buildClozeHtml` envuelve cada span en `<b>` o `{{c1::…}}`; los separables comparten la misma `c1` y la preview y la nota usan el mismo helper.

## 5. Matriz de 10 casos de ocurrencias y semántica

Artefactos: `docs/reports/r4a-occurrence-matrix.json` y `.md` (generados por `tests/probes/r4a-occurrence-matrix.probe.ts`, sin mocks) + `tests/unit/r4a-occurrence-matrix.test.ts`.

Resultado: **10 casos, 17 ocurrencias, 17/17 cloze exacto, 15/15 glosas evaluadas coincidentes**; guardado de las 17 ocurrencias verificado con `capture-orchestrator` (cloze, glosa, sense tag, `allowDuplicate` solo en `forceNewSense`, target forwarded). Casos cubiertos:

1. `saw` verbo (`see`) vs `saw` sustantivo (`saw`), offsets 2-5 / 8-11.
2. `thought` verbo (`think`) vs `thought` sustantivo (`thought`), offsets 4-11 / 29-36.
3. `right` adjetivo en dos ocurrencias con contextos distintos (`bien` / `derecha`).
4. `turned off` contiguo (`apagar`) vs `turned him off` separable discontinuo (`desagradar`, spans 38-44 + 49-52).
5. `runs a company` (`dirigir`) vs `runs every morning` (`correr`), mismo lema `run`, distinta occurrence/cache.
6. `watches birds` verbo (`mirar`) vs `watches in the shop` sustantivo (`reloj`).
7. `left early` vs `left her keys`: identidad/offsets/POS/lema/cloze correctos; **limitación semántica declarada**: la glosa no desambigua automáticamente `leave` (salir vs dejar).
8. `I.D.` → clave `id`, offsets con puntos exactos, clonado cloze `I.D.`.
9. `talkin'` → clave `talk`, lema `talk`, cloze con apóstrofe escapado.
10. `turn the television off` → target `turn` con spans `turn` + `off`, cloze discontinuo en la misma nota.

## 6. Matriz de contracciones negativas y polaridad

Artefactos: `docs/reports/r4a-contractions-matrix.json` / `.md` (probe `r4a-contractions-matrix.probe.ts`) y `tests/unit/r4a-contractions-polarity.test.ts` (**17/17 filas del artefacto verificadas**; 18 pruebas unitarias del bloque).

- `don't, can't, won't, couldn't, shouldn't, wouldn't, isn't, haven't, mustn't` conservan `lookupKey` = contracción, `lexicalUnit` = contracción, `lemma` = raíz (`do, can, will, could, should, would, be, have, must`), `polarity: negative` y expansión curada.
- `ain't` es negativa sin expansión única; `dunno` es negativa con `do not know`.
- `let's` es afirmativa (`let us`) y no se confunde con la MWE `let go`.
- Apócopes (`'em`, `'til`, `'cause`) conservan `lookupKey` curado y lema (`them`, `until`, `because`); apóstrofes ASCII/tipográficos producen la misma clave canónica.
- `'s` / `'d` ambiguas no fuerzan expansión; `coulda/shoulda/woulda/c'mon` conservan raíz/expansión; `striker/driver/teacher/player` no se degradan por sufijo `-er`.

## 7. Comparación evaluador histórico vs evaluador v4

Artefacto: `docs/reports/r4a-v4-comparison.json` / `.md`. Mismo conjunto de salidas R3 registradas, sin re-ejecutar el motor antiguo:

| Modo | Evaluador | Traducción | Definición | MWE | Offsets |
|---|---|---|---|---|---|
| v1-bundled | histórico original | Top-1 132/200 | 59/200 | 68/68 | 200/200 (atajo de superficie) |
| v1-bundled | histórico revisado | Top-1 128/200 | 57/80 | 68/68 | 200/200 (atajo) |
| v1-bundled | v4 sobre las mismas filas | correct 128/200; missing 30; wrong 1; mixed 0; other 41 | compatible 54, contradicted 4, insufficient 4, pending 3, non_eval 135 | tp 68, fp 9, fn 0, tn 123; P 0.883, R 1, F1 0.938 | no_evaluable (no grabados en R3) |
| r3-bundled | histórico original | Top-1 59/119 | 50/119 | 21/21 | 119/119 (atajo) |
| r3-bundled | histórico revisado | Top-1 58/119 | 52/119 | 21/21 | 119/119 (atajo) |
| r3-bundled | v4 sobre las mismas filas | correct 58/119; missing 20; wrong 11; mixed 0; other 30 | compatible 53, contradicted 9, insufficient 22, pending 28, non_eval 7 | tp 21, fp 3, fn 0, tn 95; P 0.875, R 1, F1 0.933 | no_evaluable |

Lectura: el evaluador histórico inflaba offsets y MWE (atajo de superficie y solo positivos). v4 desvela 9 FP de MWE en v1 y 3 en R3, separa definición insuficiente/contradicha/pendiente y no inventa offsets no registrados. El Top-1 v4 coincide con el revisado histórico en v1 (128) y R3 (58); las diferencias de clasificación fina (`wrong_sense` 10→11 en R3) provienen de cobertura de frase y mezcla de acepciones.

**Integridad de corpus (sin modificar):** v1: 200 casos, 0 offsets inválidos, 0 IDs duplicados, 2 solapamientos aceptable/prohibido en traducción, 135 filas con conceptos de definición no ingleses, 1 superficie repetida, 200 con offset = primer match. R3: 119 casos, 0 offsets inválidos, 0 duplicados, 2 solapamientos de traducción, 10 de conceptos de definición, 7 filas con conceptos no ingleses, 11 superficies repetidas, 119 con offset = primer match. El overlay `tests/golden/r4a-v4-annotations.json` corrige solo 4 anotaciones de definición de escena (separables/phrasal) sin tocar los corpus.

## 8. Baseline v4 vs v4 final con configuración equivalente

Mismo corpus, mismo modo offline (`bundled`/`local`), mismo evaluador `v4.0-r4a` y overlay. El baseline usa las salidas ya registradas de R3; el final ejecuta el motor actual (incluyendo target y spans). Artefactos finales: `r4a-v4-final-v1-bundled.json`, `r4a-v4-final-r3-bundled.json`, `r4a-v4-final-v1-local.json`.

| Modo | Métrica | Baseline | Final | Δ |
|---|---|---:|---:|---:|
| v1-bundled | Traducción disponible / correcta | 170 / 128 | 171 / 128 | +1 / 0 |
| v1-bundled | missing / wrong / mixed / other | 30 / 1 / 0 / 41 | 29 / 1 / 0 / 42 | −1 / 0 / 0 / +1 |
| v1-bundled | Definición compatible / contradicha | 54 / 4 | 53 / 4 | −1 / 0 |
| v1-bundled | Joint correct | 54/65 | 53/65 | −1 |
| v1-bundled | MWE TP / FP / FN / TN | 68 / 9 / 0 / 123 | 65 / 9 / 3 / 123 | −3 / 0 / +3 / 0 |
| v1-bundled | Offsets / occurrence reales | no_evaluable | 191/200 / 191/200 | nueva medición |
| v1-bundled | Polaridad / cloze spans | no_evaluable | 19/19 / 195/200 | nueva medición |
| r3-bundled | Traducción disponible / correcta | 99 / 58 | 103 / 63 | +4 / +5 |
| r3-bundled | missing / wrong / mixed / other | 20 / 11 / 0 / 30 | 16 / 11 / 0 / 29 | −4 / 0 / 0 / −1 |
| r3-bundled | Definición compatible / contradicha | 53 / 9 | 63 / 9 | +10 / 0 |
| r3-bundled | Joint correct | 39/112 | 45/112 | +6 |
| r3-bundled | MWE TP / FP / FN / TN | 21 / 3 / 0 / 95 | 21 / 1 / 0 / 97 | 0 / −2 / 0 / +2 |
| r3-bundled | Offsets / occurrence / cloze spans | no_evaluable | 119/119, 119/119, 119/119 | nueva medición |
| r3-bundled | Polaridad | no_evaluable | 20/20 | nueva medición |
| v1-local | Traducción disponible / correcta | 177 / 109 | 178 / 110 | +1 / +1 |
| v1-local | Definición compatible / joint | 31 / 29/65 | 30 / 28/65 | −1 / −1 |
| v1-local | mixedIncompatible | 29 | 28 | −1 |

Interpretación honesta: R3 bundled mejora de forma clara (+5 correctas, +10 definición compatible, +6 joint, MWE FP 3→1, offsets/occurrence/cloze 119/119). v1 bundled queda prácticamente estable en traducción (128 correctas) y baja 1 en definición/joint; v1 local es control offline y baja 1 en joint. No se presenta como mejora global de todos los corpus.

**Detalle de fallos estructurales finales (v1 bundled):** offsets 191/200 (9 fallos por MWE más largos/anotaciones parciales: `polysemy-06-bank`, `polysemy-15/16-turn-off`, `idiom-11-hit-the-nail-on-the-head`, `function-05-in`, `abbrev-08-ok`, `split-cue-03-piece`, `split-cue-07-look`, `sdh-08-look`); lemma/lookupKey 179/173 de 200 (exposición de `expectedLemma` histórico de contracciones/elisiones/irregulares frente a lema morfológico R4A; los 15 fails de identidad R3 incluyen `expectedLemma` superficial `saw/thought/left` y contracciones `C'mon/dunno/can't/...`); POS 95/95; polaridad 19/19; cloze spans 195/200; MWE FP 9 (colocaciones sobre-segmentadas como `in the bag`, `OK now`, `look at`) y FN 3 (`separable-06-put-on`, `separable-07-take-off`, `separable-15-throw-away`; los dos primeros son guardas semánticas deliberadas de partícula+complemento nominal, el tercero ya se corrigió para coma). `clozeHtml` exacto contra `expectedCloze` legado es 171/200: 25 diferencias son separables donde v4 acepta spans discontinuos y el corpus legado solo resaltaba el verbo (ver §9 de la comparativa).

## 9. Sentido mostrado vs sentido guardado (hover → Anki)

Evidencia primaria: `tests/unit/r4a-semantic-continuity.test.ts` (13 pruebas) y `tests/unit/r4a-fallback-rejections.test.ts` (9 pruebas), más la matriz de guardado 17/17. Comparación verificada:

| Escenario | Sentido mostrado (hover/resolución) | Sentido guardado (campos Anki) | Resultado |
|---|---|---|---|
| `bank` financiero + pista nativa humana "Fue al banco." | dominio `finance`, glosa `banco`, evidencia `nativeHint` | Meaning `banco`; Definition financiera; Cloze `bank` | pasa |
| `bank` ribera + pista nativa humana "Fue a la orilla." | dominio `water_edge`, glosa `orilla`, `high` | Meaning `orilla`; Definition river/lake; pista nativa forwarded | pasa |
| `bank` ribera sin pista | sin dominios ni evidencia humana; resolución bundled | tarjeta conserva la misma acepción resuelta | pasa |
| `bank` ribera con pista MT | `machine-translation` viaja como procedencia pero **no** es evidencia | tarjeta no usa la MT como prueba humana | pasa |
| pista con procedencia `unknown`/`undefined` | no se asume humana | sin evidencia `nativeHint` | pasa |
| Decisión fuerte (`high` o elección usuario) | glosa principal y alternativas fijadas | fuentes nuevas no sustituyen por acepción incompatible; solo añaden compatibles | pasa |
| Decisión provisional (`low`/`medium`) | puede mejorar con nueva evidencia | se aplica la mejora sin congelar una acepción débil | pasa |
| `run` con flow/feed/course rechazados | glosa correcta de correr | sinónimos rechazados no reaparecen | pasa |
| `bank` con definición/ejemplo financiero rechazado | definición/ejemplos `rejected` | no se publican ni resucitan desde bundle local; `missing` sí puede fallback compatible | pasa |
| Guardado rápido (`looking-into-save`) | target/decisión de la ocurrencia | tarjeta coherente con la ocurrencia, sin duplicados indebidos | pasa |

Cada `ContextDecision` lleva target, `senseId`, POS, glosa principal, compatibles/alternativas, confianza, procedencia compacta y pista nativa con `kind` y `provisional`; `decisionMatchesTarget` evita contaminar otra ocurrencia.

## 10. Protección de datos Anki (Bloque 0)

- Sin ejecución real contra la colección Anki en R4A: no se crearon notas, no se borraron notas, no se modificaron mazos ni programación/historial; no hay capturas nuevas autorizadas.
- `tests/helpers/anki-qa-safety.ts`: `makeRunId`, `deckNameForRun` (`Kivara QA R4A <runId>`), manifiesto por ejecución, `diffCreatedNoteIds`, `fetchDeckNoteIds`, `previewQaCleanup` (no borra) y `applyQaCleanup` (solo IDs propios = manifiesto ∩ notas del mazo ∩ tags Kivara; requiere `apply:true` + `confirmRunId` exacto; ajenas/seguras/perdidas se preservan; sin reintentos ante fallo).
- `tests/e2e/anki-qa-cleanup.ts`: CLI por defecto en preview; borrado solo explícito con `--apply --confirm-run-id`.
- `tests/e2e/r3-deck.spec.ts` reescrito: sin `deleteNotes` ni `deleteDecks`; exige mazo vacío, usa runId único, verifica cada nota con `notesInfo` y guarda manifiesto en `test-results/anki-qa-runs/<runId>.json`; el propio spec tiene guarda estática contra borrado masivo. Permanece opt-in (`KIVARA_R3_REAL_ANKI=1`) y quedó **skip** en E2E, nunca ejecutado contra datos reales.
- Evidencia unitaria: `tests/unit/r4a-anki-safety.test.ts` 10/10 (incluida negativa a borrar nota ajena con tag no-Kivara aunque aparezca en manifiesto, confirmación exacta y fallos sin reintento).

## 11. Migración segura del modelo oficial Anki (Bloque 8)

- `src/shared/anki-model-versions.ts` contiene firmas **exactas** (Front/Back/CSS) de versiones oficiales conocidas: `v0-ec30668`, `v1-9fc2077`, `legacy-a8b24eb-double-header`, `v2-kvl-shell-v1` (snapshot instalado verificado sin `tabindex`/focus) y `v3-current` (canónica actual).
- `src/shared/anki-model.ts` reconoce plantilla/CSS solo por igualdad exacta (`findKnownOfficialTemplate/Css`, `isCurrentCanonical*`); no hay `includes('kvl-card')` ni patrones amplios.
- `src/background/anki-model.ts`: `isOurs` exige ≥4 campos canónicos y ≥2 distintivos (no basta `word/sentence`); solo migra en sitio una plantilla `Card 1` que coincide exactamente con una versión oficial conocida; si hay plantilla/CSS personalizado o plantilla adicional, **preserva**; `restoreKivaraModel()` sigue siendo la sobrescritura explícita; campos extra/renombrados se conservan y los canónicos ausentes se añaden.
- `tests/unit/r4a-anki-model-safety.test.ts` 10/10: v2 instalado, v1 `.kvl-card`, CSS personalizado preservado, CSS antiguo migrado, casi-canónica preservada, plantilla extra preservada, modelo ajeno no tocado, campos extra preservados, idempotencia y restore explícito.
- Pruebas históricas ajustadas: `audit-round12.test.ts` ahora comprueba que una plantilla sintética con `img` desconocida se preserva (no se repara por patrón) y que la build oficial exacta `a8b24eb` sí se migra.

## 12. Resultados de todas las puertas

| Puerta | Resultado | Evidencia / alcance |
|---|---|---|
| Vitest unitario completo | **371 archivos, 3015 pruebas, 0 fallos** | ejecución final sobre el árbol actual |
| TypeScript `pnpm typecheck` | **exit 0** | `tsconfig.app.json` + `tsconfig.node.json` |
| ESLint estricto `--max-warnings=0` | **exit 0** | `src/**`, `tests/**`, `scripts/**` |
| `pnpm lint` (script repo) | **exit 0** | tope repo `--max-warnings=3` sin avisos nuevos |
| `pnpm knip` | **exit 0** | avisos preexistentes de tipos exportados + hint tailwind; sin exports funcionales nuevos sin usar |
| `pnpm build` producción | **exit 0** | build Vite sin `KIVARA_E2E` |
| `dist-artifacts.test.ts` | **15/15** | presupuestos de bundle y ausencia de E2E en producción |
| Line endings | **892 archivos rastreados limpios** | `node scripts/check-line-endings.mjs` (índice Git; nuevos normalizados LF antes de commit) |
| E2E audio `pnpm test:e2e:audio` | **4/4** | audio-smoke worklet/script-processor + shipped-capabilities WASM/Worklet |
| Playwright E2E completo (build `KIVARA_E2E=1` final) | **118 tests: 117 passed, 1 skipped** (27.9 min) | una sola ejecución de `pnpm exec playwright test` sobre el build E2E final; el skip es `r3-deck.spec.ts` opt-in de Anki real |
| AnkiConnect v6 / Anki Desktop real | **NO ejecutado en R4A** | sin autorización/capturas nuevas; solo unitarios con mocks y spec segura opt-in skipped |
| Chrome de escritorio real | **NO validado** | solo Playwright Chromium |
| CI remoto | **NO ejecutado** | sin push ni merge |
| Evaluación v4 final | baseline/final + comparativa + matrices | ver §5–§8 y `docs/reports/r4a-*` |

## 13. Limitaciones declaradas

1. **`leave` temprano vs dejar**: `She left early and left her keys on the table.` conserva identidad/offsets/POS/lema/cloze, pero la glosa no se desambigua automáticamente; declarado en la matriz (caso 7).
2. **Anotaciones históricas vs contrato estricto v4**: v1/R3 tienen `expectedLemma` superficial en contracciones/elisiones/irregulares (`saw`, `thought`, `left`, `C'mon`, `dunno`, `can't`), offsets parciales en idioms/separables (`polysemy-15/16`, `split-cue-*`) y offsets = primer match en todos los casos. El evaluador v4 lo expone sin modificar corpus; algunas diferencias son anotación, no bug del motor.
3. **MWE sobre-segmentación**: colocaciones como `in the bag`, `OK now`, `look at` se agrupan como MWE en contextos literales; 9 FP en v1 y 1 FP en R3.
4. **Separables con complemento nominal**: `Put it on the table` / `Take it off the shelf` no se enlazan como phrasal separable por la guarda semántica deliberada (evita `put the book on the shelf`); quedan 2 FN anotados en v1.
5. **Definiciones no inglesas**: 135 filas de v1 y 7 de R3 siguen siendo no evaluables por concepto en inglés; no se manipularon para inflar métricas.
6. **R3 no es holdout limpio**: fue observado en R3 y se recomienda un tercer corpus reservado; no se ejecutó Standard/VIP/IA en R4A (solo offline bundled/local).
7. **E2E/Chrome/CI**: ver §12; no se afirma Chrome real ni CI remoto.
8. **Confianza**: calibración mínima (high/medium/low con evidencia positiva/neutral/contradictoria); no sustituye a un juez semántico.

## 14. Riesgos de regresión

- Cambios en `tokenize.ts`/`pos-hint.ts`/`sense.ts` pueden afectar casos no cubiertos de POS/lema; mitigado con 3015 pruebas, matriz 10 casos y corpus v4 con comparación explícita de delta.
- La clave de caché pasó de 10 a 11 partes: invalida caché previa de enriquecimiento de forma segura (prefijo de versión `7`), sin tocar datos de usuario.
- Migración de modelos Anki: ahora es más conservadora; plantillas personalizadas que antes se reparaban por patrón se preservan y requieren `restoreKivaraModel()` explícito (comportamiento deseado de protección).
- Pruebas E2E reales de Anki no se ejecutaron; el spec seguro debe probarse en una sesión autorizada con Anki Desktop antes de confiar en un QA real futuro.
- Los probes `r4a-*` pueden repetirse offline; no forman parte del bundle de producción.

## 15. Recomendación: continuar o detener

**Recomendación: continuar a Ronda 4B solo tras revisión humana de este informe**, con estas condiciones: (a) aceptar las limitaciones declaradas y no convertir los cambios de anotación en mejoras ficticias; (b) ejecutar el spec Anki seguro en un entorno autorizado cuando se quiera validar Anki Desktop real; (c) construir un tercer corpus reservado antes de afirmar generalización. Si el objetivo inmediato es publicar, **detener** y aplicar primero la propuesta separada de privacidad (§16) sin reescribir el historial actual.

## 16. Propuesta separada de publicación/privacidad

Ver `docs/reports/r4a-publication-privacy-proposal.md`: excluye de cualquier publicación futura `docs/reports/anki-captures/**`, `docs/reports/anki-r2-notes.json`, `docs/reports/anki-r3-notes.json`, `docs/reports/runtime/**`, rutas de perfil local, notas reales, cookies/claves y artefactos temporales; propone un espejo filtrado en un repositorio/branch independiente sin tocar el historial actual ni hacer push sin autorización.

## Anexo — Artefactos de esta ronda

- `docs/reports/r4a-v4-baseline-recorded.json` — baseline v4 sobre salidas R3 registradas.
- `docs/reports/r4a-v4-final-v1-bundled.json`, `r4a-v4-final-r3-bundled.json`, `r4a-v4-final-v1-local.json` — evaluación final actual.
- `docs/reports/r4a-v4-comparison.json/.md` — histórico vs v4, baseline vs final, integridad y fallos.
- `docs/reports/r4a-occurrence-matrix.json/.md` — matriz reproducible de 10 casos.
- `docs/reports/r4a-contractions-matrix.json/.md` — matriz de contracciones/polaridad.
- `docs/reports/r4a-publication-privacy-proposal.md` — propuesta separada de publicación.
- `tests/helpers/evaluator-v4.ts`, `tests/golden/r4a-v4-annotations.json`, `tests/probes/r4a-*.probe.ts`, `scripts/evaluate-r4a-v4-baseline.ts`, `scripts/build-r4a-comparison.ts`.
