# Ronda 3 — Matriz de comparación controlada de modos (corpus v1, 200 casos)

Generado por `tests/probes/r3-modes.probe.ts` (metodología original + revisada en
el mismo pase). Todos los modos usan el mismo corpus `tests/golden/subtitles-corpus.json`,
el mismo `resolvedToken = token.key || item.token` que el hover, `bypassCache: true`
y `purpose: 'card'`. Los modos offline desactivan toda fuente de red y el backfill
de traducción de ejemplos (`skipExampleBackfill`), por lo que su latencia es local
real (p50/p95 en ms).

| Modo | Cobertura trad. | Top-1 orig. | Top-1 rev. | Precisión condicional (rev.) | Definición rev. (solo 80 evaluables) | p50 / p95 ms | Clases |
|---|---|---|---|---|---|---|---|
| 1. Local básico (solo diccionario embebido) | 177/200 (88,5%) | 112/200 (56,0%) | 109/200 (54,5%) | 109/177 = 61,6% | 34/80 (42,5%) | 0 / 0 | accepted 109 · other 38 · wrong 30 · missing 23 |
| 2. Bundled sin VIP (solo bundle, sin red) | 170/200 (85,0%) | 132/200 (66,0%) | 128/200 (64,0%) | 128/170 = 75,3% | 57/80 (71,3%) | 2 / 4 | accepted 128 · other 41 · missing 30 · wrong 1 |
| 3. Bundled + WordNet (sin red) | 170/200 (85,0%) | 132/200 (66,0%) | 128/200 (64,0%) | 128/170 = 75,3% | 57/80 (71,3%) | 2 / 5 | idéntico a modo 2 (WordNet no añadió glosas ni cambió Top-1 en este corpus; p95 +2 ms) |
| 4. Bundled + Yomitan (sin red; sin packs instalados en Node) | 170/200 (85,0%) | 132/200 (66,0%) | 128/200 (64,0%) | 128/170 = 75,3% | 57/80 (71,3%) | 2 / 4 | idéntico a modo 2 (no hay packs Yomitan en este entorno; en extensión requiere IndexedDB) |
| 5. Standard sin IA (todas las fuentes estándar de red) | 172/200 (86,0%) | 133/200 (66,5%) | 129/200 (64,5%) | 129/172 = 75,0% | 60/80 (75,0%) | 3001 / 4812 | accepted 129 · other 43 · missing 28 |
| 6. Standard + VIP (VIP `enabled: true`, todas las fuentes editoriales + imágenes) | 193/200 (96,5%) | 138/200 (69,0%) | 133/200 (66,5%) | 133/193 = 68,9% | 40/80 (50,0%) | 3005 / 4830 | accepted 133 · other 58 · wrong 2 · missing 7 |

Notas metodológicas:

- La "precisión condicional" es `accepted / (accepted + wrong_sense + other_translation)`
  (excluye casos sin traducción). No es F1; no hay TP/FP/FN semánticos.
- La definición revisada solo puntúa las 80 filas con conceptos ingleses evaluables
  (65 de polysemy/phrasal/separable con `definitionExpectation` + 15 de polysemy);
  las 120 restantes de v1 se declaran no evaluables (defecto P del corpus).
- Top-1 orig. vs rev.: la diferencia se debe a `matchesAny` por subcadena vs
  por palabra completa (p. ej. `see` en `seem`, `near` en `nearer`, `no` en
  `nonstandard`). Se conservan ambos.
- Modo 6 VIP: la definición baja a 40/80 (50%) porque las fuentes editoriales
  (Longman/Cambridge/Oxford) publican definiciones más largas con más términos
  que a veces no contienen los conceptos esperados o contienen palabras de la
  lista negra (`nearer`, etc.) — se reporta el resultado real; no se ha ajustado
  el evaluador para maquillarlo.
- Modo 5/6: el timeout duro por fuente (4 s) y el presupuesto de backfill
  (0,8 s) acotan la cola (p95 ~4,8 s); la mediana ~3,0 s refleja el coste real
  de la red. No incluye caché (bypassCache).
- No se ejecutó modo 7 "Standard + subtítulo nativo alineado" en el corpus v1
  completo porque solo 35/200 filas tienen `nativeHint` sintético (las de polysemy);
  se probó en la suite unitaria y en el corpus R3 (todas las filas tienen línea
  española autoral): ver `r3-corpus-r3-bundled.json` y las pruebas de `nativeHint`.
  El modo 6 con `nativeHintKind: 'native-track'` se valida en
  `tests/unit/r3-semantic-coherence.test.ts` y `disambiguation-native-hint.test.ts`.
- No se ejecutó IA opcional (modo 9): no hay proveedor configurado/autorizado en
  este entorno; no se simula.

## Respuestas a las preguntas obligatorias de la Fase 4

- **¿Mejora VIP las traducciones?** En cobertura sí (193 vs 172 = +21 casos) y en
  Top-1 original (+5 casos, 138 vs 133); en Top-1 revisado +4 (133 vs 129). En
  definición empeora la métrica revisada (40 vs 60 de 80) porque las definiciones
  editoriales son más largas y a menudo no contienen las palabras clave exactas
  (no necesariamente peores semánticamente). Hay mejora de cobertura y Top-1 en
  esta pasada, pero el p95 sigue en ~4,8 s y la definición revisada baja.
- **¿Alguna fuente reduce precisión?** Las fuentes VIP editoriales introducen
  definiciones más largas y glosas más variadas; en este corpus el Top-1 revisado
  no baja, pero la definición "coherente por palabra clave" baja. Las fuentes de
  red añaden glosas que a veces son variantes válidas no listadas
  (`other_translation` 43 en Standard y 58 en VIP vs 41 en bundled).
- **¿WordNet mejora o añade ruido?** En este corpus no cambia ninguna métrica
  (0 glosas/definiciones adicionales que ganen); añade ~2 ms al p95. No hay
  evidencia de mejora en v1; no se elimina la integración.
- **¿El diccionario embebido desplaza fuentes mejores?** En modo bundled sí es la
  única fuente; en Standard/VIP el ranking sigue prefiriendo fuentes editoriales
  cuando existen (p. ej. definición Longman en `bank`/`right`). No se observa
  desplazamiento perjudicial en los 15 casos R3 (varias definiciones ganadoras son
  editoriales con VIP).
- **¿Beneficio consistente del subtítulo nativo?** En los casos con `nativeHint`
  humano, el dominio se activa y separa acepciones (ring/bank/run/turn off) y
  `ResolvedSense.confidence` sube a `high`; en los 15 R3 con línea española, las
  glosas principales son correctas. Pero el `nativeHint` de la ruta de guardado
  real de R3 NO se propagó como evidencia (ver Fase 7/10: se quitó porque su
  procedencia era MT/sistema); el beneficio medido es del subtítulo humano real
  cuando existe en la UI, no del guardado.
- **¿Qué fuentes añaden info útil vs tiempo?** Bundle + local dan cobertura y
  definición inmediatas (2 ms); Standard añade cobertura (86%) a p50 3,0 s / p95 4,8 s; VIP añade
  +5 puntos de cobertura y glosas editoriales a un coste similar (limitado por el
  presupuesto de 4 s/fuente). Imágenes/audio/etimología añaden latencia y riesgo
  semántico (ver auditoría multimedia) sin mejorar Top-1 en este corpus.
- **¿Dónde añadir fuentes empeora las respuestas?** En `definitionCoherence`
  revisada con VIP (40/80 vs 60/80) y en `other_translation` (58 vs 43): más
  fuentes producen más paráfrasis válidas que el evaluador por palabra clave no
  reconoce, y algunas definiciones largas mezclan cláusulas. No se elimina ninguna
  integración por este corpus pequeño.
