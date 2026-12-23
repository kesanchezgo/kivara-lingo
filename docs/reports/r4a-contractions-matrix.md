# R4A — Matriz de contracciones negativas, polaridad y claves semánticas

Generado por `tests/probes/r4a-contractions-matrix.probe.ts` (tokenizer + target + diccionario bundled).

| Superficie | lookupKey | lexicalUnit | lema | expansión | polaridad | glosa | negación ES | afirmativa / nota | OK |
|---|---|---|---|---|---|---|---|---|---|
| `don't` | `don't` | `don't` | `do` | `do not` | negative | no | sí | do (affirmative) | sí |
| `can't` | `can't` | `can't` | `can` | `can not` | negative | No puedo | sí | can (affirmative) | sí |
| `won't` | `won't` | `won't` | `will` | `will not` | negative | no | sí | will (affirmative) | sí |
| `couldn't` | `couldn't` | `couldn't` | `could` | `could not` | negative | no podía | sí | could (affirmative) | sí |
| `shouldn't` | `shouldn't` | `shouldn't` | `should` | `should not` | negative | no debería, no deberías | sí | should (affirmative) | sí |
| `wouldn't` | `wouldn't` | `wouldn't` | `would` | `would not` | negative | no haría, no lo haría | sí | would (affirmative) | sí |
| `isn't` | `isn't` | `isn't` | `be` | `is not` | negative | no es | sí | is (affirmative) | sí |
| `haven't` | `haven't` | `haven't` | `have` | `have not` | negative | no han | sí | have (affirmative) | sí |
| `mustn't` | `mustn't` | `mustn't` | `must` | `must not` | negative | no debe, no debes, no se debe | sí | must (affirmative) | sí |
| `aren't` | `aren't` | `aren't` | `be` | `are not` | negative | no son, no somos, no están, no estamos | sí | are (affirmative) | sí |
| `wasn't` | `wasn't` | `wasn't` | `be` | `was not` | negative | no era, no estaba, no fue | sí | was (affirmative) | sí |
| `weren't` | `weren't` | `weren't` | `be` | `were not` | negative | no eran, no estaban, no fueron | sí | were (affirmative) | sí |
| `hasn't` | `hasn't` | `hasn't` | `have` | `has not` | negative | no ha, no tiene | sí | has (affirmative) | sí |
| `hadn't` | `hadn't` | `hadn't` | `have` | `had not` | negative | no había, no tenía | sí | had (affirmative) | sí |
| `oughtn't` | `oughtn't` | `oughtn't` | `ought` | `ought not` | negative | no debería, no deberías | sí | ought (affirmative) | sí |
| `needn't` | `needn't` | `needn't` | `need` | `need not` | negative | no hace falta, no necesita | sí | need (affirmative) | sí |
| `mightn't` | `mightn't` | `mightn't` | `might` | `might not` | negative | puede que no, quizá no | sí | might (affirmative) | sí |
| `ain't` | `ain't` | `ain't` | `ain't` | — | negative | no es / no soy / no estás... (informal) | — | negativa sin expansión única | sí |
| `dunno` | `dunno` | `dunno` | `know` | `do not know` | negative | no sé (informal de "don't know") | — | negativa con expansión do not know | sí |
| `Let's` | `let's` | `let's` | `let` | `let us` | affirmative | vamos, vayamos | — | afirmativa let us; no se confunde con let go | sí |
| `'em` | `'em` | `'em` | `them` | — | affirmative | los, las, les (coloq. de them) | — | apócope afirmativa: lookup curado, lema them | sí |
| `coulda` | `coulda` | `coulda` | `could` | `could have` | affirmative | podría haber, podría | — | afirmativa could have | sí |
| `C'mon` | `c'mon` | `c'mon` | `come on` | `come on` | affirmative | vamos, ¡venga! | — | afirmativa come on | sí |
| `He's` | `he's` | `he's` | `he's` | — | affirmative | él es, él está | — | ambigua sin expansión forzada | sí |
| `I'd` | `i'd` | `i'd` | `i'd` | — | affirmative | — | — | ambigua sin expansión forzada | sí |

Total: **25/25** filas verificadas.
