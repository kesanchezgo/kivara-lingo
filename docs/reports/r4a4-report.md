# Kivara Lingo — R4A.4: cierre definitivo (borrado por lotes O(1) + checklist pre-publicación)

**Rama:** `feat/r4a-lexical-foundations` · **Base:** `e9dacb804b9a3729898014dc9614186a6a28e2b7` · **Commit de código:** `cc43025`.
Sin `push`, `merge` a `main`, `rebase`, `amend`, `reset --hard` ni reescritura de historial. Sin dependencias nuevas. No se tocaron datos ni notas reales de Anki.

## 1. Borrado por lotes unificado

- **Helper compartido en `src/shared/db.ts`:** `nextDictPackGenerationId(id)` (sello monótono `id@<base36>`) y `deleteDictTermGeneration(termKey, batchSize = 20_000)` que borra por `limit(batchSize).primaryKeys()` → `bulkDelete(keys)` → `yield` con `setTimeout(resolve, 0)` y devuelve el número exacto de filas eliminadas.
- **`src/content/nlp/yomitan.ts`:** eliminadas las copias locales; `deleteYomitanPack` borra primero la fila `id` de `dict_packs` en transacción O(1), después `await deleteDictTermGeneration(termKey)` y finalmente `void deletePackStats(id)`; `abortStaging()` borra primero el centinela `stagingId` y después limpia `termKey` por lotes.
- **`src/background/dict-pack-store.ts`:** eliminadas las copias locales; `abortDictPackImport` borra primero `stagingId` y limpia `termsKey` por lotes; `cleanupDictPackOrphans` borra primero las filas `stagingPacks` en transacción O(1), después recorre `orphanTermKeys` sumando `terms += await deleteDictTermGeneration(id)` y conserva el contrato `{ packs, terms }`.
- **Pruebas:** en `r4a1-dict-install.test.ts` se verifica el orden (`dict_packs` primero), el borrado de 20 005 filas en lotes `[20000, 5]`, la ausencia de `.where(...).delete()` monolítico y el contrato de `deleteDictTermGeneration(termKey, 2)` → `[2,2,1]` con retorno 5. En `dict-pack-store-atomic.test.ts` se verifica `abortDictPackImport` (orden y limpieza) y `cleanupDictPackOrphans` con 20 003 filas huérfanas + 2 de staging: retorno exacto `{ packs: 1, terms: 20_005 }`, lotes `[20000,3,2]`, sin borrado monolítico y generación activa intacta.

## 2. Puertas finales

| Puerta | Resultado |
|---|---|
| `pnpm test` | **exit 0** · **381 archivos / 3099 pruebas verdes**, 0 fallos |
| `pnpm typecheck` | **exit 0** |
| ESLint estricto (`--max-warnings=0`) | **exit 0** · 0 warnings / 0 errors |
| `pnpm knip` | **exit 0** · avisos preexistentes de tipos exportados |
| `pnpm build` | **exit 0** |
| `node scripts/measure-dist.mjs` | CONTENT **1 394 553 / 1 536 500 B** (margen 141 947 B ≈ 138,6 KB); SW **449 547 / 458 248 B** (margen 8 701 B ≈ 8,5 KB) |
| `pnpm test:probe` | **exit 0** · 8 archivos / 68 pruebas; sin regresiones (V1 glossLeak 1 / strictJoint 53; R3 glossLeak 1 / strictJoint 45; held-out 21 casos, 21/21 strictJoint y clozeExact, 0 glossLeak; ocurrencias 10 casos/17 ocurrencias; contracciones 25/25) |
| `pnpm test:e2e:audio` | **exit 0** · 4 passed |
| `node scripts/check-line-endings.mjs` | **exit 0** · `line-endings: 912 tracked text files clean (LF, one final newline).` |

SW pasa de 450 033 B (R4A.3) a **449 547 B** (-486 B) por la deduplicación del helper; CONTENT permanece en **1 394 553 B**. El presupuesto SW sigue en **458 248 B** (base 405 000 + 52 KB) con **8 701 B** de colchón.

## 3. Verificación pre-publicación

- Rango completo R4A (`2a27568d..HEAD`) revisado; ninguna ruta sensible (`docs/reports/anki-captures`, `docs/reports/anki-r2-notes.json`, `docs/reports/anki-r3-notes.json`, `docs/reports/runtime`, `test-results`) fue añadida ni modificada en R4A.1–R4A.4.
- `git status` limpio; no se ejecutó QA real de Anki ni se tocaron notas/mazos reales.
- No se publicó nada: la limpieza de historial requiere autorización expresa del propietario y se hará sobre un espejo temporal con `git filter-repo` (ver respuesta final).
- No se generó un ZIP pesado nuevo; se entrega un parche incremental pequeño `R4A4-vs-e9dacb8.patch` + `SHA256SUMS.txt` fuera del repositorio.
