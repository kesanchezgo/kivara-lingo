# R4A.2 — Comparativa baseline vs R4A vs R4A.2 (evaluador v4.1)

Generado por `scripts/build-r4a1-comparison.ts`; evaluador `v4.1-r4a1`.

Comparativa homogénea: R4A se re-evaluó con v4.1 sobre sus observaciones guardadas; baseline es v4.0 sobre salidas R3 (no se inventan offsets/cloze). Held-out es un set separado de V1/R3. R4A.2 actualiza la salida del árbol actual (fix bilingual/alternativeTranslations y sense correct).

| Fila | Coverage disp./total | Traducción correcta | Definición compatible | Joint | Gloss leak | StrictJoint | Cloze exacto | MWE TP/FP/FN/TN |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Baseline R3 v4.0 · V1 | 170/200 | 128/200 | 54/200 | 54/65 | — | — | — | 68/9/0/123 |
| Baseline R3 v4.0 · R3 | 99/119 | 58/119 | 53/119 | 39/112 | — | — | — | 21/3/0/95 |
| R4A (observaciones re-evaluadas v4.1) · V1 | 171/200 | 128/200 | 53/200 | 53/65 | 12 | 53/200 | 173/200 | 65/9/3/123 |
| R4A (observaciones re-evaluadas v4.1) · R3 | 103/119 | 63/119 | 63/119 | 45/112 | 7 | 38/119 | 119/119 | 20/1/1/97 |
| R4A.2 v4.1 · V1 | 171/200 | 128/200 | 53/200 | 53/65 | 1 | 53/200 | 173/200 | 65/9/3/123 |
| R4A.2 v4.1 · R3 | 103/119 | 67/119 | 71/119 | 52/112 | 1 | 45/119 | 119/119 | 20/1/1/97 |
| R4A.2 v4.1 · Held-out (21) | 21/21 | 21/21 | 21/21 | 21/21 | 0 | 21/21 | 21/21 | 2/0/0/19 |

## Deltas R4A → R4A.2 (v4.1 homogéneo)

| Corpus | Coverage | Correct | Def. compatible | Joint | StrictJoint | GlossLeak | MWE TP/FP/FN | ClozeExact |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| V1 | +0 | +0 | +0 | +0 | +0 | -11 | 0/0/0 | +0 |
| R3 | +0 | +4 | +8 | +7 | +7 | -6 | 0/0/0 | +0 |

## Notas de lectura

- R4A se re-evaluó con v4.1 sobre sus observaciones registradas; R4A.2 es el árbol actual (fix de fuga bilingual/alternativeTranslations y acotado de `right`).
- Delta R4A.2 vs R4A.1 (mismo evaluador): V1 glossLeak 12→1 (-11), strictJoint 53→53 (+0); R3 glossLeak 14→1 (-13), strictJoint 42→45 (+3).
- El baseline v4.0 no registró observaciones crudas de offsets/cloze/polaridad; por eso esas métricas quedan `not_evaluable` y no se rellenan artificialmente.
- En V1, las 3 FN reales de MWE son `separable-06-put-on`, `separable-07-take-off` e `idiom-11-hit-the-nail-on-the-head`; el resto de diferencias de MWE proviene de anotaciones/stubs históricos y se detalla en la auditoría lingüística.
- En R4A.2, `strictJoint` exige traducción correcta, definición compatible, sin gloss leak, lema/lexicalUnit exactos y POS/polaridad anotados; `clozeExact` es la comparación HTML exacta separada del contrato estructural de spans.

## Held-out R4A.2 (separado de V1/R3)

21 casos: 21/21 cobertura, 21/21 traducción correcta, 21/21 definición compatible, 21/21 joint, 0 glossLeak, 21/21 strictJoint, 21/21 cloze exacto, MWE TP/FP/FN/TN = 2/0/0/19. Incluye ocurrencias múltiples reales, segunda ocurrencia, generalización a frases nuevas, clozes discontinuos y contracciones negativas.
