# Kivara Lingo — R4A.2: micro-parche de cierre pre-merge

**Rama:** `feat/r4a-lexical-foundations` · **Base:** `c4509c04ef2d8d6bb9c2ea43aea5c8e45b358cf3` · **Commit de código:** `9bf9d0a`.
Sin `push`, `merge` a `main`, `rebase`, `amend`, `reset --hard` ni reescritura de historial. No se tocaron notas ni mazos reales de Anki en esta ronda.

## 1. Correcciones aplicadas

1. **IPA no corta la búsqueda por lema (`src/content/nlp/yomitan.ts`)**
   - Las filas IPA se buscan solo en `filtered` (packs habilitados; nunca `tmp-*` ni packs deshabilitados).
   - Si un candidato solo tiene IPA (`running`), se guarda como `fallbackIpa` y el bucle sigue hasta el lema (`run`); al encontrar definiciones primarias se superpone la lectura o se devuelve el fallback IPA solo si ningún candidato tiene definiciones.
   - Prueba: `r4a1-dict-install.test.ts` — `lookupYomitanTerm('running','en')` con IPA en `running` + bilingüe en `run` devuelve `translation: 'correr'`, `phonetic: '/ˈɹʌnɪŋ/'`; un pack IPA deshabilitado no aporta lectura ni devuelve `pack: undefined`.

2. **Permisos HTTPS manuales (`src/shared/host-permissions.ts`, `src/app/components/tabs/DictPacksSection.tsx`)**
   - `originsForPackUrl` solo pide orígenes cuando el host está cubierto por `manifest.json → optional_host_permissions` o por `providerHosts('packs:cdn')`. `https://huggingface.co/...` devuelve `[]`; `https://pub-xxx.r2.dev/...` devuelve `packs:cdn`.
   - `DictPacksSection` aplica `needsPackPermission` solo si `originsForPackUrl(trimmed).length > 0` (catálogo R2); las URLs manuales externas no quedan bloqueadas por el callout de permisos.
   - Prueba: `r4a1-dict-install.test.ts` actualizado con `getManifest().optional_host_permissions`, `huggingface.co → []` y `r2.dev → packs:cdn`.

3. **Progreso en páginas `chrome-extension://` y orden de error (`src/background/service-worker.ts`, `src/onboarding/steps/DictStep.tsx`)**
   - Si el sender es `chrome-extension://` o `tabId === undefined`, `DICT_PACK_PROGRESS` se emite por `chrome.runtime.sendMessage`; para content scripts sigue por `chrome.tabs.sendMessage(tabId, ...)`.
   - En `DictStepRowStatus`, el bloque `status === 'error'` se evalúa antes del spinner/progress, de modo que un evento de error con `progress` adjunto no deja un spinner infinito.
   - Pruebas: `sw-dictpack-response-init.test.ts` (sender extensión con `tabId` usa runtime; sender content usa tabs) y `r4a2-dictstep-status.test.tsx` (error con progress no muestra spinner; descarga normal sí).

4. **`heldCue` al guardar tarjeta en AutoPause (`src/content/ui/useStudyPlayback.ts`, `src/content/ui/App.tsx`, `src/content/platform-adapters/generic-html5.ts`)**
   - `useStudyPlayback` separa `disabled` (extensión apagada: llama `clearHeld()`) de `capturing`/`suspended` (captura temporal: congela ticks/rate pero conserva `heldCue` y `heldCueIndex`).
   - `App` pasa `disabled: !enabled` y `capturing: captureView !== null`.
   - `generic-html5.ts` recalcula en `seeked` con `video.paused` desde `lastStartedCue(fullTrack(), video.currentTime * 1000)` en lugar de retener el `currentActiveCue` anterior.
   - Pruebas: `r4a1-autopause-held-cue.test.ts` (guardar tarjeta/capturing conserva `heldCue`; `disabled` lo limpia) y `r4a1-autopause-adapters.test.ts` (seek manual en pausa actualiza al cue de destino).

5. **Fuga de `alternativeTranslations` en `entry.bilingual` y falsos `high` (`src/background/enrichment/merge.ts`, `src/background/enrichment/sense.ts`, `src/content/nlp/lexical-target.ts`, `tests/e2e/r3-deck.spec.ts`)**
   - `senseLedMain` también se activa cuando `compatibleTranslations.length > 0 && alternativeTranslations.length > 0`; el campo bilingüe no vuelve a mezclar alternativas separadas por POS.
   - Se elimina la rama comodín `right\s+(?!...)[a-z]+\b` del dominio `correct`; se usa una lista de sustantivos de corrección/elección (`answer`, `choice`, `way`, `decision`, `address`, `path`, ...). `Stay in the right lane.` no activa `correct` y mantiene confianza `low`.
   - `validateTargetSpans` no acepta `p.startsWith(t)` cuando `t.length < 3` (evita `Turn` + `of` como `turn off`).
   - Guard `expect(changedTargetsGuard(reusedExpected, TARGETS)).toBe(true)` en `r3-deck.spec.ts`.
   - Pruebas nuevas en `r4a1-block-d.test.ts`, `r4a1-block-e.test.tsx`, `r4a1-block-g.test.ts` y `r4a1-dict-install.test.ts`; `DictStepRowStatus` cubierto por `r4a2-dictstep-status.test.tsx`.

## 2. Puertas finales

| Puerta | Comando | Resultado |
|---|---|---|
| Vitest unitario | `pnpm test` | **exit 0** · 379 archivos / 3080 pruebas verdes |
| TypeScript | `pnpm typecheck` | **exit 0** |
| ESLint estricto | `npx eslint --max-warnings=0 ...` | **exit 0** · 0 warnings / 0 errors |
| Knip | `pnpm knip` | **exit 0** · avisos preexistentes de tipos exportados |
| Build producción | `pnpm build` | **exit 0** · SW no-dict **449235 / 449248 bytes** (13 bytes de margen) |
| Probes v4.1 + matrices | `pnpm test:probe` | **exit 0** · 8 archivos / 68 pruebas |
| E2E audio | `pnpm test:e2e:audio` | **exit 0** · 4 passed |
| E2E specs tocadas | `KIVARA_E2E=1 playwright test r4a1-caption-stability study-playback netflix-owned-chrome` | **exit 0** · 22 passed |

## 3. Delta lingüístico R4A.1 → R4A.2 (evaluador v4.1)

| Corpus | GlossLeak | StrictJoint | Otros |
|---|---:|---:|---|
| V1 (200) | 12 → **1** (-11) | 53 → **53** (0) | traducción 128, definición 53, joint 53/65, clozeExact 173, MWE 65/9/3/123 sin cambios |
| R3 (119) | 14 → **1** (-13) | 42 → **45** (+3) | traducción 67, definición 71, joint 52/112, clozeExact 119, MWE 20/1/1/97 sin cambios |
| Held-out (21) | 0 → **0** | 21/21 → **21/21** | 21/21 traducción/definición/clozeExact |

La caída de `glossLeak` era el efecto esperado de no volcar `alternativeTranslations` en `entry.bilingual`. En R3 sube además `strictJoint` (+3); en V1 las filas desbloqueadas de glossLeak siguen sin cumplir otros criterios de `strictJoint` (definición/lema/lookupKey), por lo que su valor no sube aunque el glossLeak baje. Comparativa actualizada en `docs/reports/r4a1-v4-comparison.{json,md}` y auditoría en `docs/reports/r4a1-linguistic-audit.{json,md}` (etiquetadas R4A.2).

## 4. Verificación y límites

- **Verificado:** Vitest/typecheck/ESLint/Knip/build producción/probes (bundled y red)/audio E2E/specs E2E tocadas en Chromium de Playwright con extensión compilada. La spec `r4a1-caption-stability` espera de forma determinista a que se asiente la fila de traducción pendiente (misma carrera de red ya estabilizada en `netflix-owned-chrome`), sin cambiar el contrato de anclaje del subtítulo.
- **No ejecutado en R4A.2:** suite E2E completa (sí en R4A.1 sobre el commit anterior), prueba manual en Chrome de escritorio, sitios de streaming reales, ni QA real de Anki (no se debía tocar la colección del usuario en este micro-parche; el QA real de R4A.1 permanece documentado en `r4a1-final-report.md`).
- **Límites que persisten:** quedan 1 fila de glossLeak en V1 y 1 en R3; `strictJoint` V1 sigue en 53/200 por anotaciones históricas no mutadas; 3 FN reales de MWE en V1 y 1 en R3; la calibración semántica es heurística (dominio/POS/evidencia), no un juez humano; el held-out fue construido por el mismo agente y requiere revisión independiente.
