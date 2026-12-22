# R4A — Matriz de contracciones negativas, polaridad y claves semánticas

Generado por `tests/probes/r4a-contractions-matrix.probe.ts` (tokenizer + target + diccionario bundled).

| Superficie | lookupKey | lexicalUnit | lema | expansión | polaridad | glosa | afirmativa / nota | OK |
|---|---|---|---|---|---|---|---|---|
| `don't` | `don't` | `don't` | `do` | `do not` | negative | no | do (affirmative) | sí |
| `can't` | `can't` | `can't` | `can` | `can not` | negative | No puedo | can (affirmative) | sí |
| `won't` | `won't` | `won't` | `will` | `will not` | negative | no | will (affirmative) | sí |
| `couldn't` | `couldn't` | `couldn't` | `could` | `could not` | negative | no podía | could (affirmative) | sí |
| `shouldn't` | `shouldn't` | `shouldn't` | `should` | `should not` | negative | deberá | should (affirmative) | sí |
| `wouldn't` | `wouldn't` | `wouldn't` | `would` | `would not` | negative | no haría, no lo haría | would (affirmative) | sí |
| `isn't` | `isn't` | `isn't` | `be` | `is not` | negative | no es | is (affirmative) | sí |
| `haven't` | `haven't` | `haven't` | `have` | `have not` | negative | no han | have (affirmative) | sí |
| `mustn't` | `mustn't` | `mustn't` | `must` | `must not` | negative | debe | must (affirmative) | sí |
| `ain't` | `ain't` | `ain't` | `ain't` | — | negative | no es / no soy / no estás... (informal) | negativa sin expansión única | sí |
| `dunno` | `dunno` | `dunno` | `know` | `do not know` | negative | no sé (informal de "don't know") | negativa con expansión do not know | sí |
| `Let's` | `let's` | `let's` | `let` | `let us` | affirmative | vamos, vayamos | afirmativa let us; no se confunde con let go | sí |
| `'em` | `'em` | `'em` | `them` | — | affirmative | los, las, les (coloq. de them) | apócope afirmativa: lookup curado, lema them | sí |
| `coulda` | `coulda` | `coulda` | `could` | `could have` | affirmative | podría haber, podría | afirmativa could have | sí |
| `C'mon` | `c'mon` | `c'mon` | `come on` | `come on` | affirmative | vamos, ¡venga! | afirmativa come on | sí |
| `He's` | `he's` | `he's` | `he's` | — | affirmative | él es, él está | ambigua sin expansión forzada | sí |
| `I'd` | `i'd` | `i'd` | `i'd` | — | affirmative | — | ambigua sin expansión forzada | sí |

Total: **17/17** filas verificadas.
