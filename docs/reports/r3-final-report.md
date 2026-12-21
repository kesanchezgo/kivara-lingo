# Ronda 3 — Informe final de auditoría y mejoras (Kivara Lingo)

Fecha: 2026-12-21 · Rama: `feat/semantic-coherence-round2` · Base:
`9297988`. Este informe sigue las 21 secciones obligatorias de la
especificación de Ronda 3. Los documentos de soporte están en
`docs/reports/` (ver sección 21).

---

## 1. Rama y commits

- Repositorio: `kesanchezgo/kivara-lingo` (copia local de trabajo).
- Rama actual: `feat/semantic-coherence-round2`.
- Base main: `9297988` (`test(popover): kind 'known' ...`).
- Commits previos de Ronda 2 preservados sin reescritura: `c31f8aa`
  (checkpoint), `8d8270e` (ResolvedSense + corpus golden + protección Anki),
  `3034633` (modo completo VIP + informe).
- Los cambios de Ronda 3 se han realizado sobre el árbol de trabajo y se
  registran en un commit local al cierre (sin merge ni push; no se tocó `main`).
  El estado exacto de `git status` y `git diff --stat 9297988` está en
  `docs/reports/r3-git-state.md`.
- No se alteró el historial ni se ejecutó merge/push.

## 2. Estado Git

- Archivos modificados (18) y nuevos (docs, probes, tests, corpus R3) listados
  en `docs/reports/r3-git-state.md`; sin credenciales, claves API, perfiles de
  navegador ni colecciones privadas.
- Artefactos de diagnóstico conservados: informes originales R2 intactos
  (`golden-benchmark-offline-all.json`, `golden-benchmark-full-all.json`),
  re-ejecución baseline por caso, matrices de modos, fallos, capturas reales
  de Anki, notas R2/R3 exportadas en JSON, auditoría léxica y multimedia.
- No se borraron resultados útiles para dejar limpio el árbol. Los scripts de
  captura temporal viven fuera del repo (`%TEMP%/kivara`).
- No se hizo commit a main, merge ni push.

## 3. Evidencia visual REAL de Anki Desktop y archivos adjuntos

**Capturas reales tomadas de la ventana Preview de Anki Desktop** (Windows,
perfil local, AnkiConnect v6 en 127.0.0.1:8765), sin responder tarjetas ni
alterar la programación. Todas en `docs/reports/anki-captures/`:

- R2 (8 tarjetas) claro y oscuro, anverso y reverso (32 archivos):
  `anki-r2-{ring,bank,run,talk,turn-off,piece-of-cake,id,wait}-{front,back}-{light,dark}.png`.
- R2 `ring` con definición y traducción reveladas por hover real:
  `anki-r2-ring-back-definition-revealed.png` ("A phone call."),
  `anki-r2-ring-back-translation-revealed.png` ("Llámame esta noche.").
- R3 (15 tarjetas, mazo aislado `Kivara QA R3`), anverso y reverso (30
  archivos): `anki-r3-{ring-llamada,ring-anillo,bank-orilla,bank-banco,run-dirigir,run-correr,talk-about,wait,turn-off-apagar,turn-off-desagradar,piece-of-cake,look-into,light-ligero,right-correcto,get-over}-{front,back}.png`.
  (Capturadas con Anki en tema oscuro, que era el tema activo; las R2 sí
  incluyen claro y oscuro.)
- Hojas de contacto de verificación (no evidencia primaria):
  `_sheet-light.jpg`, `_sheet-r3-backs.jpg`, `_sheet-r3-images.jpg`.
- Datos de campos: `docs/reports/anki-r2-notes.json` (8 notas, 18 campos) y
  `docs/reports/anki-r3-notes.json` (15 notas, 18 campos, exportadas de solo
  lectura). Auditoría de formatos: `docs/reports/anki-media-audit.json`.
- Observaciones R2: `docs/reports/r2-anki-visual-audit.md`. Resumen:
  ring MEANING mezclaba `llamada · llamar · sonar · anillo` y su imagen era un
  anillo de diamantes; bank imagen bolsa de dinero + etimología financiera;
  run imagen corredor + colocaciones/ejemplos de movimiento; talk definición
  "(transitive) To speak (a certain language)."; turn off imagen sin relación
  (mujer en ropa interior) y sin audio de palabra; wait sinónimo `time wasted`
  y ejemplos `to wait dinner` / `lay in wait`; piece of cake sin imagen.
- Distribución R2: 8/8 word/sentence/cloze/translation/bilingual/monolingual/
  source; 7/8 picture (falta piece of cake), word audio (falta turn off), 6/8
  phonetic, 7/8 frequency, 6/8 examples, 4/8 etymology, 2/8 synonyms, 1/8
  collocations, 0/8 sentence audio/antonyms/mnemonic.
- Limitación: las capturas son de Preview (no de un repaso calificado); no se
  calificó ninguna tarjeta. No se generaron imágenes por IA ni HTML
  reconstruido presentado como Anki.

## 4. Auditoría del evaluador (antes de tocar el resolver)

Detalle completo en `docs/reports/r3-evaluator-audit.md`. Hallazgos clave:

- Fórmulas originales: `matchesAny` es **subcadena normalizada** sin límites de
  palabra; `translationTop1` evalúa `entry.translation` con
  `contiene aceptable && !contiene incompatible`; `definitionCoherence` usa
  conceptos por subcadena e **ignora `definitionExpectation.acceptable`** en
  las 35 filas que lo tienen; definición vacía cuenta como fallo; `falsePositives`
  es solo "Top-1 no contiene ninguna cadena prohibida" en las 84 filas con lista
  negra (no es TP/FP/FN); `synonymsCoherence` compara sinónimos en inglés contra
  traducciones prohibidas en español (41/41 trivial); `hoverConsistency` solo
  comprueba existencia en diccionario con auto-pass de proper/abbreviation;
  `abstention` 0/0 porque las 200 filas son `keep-neutral`; POS solo en 95/200;
  MWE solo recall en 68/68 sin negativos; `failures` truncados a 40 por métrica.
- **135/200 filas** tienen `expectedDefinitionConcepts` en español (copia de
  `acceptableTranslations`) mientras `monolingual` es inglés: 131 fallan
  siempre y 4 pasan por subcadena accidental (`no` en `nonstandard`, `doctor`,
  `Netflix`, `serio` en `serious`).
- De los 65 casos con conceptos ingleses, 54 pasan y 11 fallan: 3 paráfrasis
  válidas no admitidas (`To be equal.`, `To stop functioning.`, `To lose
  consciousness.`), 2 falsos fallos por subcadena (`near` en `nearer`, `see` en
  `seem`), 1 remisión (`See also close to.`) y 5 acepciones incorrectas reales
  (look/watch/call/hold x2).
- **VIP no se ejecutó en el informe "full"**: `KIVARA_GOLDEN_VIP=1` usaba
  `DEFAULT_VIP` con `enabled: false`; por tanto ese informe es Standard con red.
- **Token distinto al hover**: el probe usaba `token.key` solo si tenía espacio;
  el hover pasa siempre `lookupToken={tok.key}` (formas irregulares/apócopes
  resolvían distinto).
- Corpus v1: 194 frases únicas; 6 repeticiones exactas de frase; acepciones
  repetidas dev/eval; el split eval (40) se observó durante R2 → no es holdout
  limpio. Métricas estructurales usan las mismas funciones que producción
  (coherencia interna, no precisión independiente). No existe F1/TP/FP/FN.

## 5. Clasificación de todos los fallos (A–P)

Datos individuales completos en `docs/reports/r3-failures.json`; tabla legible
en `docs/reports/r3-failures.md` (baseline live 2026-12-21, metodología
original).

- **Traducción Top-1: 73 fallos / 200** = **40 sin traducción** (C) + **33 con
  traducción disponible que falla Top-1**.
  - Categorías (un caso puede tener varias): C 40, A 19, B 14, P 24, J 7,
    H 7, M 4, L 2, I 2.
  - 40 sin traducción: 10 idioms, 1 phrasal (`call off`), 14 elisions
    (glosa con paréntesis y punto descartada por la guarda de puntuación;
    arreglado en R3), 3 irregular forms (`took`/`brought`/`taught`: probe
    resolvía forma superficial en vez de lema), 2 function words (`in`, `with`:
    `normalizeDefinition` borraba palabras <=3), 3 abbreviations, 4 proper
    nouns, `bank on`, `look` split/sdh.
- **Definición: 142 fallos / 200** (58 pasan; 2 menos que el informe R2 por
  variabilidad de red):
  - **131 filas** con expectativa en español = defecto del corpus/evaluador
    (P), con secundarios F (1 definición ausente) y J (14 glosas de
    forma/remisión).
  - **11 filas** con conceptos ingleses evaluables: 3 paráfrasis válidas no
    admitidas (B/P), 2 falsos fallos por subcadena (P), 1 remisión (D/J) y 5
    acepciones incorrectas reales (D) — detalle completo y solución general
    propuesta por caso en `r3-failures.json`.
- **Otros 2**: `examplesCoherence` (polysemy-32-call) y `lemmatization`
  (split-cue-07-look, key `look at` vs lemma `look`).
- No se asume que los fallos sean sinónimos válidos: cada caso está clasificado
  con motivo y solución general propuesta; los datos individuales están en el
  JSON para revisión externa. La revisión es del mismo agente, no humana.

## 6. Resultados por caso individual

- `docs/reports/golden-per-case-full-baseline.json`: 200 filas con ID, split,
  frase, prev/next cue, target, surface, lema/POS esperado y obtenido, sentido
  esperado/obtenido, traducción y definición esperadas/obtenidas, fuente
  ganadora, candidatos descartados, ranking (score/reasons/runnerUps),
  confianza, latencia y checks originales.
- `docs/reports/r3-failures.json`: 217 registros (73 traducción, 142 definición,
  2 otros) con categorías A–P, motivo, solución general y todos los campos.
- `docs/reports/r3-mode-*.json`: 200 filas por modo con `enrichment`,
  `evaluation.original`, `evaluation.revised`, `latencyMs`, `timings`.
- `docs/reports/r3-corpus-r3-bundled.json`: 119 filas del segundo corpus.
- Los datos son sintéticos (IDs de corpus); no contienen información personal.
  No se incluyen perfiles de navegador ni claves.

## 7. Comparación controlada de modos

Detalle y respuestas en `docs/reports/r3-modes-matrix.md`. Corpus v1 (200),
mismo resolvedToken que hover, `bypassCache: true`, `purpose: 'card'`:

| Modo | Cobertura | Top-1 orig | Top-1 rev | Precisión cond. | Definición rev (80 eval.) | p50/p95 ms |
|---|---|---|---|---|---|---|
| 1 Local básico | 177/200 88,5% | 112 56,0% | 109 54,5% | 109/177 61,6% | 34/80 42,5% | 0/0 |
| 2 Bundled sin VIP | 170/200 85,0% | 132 66,0% | 128 64,0% | 128/170 75,3% | 57/80 71,3% | 2/4 |
| 3 Bundled + WordNet | 170/200 85,0% | 132 66,0% | 128 64,0% | 128/170 75,3% | 57/80 71,3% | 2/4 |
| 4 Bundled + Yomitan | 170/200 85,0% | 132 66,0% | 128 64,0% | 128/170 75,3% | 57/80 71,3% | 2/4 |
| 5 Standard sin IA | 172/200 86,0% | 133 66,5% | 129 64,5% | 129/172 75,0% | 60/80 75,0% | 3001/4812 |
| 6 Standard + VIP | 193/200 96,5% | 138 69,0% | 133 66,5% | 133/193 68,9% | 40/80 50,0% | 3005/4830 |

Notas: Informal `express`? No: no se ejecutó modo 7 completo (solo 35 filas
tienen `nativeHint` artificial en v1; validado en unitarias y corpus R3); no se
ejecutó IA opcional (modo 9) por no haber proveedor configurado/autorizado; no
hay packs Yomitan instalados en Node (modo 4 falla IndexedDB y equivale a 2);
WordNet no aportó glosas nuevas ganadoras en v1.

**Respuestas Fase 4**: VIP mejora cobertura (+21: 193 vs 172) y Top-1
original (+5: 138 vs 133); Top-1 revisado +4 (133 vs 129); **empeora**
definición revisada (40 vs 60 de 80) por definiciones editoriales más largas;
las fuentes de red añaden variantes válidas no listadas
(`other_translation` 43→58); WordNet no aporta
mejora medible en v1; el bundle no desplaza fuentes mejores cuando existen
(Standard/VIP prefieren Longman/WordNet según sentido); el subtítulo nativo
humano ayuda cuando existe (unidades y R3) pero en la ruta de guardado real se
retiró por procedencia MT; conviene mantener todas las integraciones y no
eliminar ninguna por este corpus pequeño.

## 8. Antes / después en condiciones equivalentes

Mismo corpus v1, mismo evaluador (se conservan fórmula original y revisada):

| Métrica | Baseline R2 `full-all` | Baseline live R3 (metodología original) | Implementación R3 Standard (mismo modo que el "full" original) |
|---|---|---|---|
| Cobertura trad. | 160/200 80,0% | 160/200 80,0% | 172/200 86,0% |
| Top-1 (fórmula original) | 127/200 63,5% | 127/200 63,5% | 133/200 66,5% |
| Top-1 (revisada, palabra completa) | n/d | n/d | 129/200 64,5% |
| Definición (fórmula original) | 60/200 30,0% | 58/200 29,0% | 63/200 31,5% |
| Definición revisada (solo inglés evaluable) | n/d | n/d | 60/80 75,0% |
| Latencia p50 / p95 | 6058 / 10784 ms | 5790 / 10955 ms | 3001 / 4812 ms |
| Backfill ejemplos (p50) | ~6–8 s (observado) | ~6–8 s | 0,80 s (tope duro) |
| `falsePositives` | 84/84 100% | 84/84 100% | 84/84 100% |

Diferencias debidas a: (a) token resuelto como hover en el probe revisado,
(b) correcciones de evaluador (límites de palabra, conceptos ingleses), (c)
variabilidad de red (la baseline live difiere del informe comprometido en
definición/sinónimos/ejemplos). No se ajustaron umbrales para declarar éxito.

## 9. Correcciones semánticas implementadas

Mecanismos generales, no seis excepciones:

- **WSD por cláusula y proximidad** (`sense.ts`: `clauseAroundTarget`,
  `domainsNearTarget`): una señal de otra cláusula no gobierna el objetivo
  ("She wore a ring while making a phone call." → jewelry; "The bank manager
  walked along the river." → finance; "He runs a company that makes running
  shoes." → manage/motion según token; "He turned off the TV because the show
  turned him off." → device_switch); dominio más cercano gana; dominios
  estrechos (`NARROW_DOMAINS`: piggy_bank, arena, road_exit, disgust,
  weight_light, entitlement, phone_ring_sound, run_out, investigate, recover)
  contradicen aunque compartan dominio amplio.
- **Nuevos dominios**: piggy_bank, investigate, recover, color_shade, arena,
  timepiece, naming, physical_grasp, event; ajustes en finance (`bancaria`),
  water_edge (evita "me río" de reír), illumination (`claro`, shines, room is
  light), weight_light (sin "portable"), motion (`runs every morning`, sin
  "he is running" genérico), sports_event (sin bare "match"), manage
  (campaign/election/own business).
- **`ResolvedSense` con POS y alternativas**: separa traducciones compatibles
  de alternativas; no vacía el campo principal si solo un POS dudoso rechazó
  todas las glosas (under the weather, etc.).
- **Definiciones**: regla `about`-frame ("talk about" → discuss/conversation;
  penaliza "give a speech" y "a certain language"); penaliza remisiones
  `See also`; concisión (penaliza definiciones >120 y hedges lexicográficos);
  split por frases además de `;`; `surface-form` para formas flexivas
  (`made`→`hizo`) y bonus de pasado finito; corrección de `talk` en el bundle
  ("To speak about something or have a conversation; to speak (a certain
  language).").
- **Separación del campo principal**: `mergeFields` publica en `entry.bilingual`
  solo `compatibleTranslations` cuando hay evidencia; las alternativas quedan en
  `vip.sense.alternativeTranslations` y el popover las muestra como "Otros
  significados"; `capture-orchestrator` filtra alternativas y no concatena
  `alternativeTranslations` en `bilingual`.
- **Ejemplos**: filtro por dominio en texto y traducción (conflicto gana),
  coherencia de POS oración/ejemplo, rechazo de fragmentos `to <token>`,
  rechazo de reducciones relativas/paráfrasis como sinónimos (`time wasted`),
  stopwords adicionales; `exampleBelongsToContext` por cláusula.
- **Imagen/etimología**: pasada contextual tras `ResolvedSense` que rechaza
  metadatos de otro dominio y exige evidencia positiva para polisemia/frases;
  `phraseKind` (phrasal vs idiom); puerta de etimología por dominio (bank
  river no publica etimología de moneychanger); degradación honesta a vacío.
- **Diccionario/normalización**: conserva glosas cortas (`con`, `en`, `no`),
  quita etiquetas entre paréntesis antes de la guarda de puntuación, corrige
  `talk` y entradas previas.
- **`nativeHint` con procedencia**: `nativeHintKind: 'native-track' |
  'machine-translation'` en tipos, stream, resolve-word, orquestador, UI;
  una traducción automática no se usa como evidencia; `capture-orchestrator` ya
  no pasa `request.sentenceTranslation` como `nativeHint`; el popover pasa
  `native-track` solo si la línea viene de pista nativa y `machine-translation`
  si es MT.
- **Rendimiento**: presupuesto duro por fuente (AbortController + race),
  backfill de ejemplos limitado a 4 y 800 ms, `skipExampleBackfill` para
  offline, timings por etapa y `cached`, clave de caché v6 con `nativeHintKind`.
- No se añadieron dependencias pesadas ni mocks en producción.

## 10. Evidencia RED/GREEN (TDD)

- **RED documentado antes de los cambios**:
  - `docs/reports/golden-per-case-full-baseline.json` (200 filas, 73 Top-1,
    142 definición, 2 otros) y `docs/reports/golden-benchmark-*.json`
    originales.
  - Capturas reales R2 (`anki-r2-*.png`) y notas R2: MEANING mezclado,
    imagen de anillo en ring, bolsa de dinero en bank, corredor en run,
    definición "(transitive) To speak (a certain language)." en talk, etc.
  - Pruebas nuevas escritas antes de implementar el bloque general de
    look/watch/call/hold/close (fallaron 5/5 y luego pasaron) y bloque R3
    (`tests/unit/r3-semantic-coherence.test.ts`, 21 pruebas; antes de los
    últimos ajustes fallaron ring/bank/run/turn off image tests, talk/watch/
    call/hold/close, etc.).
- **GREEN**:
  - `tests/unit/r3-semantic-coherence.test.ts`: 21/21 (dominios por cláusula,
  proximidad, negación, nativeHint MT vs humano, separación bilingual, ring
  timbre vs llamada, bank río, run empresa, wait verbal, talk about, piece of
  cake, images ring/bank/run/turn off, look/watch/call/hold, close).
  - `tests/unit/r3-regression-fixes.test.ts`: 10/10 (glosas cortas,
  paréntesis, ejemplo nominal wait, conflicto en traducción run, fragmento
  infinitivo, `time wasted`, `See also`, talk about, piece of cake corto,
  fallback POS de under the weather).
  - Suites existentes de coherencia/pos-gate/bilingual/card-gloss/
  normalize/orchestrator: todas verdes (113 pruebas semánticas + 140 en el
  bloque orchestrator/merge).
- Transparencia: en los primeros bloques (talk/wait/bank/run/ring) la
  evidencia RED fueron el baseline live y las capturas R2; los tests se
  añadieron al implementar/cerrar cada bloque. Para watch/look/call/hold y
  varias reglas de R3 hubo test primero (fallo observado) y luego GREEN.
- Nota: el primer intento de captura R2 con selección heredada produjo nombres
  cruzados; se detectó y se rehízo el lote con `guiSelectCard` explícito y
  verificación por hoja de contacto.

## 11. Arquitectura de `ResolvedSense`

`ResolvedSense` (`src/shared/types.ts`, `src/background/enrichment/sense.ts`,
`vip.sense`) distingue explícitamente:

- `lexicalUnit`: unidad léxica canónica (lema o expresión: `turn off`,
  `piece of cake`).
- `lemma` y `surface`: lema del diccionario y forma superficial encontrada
  (`runs`, `talkin'`).
- `pos`: POS inferido por contexto (`sentencePosHint`).
- `senseId`: `token::domain1+domain2` cuando hay dominios (o `undefined`).
- `contextualGloss` / `contextualDefinition`: glosa y definición ganadoras.
- `compatibleTranslations`: lista principal que consume `bilingual`,
  la etiqueta de sentido y el popover.
- `alternativeTranslations`: otros sentidos, nunca mezclados en el campo
  principal; visibles como "Otros significados" en el popover.
- `confidence`: `high` solo si glosa y definición coinciden con evidencia;
  `medium` si una coincide o hay pista humana; `low` si no.
- `evidence`: `{source: 'sentence'|'nativeHint'|'pos', signal, detail?}`; la
  evidencia de `nativeHint` solo se registra si no es `machine-translation`.

Flujo: `mergeFields` calcula dominios (cláusula/proximidad + hint humano),
rankea definiciones y glosas con las mismas señales, construye `ResolvedSense`
y decide `entry.translation`, `entry.bilingual` (solo compatibles si hay
evidencia), `monolingual` (degradado si contradice), ejemplos, sinónimos,
colocaciones, imagen y etimología. `capture-orchestrator` consume
`resolvedSense.contextualDefinition`, `compatibleTranslations` y deja
`alternativeTranslations` fuera del Anki principal. `WordPopover` muestra la
misma decisión. La clave de caché incluye token, frase, nativeHint,
nativeHintKind, propósito, tier, firma de fuentes e idiomas: no reutiliza un
sentido entre contextos distintos.

## 12. Calidad lingüística de las tarjetas R3 (reales, ruta UI)

Creadas con la ruta real completa en Playwright Chromium: fixture de video
local + overlay de la extensión construida → hover → WordPopover → clic
Guardar (o shortcut de guardado + "Crear tarjeta para este significado" para
la segunda acepción) → SW `CREATE_CARD` → `createCardFromRequest` →
AnkiConnect v6 real en `127.0.0.1:8765` → mazo aislado `Kivara QA R3`.
No es una llamada directa al orquestador; es la interacción UI completa en
Chromium de Playwright (no Chrome de escritorio real ni Netflix).

| Palabra/oración | Traducción frase | Bilingual (principal) | Definición | Sentido | Observaciones |
|---|---|---|---|---|---|
| ring — Give me a ring tonight. | Llámame esta noche. | llamada | A phone call. | llamada | correcto; sin anillo/sonar |
| ring — She wore a gold ring. | Llevaba un anillo de oro. | anillo | jewelry consisting of a circlet of precious metal (often set with jewels) worn on the finger | anillo | correcto; sin. band; definición WordNet algo larga |
| bank — Meet me by the river bank. | Nos vemos en la orilla del río. | orilla | The land alongside a river or lake. | orilla | correcto; sin `banco` |
| bank — She works at a bank. | Ella trabaja en un banco. | banco | a financial institution that accepts deposits and channels the money into lending activities | banco | correcto; sinónimos técnicos (`banking concern`, `depository financial institution`); sin ejemplos |
| run — She runs the company. | Ella dirige la empresa. | dirigir · gestionar · administrar | To manage or control. | dirigir | correcto; sin correr/funcionar |
| run — He runs every morning. | Él corre todas las mañanas. | correr | To move quickly on foot. | correr | correcto; **sinónimos `flow, feed, course` de otra aceición (defecto residual)**; 1 ejemplo |
| talk — What are you talkin' about? | ¿De qué estás hablando? | hablar · conversar | To speak about something or have a conversation. | hablar | correcto; ejemplos incluyen `talk about greedy` (coloquial) |
| wait — Wait 'til tomorrow. | Espera hasta mañana. | esperar | To delay movement or action until some event or time. | esperar | correcto; sinónimos hold off/hold back; un ejemplo `instant replay caused too long a delay` no es wait |
| turn off — Can you turn it off? | ¿Puedes apagarlo? | apagar | To switch off a device. | apagar | correcto; sinónimos cut/switch off/turn out |
| turn off — His attitude really turns me off. | Su actitud realmente me desagrada. | desagradar | To repel or disgust. | desagradar | correcto |
| piece of cake — The exam was a piece of cake. | El examen fue pan comido. | pan comido | any undertaking that is easy to do | pan-comido | correcto; definición breve aunque WordNet; sinónimos idiomáticos |
| look into — We are looking into it now. | Lo estamos investigando ahora. | investigar | investigate scientifically | investigar | correcto pero definición WordNet `investigate scientifically` poco natural |
| light — This suitcase is surprisingly light. | Esta maleta es sorprendentemente ligera. | ligero | Not heavy. | ligero | correcto; sin ejemplos |
| right — That is the right answer. | Esa es la respuesta correcta. | bien · correcto | Correct or true. | bien | correcto; `bien` primero pero `correcto` incluido |
| get over — It took months to get over the illness. | Tardó meses en recuperarse de la enfermedad. | superar | To recover from something. | superar | correcto |

Distribución de campos R3 (15 notas, 18 campos): word/sentence/cloze/
translation/bilingual/monolingual/picture/source 15/15; examples 13/15;
phonetic 10/15; frequency 10/15; synonyms 7/15; collocations 1/15; antonyms
1/15; **word audio 0/15; sentence audio 0/15** (en el contexto E2E no se
concedieron permisos de fuentes de audio opcionales y no había captura de
audio activa; el toast lo declaró). Dibujos: 15/15 `<img>` con **frame
capturado del video de fixture** (gradiente sintético con texto `frame N`),
no imagen de proveedor; es el "frame real de escena" del fixture de prueba
(no un fotograma de Netflix). Hover vs nota: misma decisión de sentido
(la tarjeta se construyó desde el mismo `ResolvedSense`; la spec R3 compara
glosa contextual y campos). Se guardaron 15 capturas reales R3 de Preview
(sección 3).

Ruta exacta ejecutada: `tests/e2e/r3-deck.spec.ts` (con `KIVARA_R3_REAL_ANKI=1`
y build `KIVARA_E2E=1`), usando el fixture `player-dual.html` servido como
YouTube local y `timedtext` json3 por objetivo; cada objetivo abre una página
nueva; el segundo sentido de un lema ya guardado usa el shortcut real
`Alt+Shift+S` → toast "ya está en tu mazo" → botón "Crear tarjeta para este
significado" → `forceNewSense` → `addNote`. Se verificó que `Kivara QA` (8
notas) y `Kivara QA R2` (8 notas) permanecieron intactos; solo se creó/limpió
`Kivara QA R3` (mazo aislado de la ronda).

## 13. Auditoría de imagen y audio

Detalle en `docs/reports/r2-multimedia-audit.md`; R3 en sección 12.

- **R2 imágenes** (7/7 JPEG válidos por bytes, inspección visual real):
  - ring → anillo de diamantes = **NO coincide** con llamada; contradice
    `A phone call.`.
  - bank → bolsa `BANK` con dólares = **NO** coincide con orilla; contradice
    definición/glosa y etimología financiera.
  - run → corredor en pista = **NO** coincide con dirigir empresa.
  - talk → escenario TED = genérica, no contradictoria.
  - turn off → mujer en ropa interior = **sin relación semántica**.
  - id → mujer mostrando tarjeta ID = coincide.
  - wait → persona apoyada en pared (B/N) = ilustrativa genérica, no
    contradictoria; no es frame de escena.
  - piece of cake → sin imagen (ausencia segura).
  - Las imágenes R2 son de proveedor de enriquecimiento (`kivara_*_img_*`);
    no son fotogramas reales de la escena.
- **R2 audio**: 7/7 MP3 de palabra válidos; duración 0.46–1.18 s (ffprobe);
  bitrate 64–193 kbps; 0 audios de oración. No se pudo verificar acústicamente
  la pronunciación (sin STT/escucha humana); se dejan los archivos como
  artefacto QA. La nota no registra el proveedor exacto del audio (carencia
  de procedencia). No se eludió DRM ni se tocaron mecanismos de Widevine.
- **R3**: 15/15 imágenes son frames capturados del video de fixture
  (gradiente + `frame N`), categoría "frame real de escena" del fixture
  sintético, sin imágenes de diccionario; 0/15 audios de palabra/oración por
  permisos/entorno del navegador de prueba.
- **Cobertura de código**: pasada contextual de imagen (rechaza dominio en
  conflicto; exige evidencia positiva para polisemia/frases; idiom vs phrasal;
  degradación a vacío) y puerta de etimología por dominio, con pruebas unitarias
  ring/bank/run/turn off.
- Limitación: no se pudo verificar visualmente el contenido de las imágenes
  de proveedor nuevas de R3 (no se usaron; se usó el frame del fixture) ni
  escuchar audio; se requiere revisión humana con los archivos reales.

## 14. Rendimiento por fases

Detalle en `docs/reports/r3-performance.md`. Medido con instrumentación real
(`EnrichmentTimings`):

- Local: tokenize 6,8 ms + lookup 0,08 ms + POS/cloze 1,97 ms (~8 ms);
  modo local 200 casos p50 0 / p95 0 ms; bundled offline p50 2 / p95 4 ms.
- Contextual merge: p50 10 / p95 33 ms (VIP; Standard 4/14). Fan-out
  Standard/VIP: p50 2194 / p95 4016 ms (tope duro por fuente 4 s; antes había
  fuentes de 8 s). Backfill de ejemplos: p50 804 / p95 814 ms (antes 6–8 s;
  ahora tope 800 ms).
- Total Standard/VIP frío: p50 ~3,0 s (3001/3005) / p95 ~4,83 s (4812/4830)
  (frío, sin caché). Caliente
  misma clave: 0 ms (`cached: true`). `purpose: 'popover'` usa timeout 2,5 s y
  omite imágenes; el probe usa `card` (camino guardado).
- Etapas UI/guardado: primer render local <10 ms (objetivo <100 ms sí);
  primera traducción local 2 ms (<300 ms sí); toast "Guardando" inmediato
  (<100 ms sí); confirmación real de Anki tras `addNote` ~6–12 s en R3 (15
  tarjetas); resolución online contextual <1500 ms **NO cumplida** (p50 ~3,0 s
  / p95 ~4,83 s por fan-out completo; se reporta sin maquillar).
- Fuentes más lentas (p95, VIP final): tatoeba 3012 ms; wiktionaryHtml 2546 ms;
  pons 2482 ms; oxfordLearners 1708 ms; babla 1689 ms; wordHippo 1189 ms;
  dictCc 969 ms. Rápidas: bundled 7 ms, wordnet 6 ms, freeDictionary 362 ms.
- Riesgos de caché: clave incluye contexto/procedencia (no reutiliza `ring`
  telefónico en `ring` anillo); no hay cancelación de fuentes en vuelo al
  cerrar el popover (pendiente); no hay dependencia de VIP para la primera
  respuesta local.

## 15. Benchmark del corpus original (v1) — métricas con criterios

Criterio común: las métricas de traducción/definición usan denominador 200
(casos sin traducción cuentan como fallo Top-1); no hay F1 ni TP/FP/FN
semánticos; se reportan numerador/denominador/cobertura/faltantes/no
evaluables. Original intacto: offline 200/200 estructural (lema 199/200),
full 127/200 Top-1, 160/200 cobertura, 60/200 def, 84/84 "falsePositives",
p50 6058/p95 10784 ms. Live baseline: 127/200, 160/200, 58/200, 187/188
ejemplos, p50 5790/p95 10955.

| Métrica (v1, 200) | Numerador/denominador | Cobertura | Criterio | Faltantes/no evaluables |
|---|---|---|---|---|
| translationCoverage | 160/200 (80,0%) baseline; 172/200 (86,0%) R3 Standard | 200 casos | `entry.translation` no vacío y ≠ `—` | 40 / 28 |
| translationTop1 original | 127/200 (63,5%) baseline; 133/200 (66,5%) R3 Std | 200 casos | contiene aceptable y no prohibida (subcadena) | 40 missing / 28 missing |
| translationTop1 revisada | 129/200 (64,5%) R3 Std | 200 casos | palabra completa; accepted 129, other 43, missing 28, wrong_sense 0 | 28 missing; 43 ambiguos/otras |
| conditional precision (rev.) | 129/172 = 75,0% R3 Std; 128/170 = 75,3% bundled | casos con traducción | accepted / (accepted+wrong+other) | missing excluidos |
| definitionCoherence original | 60/200 (30,0%) informe R2; 58/200 live; 63/200 R3 Std | 200 casos | conceptos subcadena (original) | 135 filas imposibles (español), 4 passes accidentales, 11 fallos ingleses |
| definitionCoherence revisada | 60/80 (75,0%) R3 Std; 57/80 bundled; 40/80 VIP | 80 filas evaluables | conceptos ingleses por palabra completa, sin prohibidos | 120 no evaluables (v1); 0 missing Std |
| falsePositives | 84/84 (100%) | 84 filas con lista negra | Top-1 no contiene cadena prohibida | 116 no evaluables; no es precisión |
| synonymsCoherence | 41/41 R2; 40/40 live | 41/40 filas con sinónimos | original: inglés vs español (trivial) | revisada: no se puntúa (idioma cruzado) |
| examplesCoherence | 188/189 R2; 187/188 live | 189/188 filas con ejemplos | ningún ejemplo contiene conceptos prohibidos | 11/12 sin ejemplos |
| POS | 95/95 | 95/200 (47,5%) | `sentencePosHint === expectedPos` | 105 sin POS esperado |
| MWE | 68/68 | 68 casos MWE | recall (kind mwe / key con espacio / phrasal) | sin negativos: precisión no medida |
| separablePhrasal | 22/22 | 22 casos | `mweKind=phrasal` y key = resolvedPhrase | — |
| cloze / tokenization / offsets | 200/200 | 200 | funciones de producción | coherencia interna |
| hoverConsistency | 200/200 | 200 | diccionario existe + auto-pass proper/abbrev | no prueba UI real |
| abstention | 0/0 | 0 | `abstain` | todos `keep-neutral` |
| Latencia | p50 5790 / p95 10955 live; 3001/4812 R3 Std | 200 muestras únicas | `performance.now()` alrededor de runEnrichment, `bypassCache` | timeouts 15/30 s |

## 16. Benchmark adicional (corpus R3, 119 casos)

- `tests/golden/independent-corpus-r3.json`, generado por
  `scripts/build-r3-independent-corpus.mjs`: 119 casos **sintéticos**, CC0,
  95 dev / 24 eval, 7 tipos (everyday-dialogue 24, polysemy-unseen 25,
  idioms-phrasal 20, informal-contractions 20, conflicting-signals 10,
  repeated-lemma 10, register-variation 10). Provenance
  `synthetic-constructed-r3`; no son diálogos reales de películas/series ni se
  atribuyen a obras; revisión `same-agent-annotated`, humana independiente
  **pendiente**; no representativo de todo el inglés. Se conserva v1 intacto.
- Estructural (bundled): tokenization 119/119, offsets 119/119, lemma 117/119
  (98,3%), POS 68/79 (86,1%; 40 sin POS esperado), hover dictionary 112/119
  (94,1%), cloze 119/119, MWE 21/21.
- Bundled (offline real, p50 2 / p95 4 ms): cobertura 99/119 (83,2%),
  Top-1 revisada 58/119 (48,7%), precisión condicional 58/99 = 58,6%,
  definición 52/119 (43,7%), clases: accepted 58, other 31, missing 20,
  wrong_sense 10. Fallos típicos: `spring`→`Manantial` (bundled sin contexto),
  `fine`/`match`/`train`/`booked`/`parked` con aceición equivocada, formas
  flexivas sin glosa.
- Standard con red (p50 3004 / p95 4821 ms): cobertura 108/119 (90,8%),
  Top-1 original 64/119 (53,8%), Top-1 revisada 63/119 (52,9%), precisión
  condicional 63/108 = 58,3%, definición revisada 58/119 (48,7%; coherent 58,
  wrong_or_unmatched 47, wrong_sense 13, missing 1), clases translated:
  accepted 63, other 35, wrong_sense 10, missing 11. No se ejecutó VIP ni IA
  sobre el corpus R3.
- **Advertencia de independencia**: los resultados del corpus R3 se
  observaron y a partir de ellos se añadieron dos cues generales
  (`match`/sports_event, `own business`/manage y expansión de glosa de
  `hold`), por lo que este conjunto **ya no es un holdout limpio**; se reporta
  como segundo conjunto de evaluación R3 y se recomienda construir un tercer
  conjunto reservado para la próxima validación. No se presenta como
  independiente intacto.

## 17. Estado de cada puerta (gates)

1. **Unitarias (Vitest)**: `pnpm test` → 362 archivos / **2901 pruebas
   pasan**, 0 fallos (incluye 31 pruebas nuevas R3 + 3 suites semánticas).
2. **Integración real AnkiConnect v6 / Anki Desktop**: sí — 15 notas R3
   creadas por ruta UI real contra `127.0.0.1:8765`, `notesInfo`,
   `retrieveMediaFile` y capturas reales de Preview; `Kivara QA`/`R2`
   intactos.
3. **Playwright Chromium (extensión construida)**:
   - `pnpm test:e2e:audio` → **4/4 pasan** (audio capture worklet/
     script-processor, wasm offscreen, AudioWorklet por defecto).
   - Suite E2E completa con build `KIVARA_E2E=1`: 118 tests → **114 ok**,
     3 fallos (`safezone.spec.ts`: la edición del fixture `player-dual.html`
     por Python había dejado CRLF y rompía el `replace` del fixture; se
     normalizó a LF y se re-ejecutó `safezone.spec.ts`: **3/3 pasan**), 1
     skip (`r3-deck.spec.ts` opt-in real Anki). No se re-ejecutó la suite
     completa tras normalizar LF; el cambio fue solo saltos de línea del
     fixture. Además, el build E2E usado en esa pasada es anterior a los
     últimos 4 ajustes de léxico/fallback (manage `own business`,
     sports_event sin `match` aislado, glosa de hold/match, fallback POS de
     under the weather), cubiertos por la suite unitaria (2901 pruebas) pero
     no por una segunda pasada E2E completa.
   - `tests/e2e/r3-deck.spec.ts` con `KIVARA_R3_REAL_ANKI=1` → **1/1 pasa**
     (6,5 min, 15 tarjetas reales).
   - `looking-into-save.spec.ts` y `reused-note.spec.ts`: incluidos en la
     suite completa y en verde.
4. **Chrome de escritorio real**: **NO validado** en esta sesión; solo
   Playwright Chromium. No se afirma que Chrome real esté cubierto.
5. **Anki Desktop visual**: sí, capturas reales R2 (claro/oscuro/revelado) y
   R3 (oscuro) tomadas de Preview sin calificar.
6. **CI remoto**: **NO ejecutado** (sin push ni merge; no se afirma que CI
   haya pasado).
- Otras puertas: `pnpm typecheck` OK; ESLint estricto
  `--max-warnings=0` OK; `pnpm lint` OK; `pnpm knip` exit 0 (avisa de tipos
  exportados no usados preexistentes y 1 hint de configuración tailwindcss);
  `pnpm build` OK; `dist-artifacts.test.ts` 15/15 OK; line endings 862
  archivos rastreados LF + nuevos normalizados LF.
- Verificaciones específicas incluidas en unitarias/E2E: save rápido durante
  enriquecimiento (`looking-into-save`), reutilización de nota
  (`reused-note`), duplicados, cambio rápido de palabra, caché contextual
  (clave con contexto), fallos parciales de proveedor/offline (tests de
  orquestador), modelos Anki personalizados y campos extra
  (`anki-model-customization`), otros idiomas, presupuestos de bundle
  (`dist-artifacts`), ausencia de herramientas E2E en producción
  (`dist-artifacts`).

## 18. Limitaciones

- Corpus v1: sintético, autoría del mismo agente, 135 filas con definición no
  evaluable, listas de aceptables estrechas, split eval contaminado por
  desarrollo; no es evaluación independiente ni representativa del inglés.
- Corpus R3: sintético, no diálogo real, revisión humana pendiente, observado
  antes de dos ajustes generales → no holdout limpio; solo se ejecutó bundled
  (falta Standard/VIP/IA sobre él).
- Evaluador revisado: sigue siendo por palabras clave; no hay juez semántico,
  ni TP/FP/FN, ni F1; los conceptos y listas negras son heurísticos.
- WSD: léxico finito (~40 dominios), sin dependencias sintácticas profundas ni
  modelos pesados; ambigüedad con múltiples ocurrencias del mismo token en una
  frase no se resuelve por posición (se usa primera aparición) — hallazgo en
  "I saw a saw..."; "She thought it was a strange thought."
- Semántica residual en R3: `run` mañana aún publica sinónimos de otra
  aceición (`flow, feed, course`); `look into` definición WordNet
  "investigate scientifically"; `piece of cake` definición WordNet "any
  undertaking..."; `talk`/`wait` algún ejemplo coloquial/no representativo;
  `bank` financiero sin ejemplos; definiciones a veces largas.
- Multimedia: no se verificó acústicamente audio (sin STT/escucha); R3 sin
  audios de palabra/oración por permisos/entorno; imágenes R3 son frames del
  fixture sintético (no contenido semántico); imágenes R2 de proveedor eran de
  otra aceición en 4/8; proveedor exacto de audio no consta en la nota.
- Rendimiento: resolución online p50 ~3,0 s / p95 ~4,83 s (objetivo <1500 ms no cumplido);
  sin cancelación de fuentes en vuelo al cerrar popover; caché IndexedDB no
  ejercitada en Node; sin medición separada de captura audiovisual/persistencia
  de medios en etapa 11-13.
- Entorno: no Chrome real, no Netflix/Cadmium en vivo, no CI remoto, no IA
  configurada, sin packs Yomitan instalados, no se pudo comprobar `nativeHint`
  humano en ruta de guardado (se retiró por procedencia MT); no se tocó DRM.
- Las capturas R3 son de tema oscuro (no claro) y del mazo aislado R3; el
  `Kivara QA` clásico y R2 no se modificaron.

## 19. Riesgos

- **Riesgo semántico**: las reglas de dominio/proximidad pueden producir falsos
  positivos o dejar pasar aceiciones no cubiertas (demostrado en corpus R3
  bundled: 10 wrong_sense/119). El léxico bilingüe debe auditarse con datos
  reales y revisión humana antes de confiar en él como WSD general.
- **Riesgo de regresión**: cambios en `mergeFields`/`ResolvedSense` alteran
  ranking de glosas/definiciones; las suites pasan (2901 tests) pero el
  evaluador v1 no mide semántica fina y Standard/VIP se ejecutaron con
  variabilidad de red. Requiere revisión de diff y pruebas en Chrome real.
- **Pérdida de señal nativa en guardado**: al retirar `request.sentenceTranslation`
  como `nativeHint` se evita evidencia circular MT, pero si el usuario tenía
  una pista nativa humana real en pantalla, el guardado no la aprovecha; se
  recomienda propagar `nativeHintKind` desde el request de guardado en una
  próxima iteración.
- **Procedencia de audio/imagen**: falta registrar el proveedor de audio en la
  nota; las imágenes de proveedor en R2 contradecían el sentido y aunque R3 las
  filtra, cualquier regla de dominio puede fallar con metadatos pobres.
- **Rendimiento**: fan-out de ~4 s y sin cancelación de peticiones obsoletas
  puede desperdiciar cuota/red y dar respuestas tardías al mover el cursor
  (mitigado porque el stream ignora emisiones tras `cancelled`, no aborta).
- **Evaluador**: usar las métricas originales como "calidad" induce a error
  (definición 30% por defecto del corpus; `falsePositives` no es FP). Cualquier
  comparación externa debe leer `r3-evaluator-audit.md` y la metodología
  revisada.
- **Privacidad**: las notas exportadas y capturas son QA sintéticas; los JSON
  no llevan credenciales. No se han incluido perfiles de navegador ni datos de
  usuario; los IDs de nota son locales de la colección de prueba.
- **Estado del repo**: cambios en commit local sobre la rama, sin merge ni push;
  no se ha hecho validación CI remota.

## 20. Recomendación de merge / no merge

**NO merge a `main` todavía.** La ronda mejora de forma verificable:
separación de significados en `bilingual`, `ResolvedSense` con evidencia y
procedencia, fixes de los seis casos R2 con pruebas, filtros de imagen/
etimología/ejemplos, instrumentación y optimización de backfill, corpus R3,
evidencia visual real R2/R3 y 2901 tests verdes. Pero persisten motivos
suficientes para no aprobar merge: (1) el corpus v1 y el R3 no son holdouts
humanos independientes y el R3 se contaminó con dos ajustes generales; (2)
quedan defectos semánticos visibles en tarjetas R3 (sinónimos de `run`,
definiciones WordNet largas/raras, ejemplos no representativos); (3) no hay
validación en Chrome real, CI remoto, ni verificación acústica de audio; (4)
el rendimiento online no cumple el objetivo <1500 ms y falta cancelación de
fuentes; (5) la suite E2E completa no se re-ejecutó de una sola pasada tras
normalizar LF (aunque el fallo fue solo del fixture y se re-verificó
`safezone` 3/3). Recomendación: revisión humana del diff y de las capturas R2/
R3, construir un holdout limpio nuevo, corregir los defectos lingüísticos
residuales listados, ejecutar E2E completo único + Chrome real + CI, y solo
entonces considerar merge (sin push/merge en esta ronda).

## 21. Paquete de evidencia para revisión independiente

Todo en `docs/reports/`; inventario y mínimos a compartir en
`r3-review-package.md`:

- Auditoría: `r3-evaluator-audit.md`, `r3-failures.json`, `r3-failures.md`,
  `r3-modes-matrix.md`, `r3-performance.md`, `r3-git-state.md`.
- Benchmarks: `golden-benchmark-{offline,full}-all.json` (originales R2),
  `golden-per-case-full-baseline.json`, `r3-mode-{local,bundled,bundled-wordnet,bundled-yomitan,standard,vip}-all.json`,
  `r3-corpus-r3-bundled.json`, `r3-corpus-r3-standard.json`,
  `r3-final-report.md`.
- Corpus/scripts: `tests/golden/subtitles-corpus.json`,
  `tests/golden/independent-corpus-r3.json`,
  `scripts/build-golden-corpus.ts`, `scripts/build-r3-independent-corpus.mjs`,
  `scripts/audit-en-lexicon.ts`, `docs/reports/lexicon-audit.json`,
  `tests/probes/{golden-benchmark,golden-per-case,r3-modes}.probe.ts`.
- Anki/visual: `anki-r2-notes.json`, `anki-r3-notes.json`,
  `anki-media-audit.json`, `r2-anki-visual-audit.md`,
  `r2-multimedia-audit.md`, `docs/reports/anki-captures/` (capturas reales
  R2 claro/oscuro/revelado + R3 + hojas de contacto).
- Código: `git diff 9297988` (18 archivos modificados + nuevos tests/docs),
  `tests/unit/r3-semantic-coherence.test.ts`,
  `tests/unit/r3-regression-fixes.test.ts`, `tests/e2e/r3-deck.spec.ts`,
  `tests/e2e/r3-deck-seed.mjs`, fixture `tests/e2e/fixtures/player-dual.html`.
- Resultados de puertas: 2901 unitarias verdes, typecheck/lint/knip/build/
  dist-artifacts/line-endings verdes, E2E 114/118 + 3 safezone re-verdes +
  1 skip opt-in, E2E audio 4/4, integración Anki real y capturas reales;
  Chrome real y CI remoto no ejecutados (declarado).
- No contiene secretos, credenciales, API keys, colecciones privadas, perfiles
  de navegador ni datos personales. Si no se puede compartir el árbol completo,
  los archivos mínimos son los listados en `r3-review-package.md` §8.
