# R4A — Matriz de 10 casos de ocurrencias y semántica

Generado por `tests/probes/r4a-occurrence-matrix.probe.ts` (motor actual, sin mocks).

| # | Caso | Superficie | # | Offsets (UTF-16) | lookupKey / lema | POS | Spans | Cloze | Glosa | Sentido/identidad |
|---|---|---|---:|---|---|---|---|---|---|---|
| 1 | `I saw a saw in the workshop.` | `saw` | 1 | 2-5 | see / see | verb | 2-5 | `I <b>saw</b> a saw in the workshop.` | ver | tag `kivara::sense::ver` |
| 1 | `I saw a saw in the workshop.` | `saw` | 2 | 8-11 | saw / saw | noun | 8-11 | `I saw a <b>saw</b> in the workshop.` | sierra | tag `kivara::sense::sierra` |
| 2 | `She thought it was a strange thought.` | `thought` | 1 | 4-11 | think / think | verb | 4-11 | `She <b>thought</b> it was a strange thought.` | creer | tag `kivara::sense::pensar` |
| 2 | `She thought it was a strange thought.` | `thought` | 2 | 29-36 | thought / thought | noun | 29-36 | `She thought it was a strange <b>thought</b>.` | idea | tag `kivara::sense::pensamiento` |
| 3 | `The right answer is on the right side of the page.` | `right` | 1 | 4-9 | right / right | adjective | 4-9 | `The <b>right</b> answer is on the right side of the page.` | bien | tag `kivara::sense::correcto` |
| 3 | `The right answer is on the right side of the page.` | `right` | 2 | 27-32 | right / right | adjective | 27-32 | `The right answer is on the <b>right</b> side of the page.` | derecha | tag `kivara::sense::derecha` |
| 4 | `He turned off the TV because the show turned him off.` | `turned off` | 1 | 3-13 | turn off / turn off | verb | 3-13 | `He <b>turned off</b> the TV because the show turned him off.` | apagar | tag `kivara::sense::apagar` |
| 4 | `He turned off the TV because the show turned him off.` | `turned` | 2 | 38-44 | turn off / turn off | verb | 38-44, 49-52 | `He turned off the TV because the show <b>turned</b> him <b>off</b>.` | desagradar | tag `kivara::sense::desagradar` |
| 5 | `He runs a company and runs every morning.` | `runs` | 1 | 3-7 | run / run | verb | 3-7 | `He <b>runs</b> a company and runs every morning.` | dirigir | tag `kivara::sense::dirigir` |
| 5 | `He runs a company and runs every morning.` | `runs` | 2 | 22-26 | run / run | verb | 22-26 | `He runs a company and <b>runs</b> every morning.` | correr | tag `kivara::sense::correr` |
| 6 | `He watches birds; the watches in the shop are expensive.` | `watches` | 1 | 3-10 | watch / watch | verb | 3-10 | `He <b>watches</b> birds; the watches in the shop are expensive.` | ver | tag `kivara::sense::mirar` |
| 6 | `He watches birds; the watches in the shop are expensive.` | `watches` | 2 | 22-29 | watch / watch | noun | 22-29 | `He watches birds; the <b>watches</b> in the shop are expensive.` | reloj | tag `kivara::sense::reloj` |
| 7 | `She left early and left her keys on the table.` | `left` | 1 | 4-8 | leave / leave | verb | 4-8 | `She <b>left</b> early and left her keys on the table.` | salir | limitación declarada |
| 7 | `She left early and left her keys on the table.` | `left` | 2 | 19-23 | leave / leave | verb | 19-23 | `She left early and <b>left</b> her keys on the table.` | salir | limitación declarada |
| 8 | `Show your I.D. please.` | `I.D.` | 1 | 10-14 | id / id | noun | 10-14 | `Show your <b>I.D.</b> please.` | identificación | tag `kivara::sense::identificación` |
| 9 | `He was talkin' about it.` | `talkin'` | 1 | 7-14 | talk / talk | verb | 7-14 | `He was <b>talkin&#39;</b> about it.` | hablar | tag `kivara::sense::hablar` |
| 10 | `Can you turn the television off?` | `turn` | 1 | 8-12 | turn off / turn off | verb | 8-12, 28-31 | `Can you <b>turn</b> the television <b>off</b>?` | apagar | tag `kivara::sense::apagar` |

## Limitaciones declaradas

- **7-left-left**: Limitación semántica declarada: leave+early vs leave+object no se desambigua automáticamente; la identidad de ocurrencia, offsets, POS, lema, MWE y cloze sí.

## Guardado y duplicados

La prueba unitaria `tests/unit/r4a-occurrence-matrix.test.ts` recorre las 17 ocurrencias por `capture-orchestrator`, comprobando el cloze guardado, la glosa, la etiqueta `kivara::sense::…`, el `allowDuplicate` solo en `forceNewSense` y que el target llegue intacto a `runEnrichment`.
