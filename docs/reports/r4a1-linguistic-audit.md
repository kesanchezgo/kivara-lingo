# Kivara Lingo — R4A.2: auditoría lingüística y evaluador v4.1

**Evaluador:** `v4.1-r4a1` · **Generado:** 2026-12-24T06:31:55.614Z

## 1. Metodología v4.1

- Métricas principales obligatorias: `coverage` (disponible/total), `translation.correct`, `definition.compatible`, `jointCorrect`, `glossLeak`, `strictJoint` (traducción + definición + sin glossLeak + lema + lexicalUnit + POS/polaridad anotados) y `clozeExact` separado del contrato estructural `cloze`.
- `mwe.outcome === 'tp'` SOLO cuando `lexicalUnit`/`lookupKey` detectado coincide exactamente con la unidad esperada (`resolvedPhrase ?? expectedLemma`).
- V1/R3 no se modificaron; el overlay `tests/golden/r4a-v4-annotations.json` (v4.1) corrige las definiciones de escena de R4A y los `expectedCloze` contradictorios de `polysemy-15-turn-off` / `separable-01-turn-off` (cloze canónico de spans discontinuos `<b>turn</b> it <b>off</b>`).
- Set held-out R4A.1 separado en `tests/golden/r4a1-heldout.json` (21 casos).

## 2. Resultados v4.1

| Corpus | Total | Coverage | Traducción correcta | Definición compatible | Joint | GlossLeak | StrictJoint | Cloze exacto | MWE TP/FP/FN/TN |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| V1 (bundled) | 200 | 171/200 | 128/200 | 53/200 | 53/65 | 1 | 53/200 | 173/200 | 65/9/3/123 |
| R3 (bundled) | 119 | 103/119 | 67/119 | 71/119 | 52/112 | 1 | 45/119 | 119/119 | 20/1/1/97 |
| Held-out R4A.2 (bundled) | 21 | 21/21 | 21/21 | 21/21 | 21/21 | 0 | 21/21 | 21/21 | 2/0/0/19 |

### Fallos reales y límites de anotación

- **V1:** offsets 191/200, occurrence 191/200, lemma 179/200, lookupKey 173/200, POS 95/95, polaridad 19/19, cloze estructural 195/200.
- **V1 FN reales de MWE (3):** separable-06-put-on, separable-07-take-off, idiom-11-hit-the-nail-on-the-head. Los 9 FP son colocaciones/stubs sobre-segmentados (polysemy-06-bank, polysemy-10-run-out, polysemy-15-turn-off, polysemy-16-turn-off, polysemy-17-turn-off, function-05-in, abbrev-08-ok, split-cue-07-look, sdh-08-look).
- **R3:** MWE FN: idioms-phrasal-20 (anotación histórica `turned on` frente a unidad `turn on`); FP: conflicting-signals-06. Definición no evaluable en 7 filas con conceptos históricos no ingleses.
- **Cloze exacto V1:** 173/200 (27 discrepancias). La mayoría son separables donde el corpus legado solo marcaba el verbo y v4.1 exige el contrato canónico de spans; 2 se corrigieron en el overlay (`polysemy-15-turn-off`, `separable-01-turn-off`).
- **StrictJoint V1 bajo (53/200):** incluye las 135 filas históricas con conceptos de definición no ingleses (`definition` no evaluable) y anotaciones superficiales de lema/lookupKey; no se infla el denominador ni se mutan los corpus.
- **GlossLeak:** V1 1 y R3 1 filas donde el campo bilingüe principal contiene una alternativa incompatible; se reporta como métrica propia.

## 3. Matriz de ocurrencias sin mocks trampa

- `docs/reports/r4a-occurrence-matrix.json`: 10 casos, 17 ocurrencias, 17/17 cloze exacto, 15/15 glosas esperadas coincidentes.
- La prueba unitaria de guardado `tests/unit/r4a-occurrence-matrix.test.ts` ya NO inyecta la glosa esperada como `nativeHint` ni mockea enriquecimiento: recorre `capture-orchestrator` con `runEnrichment` real y fuente bundled, y deriva cada etiqueta `kivara::sense::*` de la glosa principal realmente publicada en los campos.
- Limitación declarada: `7-left-left` (salir vs dejar) conserva identidad/offsets/POS/cloze, pero no desambigua automáticamente la glosa.

## 4. Matriz de contracciones negativas y polaridad

- `docs/reports/r4a-contractions-matrix.json`: 25/25 filas verificadas. Todas las contracciones negativas conservan polaridad negativa, lema/expansión canónicos y traducción española con negación (`no`, `nunca`, etc.); nunca `shouldn't → deberá` ni `mustn't → debe`.
- Añadidas: `shouldn't`, `mustn't`, `weren't`, `hasn't`, `hadn't`, `oughtn't`, `needn't`, `mightn't`, `dunno`; corregidas: `should`, `shall`, `aren't`, `wasn't`, `carry`, `booked`, `parked`, `left`, `present`, `kind`, `spring`, `train`, `nail`, `waved`.

## 5. Generalización semántica y confianza

- Casos de generalización (sin reglas por frase literal) verificados en `tests/unit/r4a1-block-g.test.ts`: `runs the bakery` vs `runs five miles each Sunday`; `runs at dawn` vs `runs a charity by day`; `river bank` vs `bank that offered loans`; `watches the clock` vs `fixing broken watches`; `Turn right` vs `right address`; más frases nuevas `bookstore/every evening`, `right path/turn right`, `repairs old watches/watch films`; `Stay in the right lane` no activa el dominio `correct` y conserva confianza `low`.
- Confianza: `high` exige dominio positivo en glosa y definición, acuerdo de POS con la forma de glosa/definición y ninguna contradicción; un POS en desacuerdo o definición contradictoria degrada a `low`.
- Limitación: la calibración es heurística (dominio/POS/evidencia), no un juez semántico humano; el held-out fue construido por el mismo agente y requiere revisión humana independiente.

## 6. Comparativa baseline vs R4A vs R4A.2

Ver `docs/reports/r4a1-v4-comparison.md` y `.json`. R4A se re-evaluó con v4.1 sobre sus observaciones guardadas; baseline R3 es v4.0 sobre salidas registradas (offsets/cloze no registrados quedan no evaluables). Delta R4A.2 vs R4A.1: V1 glossLeak 12→1 (-11), strictJoint 53→53; R3 glossLeak 14→1 (-13), strictJoint 42→45 (+3).

