# R4A — Comparativa de evaluadores y de baseline vs final

Generado por `scripts/build-r4a-comparison.ts`. Evaluador versionado: `v4.0-r4a`.

## 1. Integridad de corpus (sin modificar los ficheros históricos)

| Corpus | Casos | Offsets inválidos | IDs duplicados | Solapamiento traducción | Solapamiento conceptos def. | Conceptos def. no ingleses | Superficies repetidas | Casos con offset = primer match |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| v1 | 200 | 0 | 0 | 2 | 0 | 135 | 1 | 200 |
| R3 | 119 | 0 | 0 | 2 | 10 | 7 | 11 | 119 |

Los corpus v1/R3 se mantienen intactos; las anotaciones corregidas viven solo en `tests/golden/r4a-v4-annotations.json` (overlay separado, 4 casos de definiciones de escena incorrecta).

## 2. Evaluador histórico vs evaluador v4 sobre las MISMAS salidas R3

| Modo | Evaluador | Traducción | Definición | MWE | Offsets |
|---|---|---|---|---|---|
| v1-bundled | Histórico original | Top-1 132/200 | 59/200 | 68/68 | 200/200 (atajo) |
| v1-bundled | Histórico revisado | Top-1 128/200 | 57/80 | 68/68 | 200/200 (atajo) |
| v1-bundled | v4 sobre las mismas filas | correct 128/200; available 170; other 41; wrong 1; mixed 0 | compatible 54, contradicted 4, insufficient 4, pending 3, non_eval 135 | tp 68, fp 9, fn 0, tn 123, P 0.883, R 1 | not_evaluable (no registrados en R3) |
| r3-bundled | Histórico original | Top-1 59/119 | 50/119 | 21/21 | 119/119 (atajo) |
| r3-bundled | Histórico revisado | Top-1 58/119 | 52/119 | 21/21 | 119/119 (atajo) |
| r3-bundled | v4 sobre las mismas filas | correct 58/119; available 99; other 30; wrong 11; mixed 0 | compatible 53, contradicted 9, insufficient 22, pending 28, non_eval 7 | tp 21, fp 3, fn 0, tn 95, P 0.875, R 1 | not_evaluable (no registrados en R3) |

**Lectura:** el evaluador histórico daba offsets 100% y MWE 100% porque usaba atajos de superficie y solo contaba positivos; v4, sobre las mismas filas registradas, revela 9 FP de MWE en v1 y 3 en R3, separa definición insuficiente/contradicha/pendiente y no da por buenos offsets que el JSON histórico no registró. El Top-1 de v4 coincide con el revisado histórico en v1 (128) y R3 (58), con la diferencia de clasificación explicada por cobertura de frase/alternativas.

## 3. Baseline v4 vs v4 final (mismo corpus, modo y evaluador)

| Modo | Métrica | Baseline (filas R3) | Final (motor actual) | Δ |
|---|---|---:|---:|---:|
| v1-bundled | Traducción disponible | 170 | 171 | +1 |
| v1-bundled | Traducción correcta | 128 | 128 | +0 |
| v1-bundled | Traducción missing / wrong / mixed / other | 30 / 1 / 0 / 41 | 29 / 1 / 0 / 42 | -1/0/0/1 |
| v1-bundled | Definición compatible | 54 | 53 | -1 |
| v1-bundled | Definición contradicha | 4 | 4 | +0 |
| v1-bundled | Joint correct | 54/65 | 53/65 | -1 |
| v1-bundled | MWE TP / FP / FN / TN | 68 / 9 / 0 / 123 | 65 / 9 / 3 / 123 | TP -3, FP 0, FN 3 |
| v1-bundled | Offsets reales (v4) | no_evaluable (no grabados) | 191/200 | — |
| v1-bundled | Occurrence | no_evaluable | 191/200 | — |
| v1-bundled | Polaridad | no_evaluable | 19/19 | — |
| v1-bundled | Cloze spans v4 (pass) | no_evaluable | 195/200 | — |
| v1-bundled | Cloze HTML exacto vs expectedCloze legado | no_evaluable | 171/200 | — |
| r3-bundled | Traducción disponible | 99 | 103 | +4 |
| r3-bundled | Traducción correcta | 58 | 63 | +5 |
| r3-bundled | Traducción missing / wrong / mixed / other | 20 / 11 / 0 / 30 | 16 / 11 / 0 / 29 | -4/0/0/-1 |
| r3-bundled | Definición compatible | 53 | 63 | +10 |
| r3-bundled | Definición contradicha | 9 | 9 | +0 |
| r3-bundled | Joint correct | 39/112 | 45/112 | +6 |
| r3-bundled | MWE TP / FP / FN / TN | 21 / 3 / 0 / 95 | 21 / 1 / 0 / 97 | TP 0, FP -2, FN 0 |
| r3-bundled | Offsets reales (v4) | no_evaluable (no grabados) | 119/119 | — |
| r3-bundled | Occurrence | no_evaluable | 119/119 | — |
| r3-bundled | Polaridad | no_evaluable | 20/20 | — |
| r3-bundled | Cloze spans v4 (pass) | no_evaluable | 119/119 | — |
| r3-bundled | Cloze HTML exacto vs expectedCloze legado | no_evaluable | 119/119 | — |
| v1-local | Traducción disponible | 177 | 178 | +1 |
| v1-local | Traducción correcta | 109 | 110 | +1 |
| v1-local | Traducción missing / wrong / mixed / other | 23 / 1 / 29 / 38 | 22 / 1 / 28 / 39 | -1/0/-1/1 |
| v1-local | Definición compatible | 31 | 30 | -1 |
| v1-local | Definición contradicha | 30 | 30 | +0 |
| v1-local | Joint correct | 29/65 | 28/65 | -1 |
| v1-local | MWE TP / FP / FN / TN | 68 / 9 / 0 / 123 | 65 / 9 / 3 / 123 | TP -3, FP 0, FN 3 |
| v1-local | Offsets reales (v4) | no_evaluable (no grabados) | 191/200 | — |
| v1-local | Occurrence | no_evaluable | 191/200 | — |
| v1-local | Polaridad | no_evaluable | 19/19 | — |
| v1-local | Cloze spans v4 (pass) | no_evaluable | 195/200 | — |
| v1-local | Cloze HTML exacto vs expectedCloze legado | no_evaluable | 171/200 | — |

> Nota de equivalencia: el baseline se calculó sobre las salidas ya grabadas de R3 (no se re-ejecutó el motor antiguo). El final es una ejecución nueva del motor actual con el mismo corpus/modo offline. Por eso las métricas de traducción/definición/joint/MWE/lookup/POS son comparables, mientras offsets/occurrence/polaridad/cloze son nuevas mediciones v4 del final (en el baseline quedan `not_evaluable`, nunca inventadas).

## 4. Fallos estructurales y de cloze del final

### v1-bundled

- Offsets fail (9): polysemy-06-bank, polysemy-15-turn-off, polysemy-16-turn-off, idiom-11-hit-the-nail-on-the-head, function-05-in, abbrev-08-ok, split-cue-03-piece, split-cue-07-look, sdh-08-look
- Lemma fail (21): polysemy-06-bank, separable-06-put-on, separable-07-take-off, idiom-11-hit-the-nail-on-the-head, elision-07-dunno, elision-08-lemme, elision-09-gimme, elision-10-kinda, elision-11-sorta, elision-12-outta, elision-13-gonna, elision-14-wanna, elision-15-gotta, elision-16-aint, elision-17-yall, elision-18-dont, function-05-in, abbrev-08-ok, negation-07, split-cue-07-look, sdh-08-look
- lookupKey/lexicalUnit fail (27): polysemy-06-bank, separable-06-put-on, separable-07-take-off, idiom-11-hit-the-nail-on-the-head, elision-01-til, elision-02-cause, elision-03-em, elision-04-bout, elision-05-round, elision-06-cmon, elision-07-dunno, elision-08-lemme, elision-09-gimme, elision-10-kinda, elision-11-sorta, elision-12-outta, elision-13-gonna, elision-14-wanna, elision-15-gotta, elision-16-aint, elision-17-yall, elision-18-dont, function-05-in, abbrev-08-ok, negation-07, split-cue-07-look, sdh-08-look
- POS fail (0): —
- Polaridad fail (0): —
- Cloze spans fail (5): polysemy-15-turn-off, polysemy-16-turn-off, separable-06-put-on, separable-07-take-off, idiom-11-hit-the-nail-on-the-head
- MWE FP (9): polysemy-06-bank, polysemy-10-run-out, polysemy-15-turn-off, polysemy-16-turn-off, polysemy-17-turn-off, function-05-in, abbrev-08-ok, split-cue-07-look, sdh-08-look
- MWE FN (3): separable-06-put-on, separable-07-take-off, idiom-11-hit-the-nail-on-the-head
- Cloze HTML distinto de expectedCloze legado: 29 (de ellos 26 con spans v4 que sí pasan por contrato discontinuo)
- Target inválido: 0

### r3-bundled

- Offsets fail (0): —
- Lemma fail (15): idioms-phrasal-20, informal-contractions-07, informal-contractions-08, informal-contractions-13, informal-contractions-14, informal-contractions-15, informal-contractions-17, informal-contractions-18, informal-contractions-19, conflicting-signals-07, conflicting-signals-08, repeated-lemma-04, repeated-lemma-08, register-variation-03, register-variation-08
- lookupKey/lexicalUnit fail (9): idioms-phrasal-20, informal-contractions-16, informal-contractions-20, conflicting-signals-07, conflicting-signals-08, repeated-lemma-04, repeated-lemma-08, register-variation-03, register-variation-08
- POS fail (7): everyday-dialogue-11, everyday-dialogue-22, conflicting-signals-09, register-variation-02, register-variation-03, register-variation-04, register-variation-07
- Polaridad fail (0): —
- Cloze spans fail (0): —
- MWE FP (1): conflicting-signals-06
- MWE FN (0): —
- Cloze HTML distinto de expectedCloze legado: 0 (de ellos 0 con spans v4 que sí pasan por contrato discontinuo)
- Target inválido: 0

### v1-local

- Offsets fail (9): polysemy-06-bank, polysemy-15-turn-off, polysemy-16-turn-off, idiom-11-hit-the-nail-on-the-head, function-05-in, abbrev-08-ok, split-cue-03-piece, split-cue-07-look, sdh-08-look
- Lemma fail (3): elision-07-dunno, elision-18-dont, split-cue-07-look
- lookupKey/lexicalUnit fail (27): polysemy-06-bank, separable-06-put-on, separable-07-take-off, idiom-11-hit-the-nail-on-the-head, elision-01-til, elision-02-cause, elision-03-em, elision-04-bout, elision-05-round, elision-06-cmon, elision-07-dunno, elision-08-lemme, elision-09-gimme, elision-10-kinda, elision-11-sorta, elision-12-outta, elision-13-gonna, elision-14-wanna, elision-15-gotta, elision-16-aint, elision-17-yall, elision-18-dont, function-05-in, abbrev-08-ok, negation-07, split-cue-07-look, sdh-08-look
- POS fail (0): —
- Polaridad fail (0): —
- Cloze spans fail (5): polysemy-15-turn-off, polysemy-16-turn-off, separable-06-put-on, separable-07-take-off, idiom-11-hit-the-nail-on-the-head
- MWE FP (9): polysemy-06-bank, polysemy-10-run-out, polysemy-15-turn-off, polysemy-16-turn-off, polysemy-17-turn-off, function-05-in, abbrev-08-ok, split-cue-07-look, sdh-08-look
- MWE FN (3): separable-06-put-on, separable-07-take-off, idiom-11-hit-the-nail-on-the-head
- Cloze HTML distinto de expectedCloze legado: 29 (de ellos 26 con spans v4 que sí pasan por contrato discontinuo)
- Target inválido: 0

## 5. Interpretación honesta

- **v1 bundled**: traducción correcta se mantiene en 128/200; +1 disponible y −1 missing, +1 other; definición compatible 54→53 y joint 54→53 (cambio pequeño, no se presenta como mejora global). El corpus v1 no tiene offsets anotados fiables para varias MWEs y su `expectedCloze` legado resalta solo el verbo en separables; el contrato R4A resalta verbo+partícula en la misma nota.
- **R3 bundled**: mejora clara y reproducible: correctas 58→63, definición compatible 53→63, joint 39→45; MWE FP 3→1 y FN 0→0; offsets/occurrence/cloze spans 119/119.
- **v1 local**: traducción correcta 109→110; mixedIncompatible 29→28; definición compatible 31→30; joint 29→28. Sirve como control local offline; el motor bundled (con sentido contextual) es la ruta recomendada.
- **Limitaciones declaradas**: MWE sobre-segmenta algunas colocaciones (`in the bag`, `OK now`, `look at`), anotaciones históricas con offsets parciales en idioms/separables (`split-cue`, `polysemy-15/16`), y `leave` early vs keys no se desambigua semánticamente. No se añadieron reglas masivas para maquillar el corpus.
