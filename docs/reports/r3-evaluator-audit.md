# Ronda 3 — Auditoría del evaluador del golden corpus

Alcance auditado antes de tocar el resolver: `scripts/build-golden-corpus.ts`,
`tests/golden/subtitles-corpus.json`, `tests/probes/golden-benchmark.probe.ts`,
`scripts/audit-en-lexicon.ts`, `docs/reports/golden-benchmark-offline-all.json`,
`docs/reports/golden-benchmark-full-all.json` y una re-ejecución completa del
mismo probe antes de los cambios de Ronda 3
(`docs/reports/golden-per-case-full-baseline.json`, 2026-12-21T03:57Z).

## 1. Fórmulas exactas del probe original

- `normalize(t)`: minúsculas → NFD → quita diacríticos → todo lo que no sea
  `[a-z0-9]` pasa a espacio → colapsa espacios.
- `matchesAny(text, needles)`: `normalize(text).includes(normalize(needle))`
  para algún needle no vacío. **Es subcadena, no palabra completa**: `see`
  coincide con `seem`, `near` con `nearer`, `no` con `nonstandard`.
- `findToken(sentence, item)`: busca el primer token no-punct cuyo `text`
  coincida exactamente con `item.surface`; si no, el primero que empiece por
  la primera palabra de `surface`.
- Buckets (cada uno con `passed`, `evaluable`, `percent = round(pass/n*1000)/10`):
  - `tokenization`: `Boolean(findToken(...))` (200/200).
  - `offsets`: pasa si `surface` contiene espacio, o es separable-phrasal, o
    `surface === token.text`, o `surface` contiene `token.text`, o
    `indexOf(token.text) === offsets.start` (muy permisivo; 200/200).
  - `lemmatization`: `token.key === lemma`, `token.lemma === lemma`,
    `surface === lemma`, o para contractions `lemma.includes(lema)` /
    `lema.includes(lemma)`, o para frases `key === resolvedPhrase` o solo la
    primera palabra de key == primera de lemma.
  - `pos`: solo si `item.expectedPos` existe (95/200 casos); compara
    `sentencePosHint(token.key ?? token, sentence)` con `expectedPos`.
  - `mwe`: solo en 68 casos MWE-positivos; pasa si `kind === 'mwe'`, o
    `key.includes(' ')`, o separable con `mweKind === 'phrasal'`. No hay
    casos negativos → solo recall.
  - `separablePhrasal`: 22 casos; `mweKind === 'phrasal'` y key igual a
    `resolvedPhrase`.
  - `cloze`: `buildClozeHtml(...) === item.expectedCloze` (200/200).
  - `hoverConsistency`: `Boolean(lookupDictionary(token.key ?? item.token))`
    o tipo proper-noun/abbreviation (auto-pass). No abre la UI.
  - `translationCoverage`: `entry.translation` no vacío y distinto de `—`.
  - `translationTop1`: `hasTranslation && matchesAny(entry.translation,
    acceptableTranslations) && !matchesAny(entry.translation,
    incompatibleTranslations)`. Es el campo primario `entry.translation`, no
    "cualquier posición" de la lista bilingüe; usa subcadena.
  - `definitionCoherence`: si hay `definitionExpectation` o
    `expectedDefinitionConcepts.length > 0`:
    `(concepts.length === 0 || matchesAny(entry.monolingual, concepts)) &&
    !matchesAny(entry.monolingual, incompatibleDefinitionConcepts) &&
    (!definitionExpectation || !matchesAny(entry.monolingual,
    [definitionExpectation.incompatible]))`.
    **`definitionExpectation.acceptable` nunca se usa** (35 filas lo tienen).
    Una definición vacía falla si concepts no está vacío: se confunde
    "sin definición" con "definición errónea".
  - `synonymsCoherence`: solo si `expectedDefinitionConcepts` no vacío y
    `entry.synonyms` existe (41/200 en el informe original; 40/40 en la
    re-ejecución): pasa si ningún sinónimo **en inglés** contiene algún
    `incompatibleTranslations` **en español** → casi tautológico.
  - `examplesCoherence`: solo si `entry.examples` existe (189/200): pasa si
    ningún ejemplo contiene `incompatibleDefinitionConcepts`.
  - `abstention`: solo si `missingEvidenceBehavior === 'abstain'`; el corpus
    v1 tiene 200/200 `'keep-neutral'` → bucket 0/0 (no evaluado).
  - `falsePositives`: solo en 84 casos con `incompatibleTranslations` no
    vacío; pasa si `!matchesAny(translation, incompatibleTranslations)`.
    Es una comprobación de lista negra sobre el Top-1, no una matriz de
    confusión.
- Latencia: `performance.now()` alrededor de `runEnrichment` con
  `bypassCache: true`; los aciertos de la caché memo del probe no entran en
  `latencies`; `p50/p95 = sorted[min(n-1, floor(p/100*n))]`; `entry:null` por
  timeout (15 s bundled / 30 s VIP) cuenta como fallo de cobertura y no se
  distingue de "sin datos".
- **No existe TP/FP/FN ni F1 en ningún sitio**; no debe llamarse F1 a ningún
  porcentaje.

## 2. Defectos estructurales comprobados

1. **"Full/VIP" no ejecutó la capa VIP.** `KIVARA_GOLDEN_VIP=1` pasa
   `store.DEFAULT_VIP`, que tiene `enabled: false`. El orquestador solo añade
   fuentes VIP si `vip.enabled === true`. El informe
   `golden-benchmark-full-all.json` es en realidad *Standard con red*, sin
   Cambridge/Oxford/Longman/Reverso/PONS/etc. El modo "bundled" del probe
   desactiva las fuentes de texto pero deja activas fuentes estándar de red
   (imágenes/audio/etimología/Tatoeba): no es offline real y su latencia
   depende de la red.
2. **El probe no usa el mismo token resuelto que el hover.**
   `resolvedToken = token?.key?.includes(' ') ? token.key : item.token`.
   `WordPopover` pasa `lookupToken={tok.key}` siempre. En formas irregulares
   (`took`→`take`), apócopes (`'til`→`until`), etc. el probe llama a
   `runEnrichment("took")` mientras el hover llama `runEnrichment("take")`.
   La re-ejecución del probe aislado reproduce métricas casi idénticas al
   informe comprometido (cobertura 160/200, Top-1 127/200; definición 58 vs
   60, sinónimos 40 vs 41, ejemplos 187/188 vs 188/189, latencia p50 5790 vs
   6058 ms), lo que confirma variabilidad de red y el mismo comportamiento.
3. **Definiciones imposibles de evaluar.** 135/200 casos tienen
   `expectedDefinitionConcepts` en español (copia de `acceptableTranslations`)
   mientras `entry.monolingual` es inglés: 131 fallan siempre; 4 pasan por
   casualidad de subcadena (`no` dentro de `nonstandard`; `doctor`; `Netflix`;
   `serio` dentro de `serious`). Solo 65 filas tienen conceptos ingleses
   evaluables, y de sus 11 fallos: 3 son definiciones válidas no admitidas
   (`To be equal.` para *match*; `To stop functioning.` para *break down*;
   `To lose consciousness.` para *pass out*), 2 son falsos fallos por
   subcadena (`near` en `nearer`; `see` en `seem`), 1 es una remisión
   lexicográfica (`See also close to.`) y 5 son acepciones incorrectas reales
   (`look`, `watch`, `call`, `hold` x2).
4. **`definitionExpectation.acceptable` ignorado** en las 35 filas que lo
   traen.
5. **Falsos positivos/negativos de subcadena** en `matchesAny`: `no` coincide
   con `nonstandard`; `see` con `seem`; `near` con `nearer`; `serio` con
   `serious`.
6. **Sinónimos**: compara sinónimos ingleses contra traducciones prohibidas
   españolas; 41/41 (o 40/40) no mide coherencia de sinónimos.
7. **`falsePositives` 84/84** no mide falsos positivos: 84 casos con lista
   negra no vacía pasan si el texto primario no contiene ninguna cadena
   prohibida. No cuenta traducciones malas no listadas, ni definiciones,
   ejemplos, imágenes o audio.
8. **POS 95/95** es 95/200 (47,5% del corpus); 105 casos no tienen POS
   esperado y no se evalúan.
9. **MWE 68/68** es recall sobre 68 positivos; no hay casos negativos ni
   precisión; el criterio acepta `kind === 'mwe'` o clave con espacio.
10. **`hoverConsistency`** solo comprueba existencia en el diccionario, con
    auto-pass para proper-noun/abbreviation; no prueba el hover real.
11. **`abstention` 0/0** porque las 200 filas tienen `'keep-neutral'`.
12. **Duplicados**: 194 `currentCue` únicas; 6 casos repiten literalmente
    frase (`that ain't right.` x3, `can you turn it off?` x2, `close the
    door.` x2, `wait 'til tomorrow.` x3) y varias acepciones se repiten
    entre dev/eval (`ring` en polysemy/split-cue/sdh, `wait`, `bank`, `run`).
    No es una evaluación independiente por caso.
13. **Fuga/sobreajuste**: el ground truth no se pasa al resolver salvo
    `nativeHint` (35 filas de polysemy, diseñado así); pero el split eval (40
    por hash) se ha observado y usado durante el desarrollo de Ronda 2
    (listas aceptables, reglas `token === 'ring'|'bank'|'run'|...` en merge),
    de modo que ni dev ni eval son holdout limpio. Las métricas de
    tokenización/lemma/POS/cloze/hover usan las mismas funciones que el
    producto (`tokenizeSentence`, `sentencePosHint`, `buildClozeHtml`,
    `lookupDictionary`) → son coherencia interna, no verdades independientes.
14. **Datos ausentes/recortes**: el informe oficial trunca `failures` a 40 por
    métrica (oculta 33 fallos Top-1 y 100 fallos de definición); no hay
    informe por caso; los timeouts se colapsan con `entry:null`; los
    ejemplos/sinónimos solo se evalúan cuando el campo existe (los campos
    vacíos no penalizan coherencia); no se separan casos no evaluables.

## 3. Respuestas directas a las 14 preguntas

1. **¿Top-1 es sentido principal o match en cualquier posición?** Es el campo
   primario `entry.translation` (no la lista bilingüe) comprobado por
   subcadena normalizada; no es una posición dentro de una lista ni una
   comparación semántica.
2. **¿Se admiten traducciones válidas equivalentes?** No de forma fiable:
   la lista `acceptableTranslations` es estrecha y no hay juez semántico; en
   la re-ejecución, 33 fallos Top-1 con traducción incluyen 14 variantes
   válidas/aceptables no listadas (p. ej. `revelar un secreto` vs `revelar el
   secreto`, `muy de vez en cuando` vs `muy rara vez`, `en la misma
   sintonía` vs `en la misma onda`, `Estados Unidos` vs `EE. UU.`, `María` vs
   `Mary`).
3. **¿Incorrecta vs ausente?** No se distinguen: `definitionCoherence` falla
   igual con definición vacía, con definición de otro sentido y con paráfrasis
   válida sin la keyword; `translationCoverage` separa cobertura pero
   `translationTop1` cuenta el vacío como fallo Top-1.
4. **¿Definición literal/keyword/dominio/semántica?** Solo keyword/subcadena
   (conceptos) + lista negra + `definitionExpectation.incompatible` (ignora
   `acceptable`); no hay evaluación semántica, ni de dominio, ni de
   literalidad, ni de estructura.
5. **¿Señales circulares del mismo resolver?** No se genera ground truth con
   el resolver, pero tokenización/POS/cloze/lema/hover usan exactamente las
   funciones de producción y el probe no usa el mismo `resolvedToken` que el
   hover; sí es circular para métricas estructurales (si el tokenizador y el
   evaluador comparten bug, pasa).
6. **¿Falsos positivos del evaluador?** Sí: 4 passes accidentales de conceptos
   españoles por subcadena; fallos falsos por `see`/`seem` y `near`/`nearer`;
   sinónimos tautológicos; `abstention` no evaluado; offsets demasiado
   permisivos.
7. **¿Fuga de respuestas al corpus?** `nativeHint` se inyecta a propósito en
   35 filas (es el subtítulo nativo de entrada, no salida del evaluador). No
   hay otras expectativas inyectadas; sin embargo el corpus v1 y sus reglas
   se iteraron juntos (ver punto 13 arriba).
8. **¿Métricas de hover reales?** No: `hoverConsistency` es existencia en
   diccionario + auto-pass de proper/abbreviation; no ejecuta UI ni Shadow
   DOM.
9. **¿POS 95/95 elegible?** 95/200 (47,5%); 105 casos no tienen POS esperado y
   quedan fuera del denominador.
10. **¿Qué significa "false positives 84/84"?** 84 casos tienen al menos una
    traducción incompatible listada; el bucket pasa si el Top-1 no contiene
    ninguna de esas cadenas. No es precisión, ni TP/FP/FN; 116 casos no se
    evalúan.
11. **¿MWE 68/68 es recall, precisión o ambos?** Solo recall sobre 68 casos
    MWE positivos; no hay negativos (precisión no medida).
12. **¿Se usaron casos eval durante la implementación?** Sí, las probes
    corrieron split all (200) y el split eval (40) estuvo visible al ajustar
    corpus/reglas en R2; el split no es holdout independiente.
13. **Duplicados/cuasi-duplicados**: 6 repeticiones exactas de frase y
    múltiples acepciones repetidas; no se midió similitud semántica formal.
14. **¿Se excluyen deltas los datos ausentes?** No: translation/definition
    usan denominador 200 y cuentan vacío como fallo; synonyms/examples usan
    solo filas con campo presente; abstention 0/0; failures truncados a 40;
    timeouts sin distinguir.

## 4. Separación de métricas: independientes vs coherencia interna

- **Coherencia interna / estructural**: tokenization, offsets, lemmatization,
  pos, mwe, separablePhrasal, cloze, hoverConsistency (comparten funciones con
  producción; sirven para regresiones, no como precisión semántica).
- **Resultado del resolver medido con expectativas humanas sintéticas, pero
  con fórmulas defectuosas**: translationCoverage/Top-1, definitionCoherence,
  examplesCoherence, synonymsCoherence.
- **No existe en v1**: verdad independiente para definición en >65 filas,
  revisión humana ajena al autor, evaluación de imágenes/audio, evaluación
  de UI/precisión de POS/MWE, ni F1/TP/FP/FN válidos.

## 5. Correcciones aplicadas en la metodología revisada (Ronda 3)

Se conservan los informes originales (`golden-benchmark-offline-all.json`,
`golden-benchmark-full-all.json`) y la re-ejecución con la metodología
original (`golden-per-case-full-baseline.json`). La metodología revisada se
implementa en `tests/probes/r3-modes.probe.ts` y se reporta aparte:

- `resolvedToken = token?.key || item.token` (mismo camino que el hover).
- Comparación de conceptos por **límite de palabra** (`matchesAnyWords`), no
  subcadena.
- Definición evaluada solo donde hay conceptos ingleses utilizables; el resto
  se declara **no evaluable** (135 filas de v1), no "fallo".
- Se separan `translationCoverage` (hay traducción) de `translationTop1`
  (accepted), y clases mutuamente excluyentes: `accepted`, `wrong_sense`
  (contiene traducción prohibida), `other_translation` (traducción no vacía ni
  aceptada ni prohibida), `missing`. Con eso:
  `Precisión condicional = accepted / (accepted + wrong_sense + other_translation)`.
  No se reporta F1.
- `synonymsCoherence` deja de puntuarse en v1 (idioma cruzado).
- Etiqueta renombrada conceptualmente: `falsePositives` original = "Top-1
  evita traducciones prohibidas (84 filas)"; no es una tasa de FP.
- El modo `bundled` de la matriz usa `skipExampleBackfill` y desactiva todas
  las fuentes de red (offline real); el modo VIP usa `enabled: true`.

## 6. Limitaciones de la métrica revisada

Sigue siendo un corpus mayoritariamente sintético, anotado por el mismo
agente, con listas `acceptableTranslations` estrechas y sin juez humano
independiente; mide coherencia con expectativas escritas, no equivalencia
semántica general. El corpus v1 queda intacto y versionado; el corpus R3
independiente (`tests/golden/independent-corpus-r3.json`, 120 casos) se
construye con conceptos ingleses correctos y se documenta con su propio
estado de revisión.
