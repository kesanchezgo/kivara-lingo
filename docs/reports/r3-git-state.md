# Ronda 3 — Estado Git y diff por subsistema

- Rama actual: `feat/semantic-coherence-round2`
- HEAD base (R2): `3034633` chore(benchmark): modo completo VIP y reporte final del golden corpus
- Base main de la rama: `9297988`
- Commits previos preservados sin reescritura: `9297988` (main), `c31f8aa`, `8d8270e`, `3034633`.
- Commit local de Ronda 3: `git log -1` (hash no fijado dentro del propio commit para evitar autorreferencia; sin push ni merge a `main`).
- Estado al cierre: árbol de trabajo limpio; todo el trabajo de R3 está en el commit local.

## `git status --short` (post-commit)

```
(vacío: árbol limpio)
```

Resumen del commit R3:  117 files changed, 7857 insertions(+), 195 deletions(-). Diff acumulado de la rama frente a main (`9297988`, incluye R2+R3):  158 files changed, 21262 insertions(+), 338 deletions(-).

## `git show --stat HEAD` (solo cambios de Ronda 3 sobre el HEAD de R2)

```
 docs/reports/anki-captures/_sheet-light.jpg        |  Bin 0 -> 99674 bytes
 docs/reports/anki-captures/_sheet-r3-backs.jpg     |  Bin 0 -> 149500 bytes
 docs/reports/anki-captures/_sheet-r3-images.jpg    |  Bin 0 -> 79381 bytes
 docs/reports/anki-captures/anki-prefs-crop.png     |  Bin 0 -> 27635 bytes
 docs/reports/anki-captures/anki-prefs-light.png    |  Bin 0 -> 26530 bytes
 .../anki-captures/anki-r2-bank-back-dark.png       |  Bin 0 -> 214260 bytes
 .../anki-captures/anki-r2-bank-back-light.png      |  Bin 0 -> 214212 bytes
 .../anki-captures/anki-r2-bank-front-dark.png      |  Bin 0 -> 24907 bytes
 .../anki-captures/anki-r2-bank-front-light.png     |  Bin 0 -> 25628 bytes
 .../reports/anki-captures/anki-r2-id-back-dark.png |  Bin 0 -> 231456 bytes
 .../anki-captures/anki-r2-id-back-light.png        |  Bin 0 -> 232084 bytes
 .../anki-captures/anki-r2-id-front-dark.png        |  Bin 0 -> 24084 bytes
 .../anki-captures/anki-r2-id-front-light.png       |  Bin 0 -> 24607 bytes
 .../anki-r2-piece-of-cake-back-dark.png            |  Bin 0 -> 46858 bytes
 .../anki-r2-piece-of-cake-back-light.png           |  Bin 0 -> 47147 bytes
 .../anki-r2-piece-of-cake-front-dark.png           |  Bin 0 -> 26019 bytes
 .../anki-r2-piece-of-cake-front-light.png          |  Bin 0 -> 26438 bytes
 .../anki-captures/anki-r2-ring-back-dark.png       |  Bin 0 -> 252019 bytes
 .../anki-r2-ring-back-definition-revealed.png      |  Bin 0 -> 252641 bytes
 .../anki-captures/anki-r2-ring-back-light.png      |  Bin 0 -> 252882 bytes
 .../anki-r2-ring-back-translation-revealed.png     |  Bin 0 -> 252319 bytes
 .../anki-captures/anki-r2-ring-front-dark.png      |  Bin 0 -> 24498 bytes
 .../anki-captures/anki-r2-ring-front-light.png     |  Bin 0 -> 25263 bytes
 .../anki-captures/anki-r2-run-back-dark.png        |  Bin 0 -> 380770 bytes
 .../anki-captures/anki-r2-run-back-light.png       |  Bin 0 -> 381042 bytes
 .../anki-captures/anki-r2-run-front-dark.png       |  Bin 0 -> 24002 bytes
 .../anki-captures/anki-r2-run-front-light.png      |  Bin 0 -> 24620 bytes
 .../anki-captures/anki-r2-talk-back-dark.png       |  Bin 0 -> 179260 bytes
 .../anki-captures/anki-r2-talk-back-light.png      |  Bin 0 -> 180344 bytes
 .../anki-captures/anki-r2-talk-front-dark.png      |  Bin 0 -> 24740 bytes
 .../anki-captures/anki-r2-talk-front-light.png     |  Bin 0 -> 25351 bytes
 .../anki-captures/anki-r2-turn-off-back-dark.png   |  Bin 0 -> 475313 bytes
 .../anki-captures/anki-r2-turn-off-back-light.png  |  Bin 0 -> 476180 bytes
 .../anki-captures/anki-r2-turn-off-front-dark.png  |  Bin 0 -> 22618 bytes
 .../anki-captures/anki-r2-turn-off-front-light.png |  Bin 0 -> 23290 bytes
 .../anki-captures/anki-r2-wait-back-dark.png       |  Bin 0 -> 191116 bytes
 .../anki-captures/anki-r2-wait-back-light.png      |  Bin 0 -> 191208 bytes
 .../anki-captures/anki-r2-wait-front-dark.png      |  Bin 0 -> 24661 bytes
 .../anki-captures/anki-r2-wait-front-light.png     |  Bin 0 -> 25067 bytes
 .../anki-captures/anki-r3-bank-banco-back.png      |  Bin 0 -> 84104 bytes
 .../anki-captures/anki-r3-bank-banco-front.png     |  Bin 0 -> 20431 bytes
 .../anki-captures/anki-r3-bank-orilla-back.png     |  Bin 0 -> 81103 bytes
 .../anki-captures/anki-r3-bank-orilla-front.png    |  Bin 0 -> 20762 bytes
 .../anki-captures/anki-r3-get-over-back.png        |  Bin 0 -> 85334 bytes
 .../anki-captures/anki-r3-get-over-front.png       |  Bin 0 -> 21592 bytes
 .../anki-captures/anki-r3-light-ligero-back.png    |  Bin 0 -> 81475 bytes
 .../anki-captures/anki-r3-light-ligero-front.png   |  Bin 0 -> 21094 bytes
 .../anki-captures/anki-r3-look-into-back.png       |  Bin 0 -> 87017 bytes
 .../anki-captures/anki-r3-look-into-front.png      |  Bin 0 -> 20431 bytes
 .../anki-captures/anki-r3-piece-of-cake-back.png   |  Bin 0 -> 87723 bytes
 .../anki-captures/anki-r3-piece-of-cake-front.png  |  Bin 0 -> 21372 bytes
 .../anki-captures/anki-r3-right-correcto-back.png  |  Bin 0 -> 84911 bytes
 .../anki-captures/anki-r3-right-correcto-front.png |  Bin 0 -> 19943 bytes
 .../anki-captures/anki-r3-ring-anillo-back.png     |  Bin 0 -> 86058 bytes
 .../anki-captures/anki-r3-ring-anillo-front.png    |  Bin 0 -> 19910 bytes
 .../anki-captures/anki-r3-ring-llamada-back.png    |  Bin 0 -> 87051 bytes
 .../anki-captures/anki-r3-ring-llamada-front.png   |  Bin 0 -> 20503 bytes
 .../anki-captures/anki-r3-run-correr-back.png      |  Bin 0 -> 88149 bytes
 .../anki-captures/anki-r3-run-correr-front.png     |  Bin 0 -> 19992 bytes
 .../anki-captures/anki-r3-run-dirigir-back.png     |  Bin 0 -> 81449 bytes
 .../anki-captures/anki-r3-run-dirigir-front.png    |  Bin 0 -> 20017 bytes
 .../anki-captures/anki-r3-talk-about-back.png      |  Bin 0 -> 89771 bytes
 .../anki-captures/anki-r3-talk-about-front.png     |  Bin 0 -> 20276 bytes
 .../anki-captures/anki-r3-turn-off-apagar-back.png |  Bin 0 -> 83318 bytes
 .../anki-r3-turn-off-apagar-front.png              |  Bin 0 -> 19607 bytes
 .../anki-r3-turn-off-desagradar-back.png           |  Bin 0 -> 83106 bytes
 .../anki-r3-turn-off-desagradar-front.png          |  Bin 0 -> 19563 bytes
 docs/reports/anki-captures/anki-r3-wait-back.png   |  Bin 0 -> 86863 bytes
 docs/reports/anki-captures/anki-r3-wait-front.png  |  Bin 0 -> 20257 bytes
 docs/reports/anki-r2-notes.json                    |  Bin 0 -> 13925 bytes
 docs/reports/anki-r3-notes.json                    |  Bin 0 -> 17966 bytes
 docs/reports/golden-per-case-full-baseline.json    |  Bin 0 -> 1755011 bytes
 docs/reports/r2-anki-visual-audit.md               |  Bin 0 -> 8037 bytes
 docs/reports/r2-multimedia-audit.md                |  Bin 0 -> 5462 bytes
 docs/reports/r3-corpus-r3-bundled.json             |  Bin 0 -> 577732 bytes
 docs/reports/r3-corpus-r3-standard.json            |  Bin 0 -> 1103447 bytes
 docs/reports/r3-evaluator-audit.md                 |  Bin 0 -> 14983 bytes
 docs/reports/r3-failures.json                      |  Bin 0 -> 921550 bytes
 docs/reports/r3-failures.md                        |  Bin 0 -> 61459 bytes
 docs/reports/r3-final-report.md                    |  Bin 0 -> 43583 bytes
 docs/reports/r3-git-state.md                       |  Bin 0 -> 29312 bytes
 docs/reports/r3-mode-bundled-all.json              |  Bin 0 -> 937455 bytes
 docs/reports/r3-mode-bundled-wordnet-all.json      |  Bin 0 -> 942667 bytes
 docs/reports/r3-mode-bundled-yomitan-all.json      |  Bin 0 -> 975464 bytes
 docs/reports/r3-mode-local-all.json                |  Bin 0 -> 424432 bytes
 docs/reports/r3-mode-standard-all.json             |  Bin 0 -> 1737313 bytes
 docs/reports/r3-mode-vip-all.json                  |  Bin 0 -> 2141399 bytes
 docs/reports/r3-modes-matrix.md                    |  Bin 0 -> 6611 bytes
 docs/reports/r3-performance.md                     |  Bin 0 -> 6997 bytes
 docs/reports/r3-review-package.md                  |  Bin 0 -> 9443 bytes
 docs/reports/r3-wsd-audit.md                       |  Bin 0 -> 4736 bytes
 scripts/audit-and-fix-en-dict.ts                   |    2 +
 scripts/build-r3-independent-corpus.mjs            |  485 ++
 src/assets/dictionaries/en.json                    |  Bin 1204454 -> 1204527 bytes
 src/background/capture-orchestrator.ts             |   38 +-
 src/background/enrichment/merge.ts                 |  284 +-
 src/background/enrichment/normalize-definition.ts  |    7 +-
 src/background/enrichment/orchestrator.ts          |  178 +-
 src/background/enrichment/sense.ts                 |  342 +-
 src/background/enrichment/stream.ts                |    2 +
 src/background/enrichment/types.ts                 |   23 +
 src/background/resolve-word.ts                     |    3 +
 src/background/service-worker.ts                   |    1 +
 src/content/ui/SubtitleOverlay.tsx                 |    1 +
 src/content/ui/TranscriptRail.tsx                  |    1 +
 src/content/ui/WordPopover.tsx                     |   20 +-
 src/shared/i18n/popover.ts                         |    2 +
 src/shared/types.ts                                |   12 +
 tests/e2e/fixtures/player-dual.html                |   17 +-
 tests/e2e/r3-deck-seed.mjs                         |   55 +
 tests/e2e/r3-deck.spec.ts                          |  206 +
 tests/golden/independent-corpus-r3.json            | 5172 ++++++++++++++++++++
 tests/probes/golden-per-case.probe.ts              |  378 ++
 tests/probes/r3-modes.probe.ts                     |  418 ++
 tests/unit/orchestrator-exports.test.ts            |    4 +-
 tests/unit/r3-regression-fixes.test.ts             |  108 +
 tests/unit/r3-semantic-coherence.test.ts           |  293 ++
 117 files changed, 7857 insertions(+), 195 deletions(-)
```

## `git diff --stat 9297988` (rama completa frente a main; R2+R3)

```
 docs/reports/anki-captures/_sheet-light.jpg        |  Bin 0 -> 99674 bytes
 docs/reports/anki-captures/_sheet-r3-backs.jpg     |  Bin 0 -> 149500 bytes
 docs/reports/anki-captures/_sheet-r3-images.jpg    |  Bin 0 -> 79381 bytes
 docs/reports/anki-captures/anki-prefs-crop.png     |  Bin 0 -> 27635 bytes
 docs/reports/anki-captures/anki-prefs-light.png    |  Bin 0 -> 26530 bytes
 .../anki-captures/anki-r2-bank-back-dark.png       |  Bin 0 -> 214260 bytes
 .../anki-captures/anki-r2-bank-back-light.png      |  Bin 0 -> 214212 bytes
 .../anki-captures/anki-r2-bank-front-dark.png      |  Bin 0 -> 24907 bytes
 .../anki-captures/anki-r2-bank-front-light.png     |  Bin 0 -> 25628 bytes
 .../reports/anki-captures/anki-r2-id-back-dark.png |  Bin 0 -> 231456 bytes
 .../anki-captures/anki-r2-id-back-light.png        |  Bin 0 -> 232084 bytes
 .../anki-captures/anki-r2-id-front-dark.png        |  Bin 0 -> 24084 bytes
 .../anki-captures/anki-r2-id-front-light.png       |  Bin 0 -> 24607 bytes
 .../anki-r2-piece-of-cake-back-dark.png            |  Bin 0 -> 46858 bytes
 .../anki-r2-piece-of-cake-back-light.png           |  Bin 0 -> 47147 bytes
 .../anki-r2-piece-of-cake-front-dark.png           |  Bin 0 -> 26019 bytes
 .../anki-r2-piece-of-cake-front-light.png          |  Bin 0 -> 26438 bytes
 .../anki-captures/anki-r2-ring-back-dark.png       |  Bin 0 -> 252019 bytes
 .../anki-r2-ring-back-definition-revealed.png      |  Bin 0 -> 252641 bytes
 .../anki-captures/anki-r2-ring-back-light.png      |  Bin 0 -> 252882 bytes
 .../anki-r2-ring-back-translation-revealed.png     |  Bin 0 -> 252319 bytes
 .../anki-captures/anki-r2-ring-front-dark.png      |  Bin 0 -> 24498 bytes
 .../anki-captures/anki-r2-ring-front-light.png     |  Bin 0 -> 25263 bytes
 .../anki-captures/anki-r2-run-back-dark.png        |  Bin 0 -> 380770 bytes
 .../anki-captures/anki-r2-run-back-light.png       |  Bin 0 -> 381042 bytes
 .../anki-captures/anki-r2-run-front-dark.png       |  Bin 0 -> 24002 bytes
 .../anki-captures/anki-r2-run-front-light.png      |  Bin 0 -> 24620 bytes
 .../anki-captures/anki-r2-talk-back-dark.png       |  Bin 0 -> 179260 bytes
 .../anki-captures/anki-r2-talk-back-light.png      |  Bin 0 -> 180344 bytes
 .../anki-captures/anki-r2-talk-front-dark.png      |  Bin 0 -> 24740 bytes
 .../anki-captures/anki-r2-talk-front-light.png     |  Bin 0 -> 25351 bytes
 .../anki-captures/anki-r2-turn-off-back-dark.png   |  Bin 0 -> 475313 bytes
 .../anki-captures/anki-r2-turn-off-back-light.png  |  Bin 0 -> 476180 bytes
 .../anki-captures/anki-r2-turn-off-front-dark.png  |  Bin 0 -> 22618 bytes
 .../anki-captures/anki-r2-turn-off-front-light.png |  Bin 0 -> 23290 bytes
 .../anki-captures/anki-r2-wait-back-dark.png       |  Bin 0 -> 191116 bytes
 .../anki-captures/anki-r2-wait-back-light.png      |  Bin 0 -> 191208 bytes
 .../anki-captures/anki-r2-wait-front-dark.png      |  Bin 0 -> 24661 bytes
 .../anki-captures/anki-r2-wait-front-light.png     |  Bin 0 -> 25067 bytes
 .../anki-captures/anki-r3-bank-banco-back.png      |  Bin 0 -> 84104 bytes
 .../anki-captures/anki-r3-bank-banco-front.png     |  Bin 0 -> 20431 bytes
 .../anki-captures/anki-r3-bank-orilla-back.png     |  Bin 0 -> 81103 bytes
 .../anki-captures/anki-r3-bank-orilla-front.png    |  Bin 0 -> 20762 bytes
 .../anki-captures/anki-r3-get-over-back.png        |  Bin 0 -> 85334 bytes
 .../anki-captures/anki-r3-get-over-front.png       |  Bin 0 -> 21592 bytes
 .../anki-captures/anki-r3-light-ligero-back.png    |  Bin 0 -> 81475 bytes
 .../anki-captures/anki-r3-light-ligero-front.png   |  Bin 0 -> 21094 bytes
 .../anki-captures/anki-r3-look-into-back.png       |  Bin 0 -> 87017 bytes
 .../anki-captures/anki-r3-look-into-front.png      |  Bin 0 -> 20431 bytes
 .../anki-captures/anki-r3-piece-of-cake-back.png   |  Bin 0 -> 87723 bytes
 .../anki-captures/anki-r3-piece-of-cake-front.png  |  Bin 0 -> 21372 bytes
 .../anki-captures/anki-r3-right-correcto-back.png  |  Bin 0 -> 84911 bytes
 .../anki-captures/anki-r3-right-correcto-front.png |  Bin 0 -> 19943 bytes
 .../anki-captures/anki-r3-ring-anillo-back.png     |  Bin 0 -> 86058 bytes
 .../anki-captures/anki-r3-ring-anillo-front.png    |  Bin 0 -> 19910 bytes
 .../anki-captures/anki-r3-ring-llamada-back.png    |  Bin 0 -> 87051 bytes
 .../anki-captures/anki-r3-ring-llamada-front.png   |  Bin 0 -> 20503 bytes
 .../anki-captures/anki-r3-run-correr-back.png      |  Bin 0 -> 88149 bytes
 .../anki-captures/anki-r3-run-correr-front.png     |  Bin 0 -> 19992 bytes
 .../anki-captures/anki-r3-run-dirigir-back.png     |  Bin 0 -> 81449 bytes
 .../anki-captures/anki-r3-run-dirigir-front.png    |  Bin 0 -> 20017 bytes
 .../anki-captures/anki-r3-talk-about-back.png      |  Bin 0 -> 89771 bytes
 .../anki-captures/anki-r3-talk-about-front.png     |  Bin 0 -> 20276 bytes
 .../anki-captures/anki-r3-turn-off-apagar-back.png |  Bin 0 -> 83318 bytes
 .../anki-r3-turn-off-apagar-front.png              |  Bin 0 -> 19607 bytes
 .../anki-r3-turn-off-desagradar-back.png           |  Bin 0 -> 83106 bytes
 .../anki-r3-turn-off-desagradar-front.png          |  Bin 0 -> 19563 bytes
 docs/reports/anki-captures/anki-r3-wait-back.png   |  Bin 0 -> 86863 bytes
 docs/reports/anki-captures/anki-r3-wait-front.png  |  Bin 0 -> 20257 bytes
 docs/reports/anki-media-audit.json                 |  Bin 0 -> 5516 bytes
 docs/reports/anki-r2-notes.json                    |  Bin 0 -> 13925 bytes
 docs/reports/anki-r3-notes.json                    |  Bin 0 -> 17966 bytes
 docs/reports/anki-visual-checklist.md              |  Bin 0 -> 3859 bytes
 docs/reports/golden-benchmark-full-all.json        |  Bin 0 -> 9627 bytes
 docs/reports/golden-benchmark-offline-all.json     |  Bin 0 -> 1805 bytes
 docs/reports/golden-per-case-full-baseline.json    |  Bin 0 -> 1755011 bytes
 docs/reports/lexicon-audit.json                    |  Bin 0 -> 719555 bytes
 docs/reports/r2-anki-visual-audit.md               |  Bin 0 -> 8037 bytes
 docs/reports/r2-multimedia-audit.md                |  Bin 0 -> 5462 bytes
 docs/reports/r3-corpus-r3-bundled.json             |  Bin 0 -> 577732 bytes
 docs/reports/r3-corpus-r3-standard.json            |  Bin 0 -> 1103447 bytes
 docs/reports/r3-evaluator-audit.md                 |  Bin 0 -> 14983 bytes
 docs/reports/r3-failures.json                      |  Bin 0 -> 921550 bytes
 docs/reports/r3-failures.md                        |  Bin 0 -> 61459 bytes
 docs/reports/r3-final-report.md                    |  Bin 0 -> 43583 bytes
 docs/reports/r3-git-state.md                       |  Bin 0 -> 29312 bytes
 docs/reports/r3-mode-bundled-all.json              |  Bin 0 -> 937455 bytes
 docs/reports/r3-mode-bundled-wordnet-all.json      |  Bin 0 -> 942667 bytes
 docs/reports/r3-mode-bundled-yomitan-all.json      |  Bin 0 -> 975464 bytes
 docs/reports/r3-mode-local-all.json                |  Bin 0 -> 424432 bytes
 docs/reports/r3-mode-standard-all.json             |  Bin 0 -> 1737313 bytes
 docs/reports/r3-mode-vip-all.json                  |  Bin 0 -> 2141399 bytes
 docs/reports/r3-modes-matrix.md                    |  Bin 0 -> 6611 bytes
 docs/reports/r3-performance.md                     |  Bin 0 -> 6997 bytes
 docs/reports/r3-review-package.md                  |  Bin 0 -> 9443 bytes
 docs/reports/r3-wsd-audit.md                       |  Bin 0 -> 4736 bytes
 scripts/audit-and-fix-en-dict.ts                   | 1014 +++
 scripts/audit-anki-media.mjs                       |  135 +
 scripts/audit-en-lexicon.ts                        |  238 +
 scripts/build-golden-corpus.ts                     |  723 +++
 scripts/build-r3-independent-corpus.mjs            |  485 ++
 src/app/components/tabs/CardPreview.tsx            |   75 +-
 src/app/components/tabs/CardsTab.tsx               |    7 +-
 src/assets/dictionaries/en-extensions.json         |  Bin 125271 -> 123929 bytes
 src/assets/dictionaries/en.json                    |  Bin 1163739 -> 1204527 bytes
 src/background/anki-connect.ts                     |   33 +
 src/background/anki-model.ts                       |  187 +-
 src/background/capture-orchestrator.ts             |  207 +-
 src/background/enrichment/merge.ts                 |  709 +-
 src/background/enrichment/normalize-definition.ts  |    7 +-
 src/background/enrichment/orchestrator.ts          |  185 +-
 src/background/enrichment/sense.ts                 |  710 ++
 src/background/enrichment/stream.ts                |    4 +
 src/background/enrichment/types.ts                 |   27 +
 src/background/resolve-word.ts                     |    7 +
 src/background/service-worker.ts                   |    2 +
 src/content/nlp/lemma.ts                           |   19 +
 src/content/nlp/tokenize.ts                        |  188 +-
 src/content/ui/SubtitleOverlay.tsx                 |    2 +
 src/content/ui/TranscriptRail.tsx                  |    2 +
 src/content/ui/WordPopover.tsx                     |   30 +-
 src/shared/anki-field-detect.ts                    |    4 +
 src/shared/anki-model.ts                           |  342 +-
 src/shared/cloze.ts                                |  123 +
 src/shared/i18n/cards.ts                           |    2 +
 src/shared/i18n/popover.ts                         |    2 +
 src/shared/pos-hint.ts                             |  183 +-
 src/shared/types.ts                                |   56 +
 tests/e2e/fixtures/player-dual.html                |   17 +-
 tests/e2e/looking-into-save.spec.ts                |  162 +
 tests/e2e/r3-deck-seed.mjs                         |   55 +
 tests/e2e/r3-deck.spec.ts                          |  206 +
 tests/golden/independent-corpus-r3.json            | 5172 +++++++++++++++
 tests/golden/subtitles-corpus.json                 | 6864 ++++++++++++++++++++
 tests/probes/golden-benchmark.probe.ts             |  299 +
 tests/probes/golden-per-case.probe.ts              |  378 ++
 tests/probes/r3-modes.probe.ts                     |  418 ++
 tests/unit/anki-autoprovision.test.ts              |   14 +-
 tests/unit/anki-model-customization.test.ts        |  186 +
 tests/unit/anki-model-v2.test.ts                   |  356 +
 tests/unit/anki-pedagogy-levels.test.ts            |  135 +
 tests/unit/ankiconnect-contract.test.ts            |    4 +
 tests/unit/audit-round12.test.ts                   |   45 +-
 tests/unit/bilingual-gloss-dedupe.test.ts          |  164 +
 tests/unit/card-gloss-quality.test.ts              |   37 +
 tests/unit/cloze-surface-highlight.test.ts         |  119 +
 tests/unit/disambiguation-native-hint.test.ts      |  105 +
 tests/unit/en-dictionary-hygiene.test.ts           |  119 +
 tests/unit/enrichment-orchestrator.test.ts         |   10 +-
 tests/unit/hover-taxonomy-and-bundle.test.ts       |    5 +-
 tests/unit/kivara-template-alignment.test.tsx      |   12 +-
 tests/unit/oral-elision-phrasal.test.ts            |  160 +
 tests/unit/orchestrator-exports.test.ts            |    4 +-
 tests/unit/r3-regression-fixes.test.ts             |  108 +
 tests/unit/r3-semantic-coherence.test.ts           |  293 +
 tests/unit/semantic-coherence.test.ts              |  337 +
 tests/unit/sentence-shape-sense.test.ts            |   96 +
 tests/unit/translation-pos-gate.test.ts            |   12 +-
 158 files changed, 21262 insertions(+), 338 deletions(-)
```

## Por subsistema (archivos modificados/nuevos en R3)

### NLP/sense
- `src/background/enrichment/sense.ts`
- `src/background/enrichment/merge.ts`
- `src/background/enrichment/normalize-definition.ts`
- `src/background/enrichment/orchestrator.ts`
- `src/background/enrichment/types.ts`
- `src/background/enrichment/stream.ts`
- `src/background/resolve-word.ts`
- `src/background/service-worker.ts`
- `src/background/capture-orchestrator.ts`
### Tipos/UI
- `src/shared/types.ts`
- `src/content/ui/WordPopover.tsx`
- `src/content/ui/SubtitleOverlay.tsx`
- `src/content/ui/TranscriptRail.tsx`
- `src/shared/i18n/popover.ts`
### Diccionario
- `src/assets/dictionaries/en.json`
- `scripts/audit-and-fix-en-dict.ts`
### Tests/probes/scripts
- `tests/unit/r3-semantic-coherence.test.ts`
- `tests/unit/r3-regression-fixes.test.ts`
- `tests/unit/orchestrator-exports.test.ts`
- `tests/probes/golden-per-case.probe.ts`
- `tests/probes/r3-modes.probe.ts`
- `tests/e2e/r3-deck.spec.ts`
- `tests/e2e/r3-deck-seed.mjs`
- `tests/e2e/fixtures/player-dual.html`
- `scripts/build-r3-independent-corpus.mjs`
- `tests/golden/independent-corpus-r3.json`
### Informes y evidencia
- `docs/reports/r3-evaluator-audit.md`
- `docs/reports/r3-failures.md` / `r3-failures.json`
- `docs/reports/r3-modes-matrix.md`
- `docs/reports/r3-performance.md`
- `docs/reports/r3-wsd-audit.md`
- `docs/reports/r3-review-package.md`
- `docs/reports/r3-final-report.md`
- `docs/reports/r3-git-state.md`
- `docs/reports/r2-anki-visual-audit.md`
- `docs/reports/r2-multimedia-audit.md`
- `docs/reports/anki-r2-notes.json`
- `docs/reports/anki-r3-notes.json`
- `docs/reports/anki-captures/` (69 archivos: capturas reales Anki Desktop R2/R3 y hojas de contacto)
- `docs/reports/golden-per-case-full-baseline.json`
- `docs/reports/r3-mode-{local,bundled,bundled-wordnet,bundled-yomitan,standard,vip}-all.json`
- `docs/reports/r3-corpus-r3-bundled.json`, `r3-corpus-r3-standard.json`

## Nota de preservación

Los informes originales `golden-benchmark-offline-all.json` y `golden-benchmark-full-all.json` no se modificaron. La primera versión del corpus v1 (`tests/golden/subtitles-corpus.json`, 200 casos) quedó intacta y versionada; el corpus R3 es un archivo nuevo. Los resultados de diagnóstico (fallos por caso, modos, capturas, notas JSON) se conservan en `docs/reports/`. No se borró ningún artefacto útil para dejar limpio el árbol. Los scripts temporales de captura viven fuera del repo (`%TEMP%/kivara`).
