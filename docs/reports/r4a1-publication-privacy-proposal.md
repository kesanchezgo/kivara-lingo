# Kivara Lingo — R4A.1: propuesta separada de publicación y exclusión de artefactos con datos personales

**Estado:** propuesta; no se ha reescrito el historial, no se ha hecho push, no se ha hecho merge y no se ha publicado nada. Los ZIPs R4A.1 se generan solo en local fuera del repositorio.

## 1. Motivo

El historial existente (incluidas rondas R2/R3 y el commit R4A `1549e3bc`) contiene artefactos de auditorías/QA reales que no deben formar parte de una publicación futura: capturas de Anki Desktop, volcados JSON de notas reales, salidas de runtime con rutas absolutas de perfil local y, en esta ronda, manifiestos locales de QA real (`test-results/anki-qa-runs/*.json`). Nada de esto se incluye en los ZIPs R4A.1.

## 2. Rutas/categorías a excluir de cualquier publicación o espejo público

- `docs/reports/anki-captures/**` — capturas de pantalla de Anki/UI real.
- `docs/reports/anki-r2-notes.json` y `docs/reports/anki-r3-notes.json` — volcados de campos de notas reales.
- `docs/reports/runtime/**` — salidas de auditoría runtime; los históricos `mv3-enrichment-audit-*.json` contienen rutas absolutas con nombre de perfil local.
- `test-results/**` (incluidos `test-results/anki-qa-runs/*.json`) — manifiestos y artefactos locales de Playwright/QA; aunque solo contienen IDs y nombres de mazo QA, se excluyen de publicación.
- Cualquier fichero futuro con rutas `C:\Users\<perfil>…`, `/home/<usuario>…`, correos personales, claves BYOK, cookies, perfiles de navegador o notas reales de Anki.
- Artefactos temporales locales no rastreados (`.tmp-*`, `cookies_*`, fixtures descargados): excluidos de los ZIPs y no deben añadirse al índice.

## 3. Publicación sin reescribir el historial actual (opción recomendada)

1. Mantener `feat/r4a-lexical-foundations` y todo el historial actual sin cambios (prohibido merge/push/rebase/amend/reset --hard sin autorización explícita).
2. Construir un árbol de publicación independiente (nuevo repo o rama huérfana) exportando solo commits/ficheros permitidos desde un clon espejo temporal, por ejemplo:
   - `git clone --mirror <repo-local> <espejo-temporal>`
   - en el espejo: `git filter-repo --invert-paths --path docs/reports/anki-captures --path docs/reports/anki-r2-notes.json --path docs/reports/anki-r3-notes.json --path docs/reports/runtime --path test-results`
   - revisar el árbol filtrado y sus diffs antes de publicar.
3. Publicar únicamente el espejo filtrado, previa autorización expresa del propietario. El repositorio/rama actual permanece intacto y privado.
4. Si se decidiera limpiar el historial del repo principal, hacerlo solo con autorización explícita, clon espejo y respaldo; no se ejecuta en esta ronda.

## 4. Verificación antes de publicar

- Listar el contenido de cada ZIP/espejo y confirmar ausencia de `anki-captures`, `anki-r2-notes.json`, `anki-r3-notes.json`, `runtime/**`, `test-results/**`, perfiles, claves BYOK y cookies.
- Escanear texto por rutas de perfil local, correos, tokens (`sk-`, `ghp_`, `AIza`) y cookies; fallar si aparecen.
- Confirmar que corpus, evaluadores y held-out solo contienen datos sintéticos/derivados y rutas relativas del proyecto.
- Registrar SHA-256 de cada ZIP entregado fuera del repositorio (`SHA256SUMS.txt`).

## 5. Estado de los ZIPs R4A.1

`Kivara-R4A1-Code-Review.zip` y `Kivara-R4A1-Linguistic-Audit.zip` se generan fuera del repositorio con lista blanca de código/diffs/informes derivados de esta ronda. Los diffs publicados en el ZIP omiten las rutas sensibles anteriores (`docs/reports/anki-captures/**`, `docs/reports/anki-*-notes.json`, `docs/reports/runtime/**`, `test-results/**`) y lo indican explícitamente en su manifiesto. No se incluyen datos personales, credenciales, perfiles ni notas reales del usuario.
