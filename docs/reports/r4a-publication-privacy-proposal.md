# R4A — Propuesta separada de publicación y exclusión de artefactos con datos personales

**Estado:** propuesta; no se ha reescrito el historial, no se ha hecho push, no se ha hecho merge y no se ha publicado nada.

## 1. Motivo

El historial existente del repositorio contiene artefactos de auditorías/QA reales que no deben formar parte de una publicación futura: capturas de Anki Desktop, volcados JSON de notas reales y salidas de runtime con rutas absolutas de perfil local. La rama R4A y sus ZIPs de revisión **no incluyen esos artefactos**; esta propuesta describe cómo excluirlos de una publicación futura sin tocar el historial actual sin autorización.

## 2. Rutas/categorías a excluir de cualquier publicación o espejo público

- `docs/reports/anki-captures/**` — capturas de pantalla de Anki/UI real (pueden exponer perfil, mazo, notas o escritorio).
- `docs/reports/anki-r2-notes.json` y `docs/reports/anki-r3-notes.json` — volcados de campos de notas reales.
- `docs/reports/runtime/**` — salidas de auditoría runtime; los ficheros históricos `mv3-enrichment-audit-*.json` contienen rutas absolutas con nombre de perfil de usuario local.
- Cualquier fichero futuro que contenga rutas `C:\Users\<perfil>…`, `/home/<usuario>…`, correos personales, claves BYOK, cookies, perfiles de navegador o notas reales de Anki.
- Artefactos temporales locales no rastreados (`.tmp-*`, `cookies_*`, plantillas de páginas descargadas, `test-results/anki-qa-runs/*`): excluidos de los ZIPs y no deben añadirse al índice.

Los fixtures de proveedores bajo `docs/reports/runtime/fixtures/mw-thesaurus/` y los informes agregados sin datos de usuario pueden conservarse si una revisión automática confirma que no contienen datos personales; la verificación debe ejecutarse sobre el árbol que se vaya a publicar.

## 3. Publicación sin reescribir el historial actual (opción recomendada)

1. Mantener la rama `feat/r4a-lexical-foundations` y el historial actual sin cambios.
2. Construir un **árbol de publicación independiente** (nuevo repositorio o rama huérfana) exportando solo los commits/ficheros permitidos, por ejemplo con un clon espejo temporal y `git filter-repo` sobre ese clon, excluyendo las rutas del punto 2:
   - `git clone --mirror <repo-local> <espejo-temporal>`
   - en el espejo: `git filter-repo --invert-paths --path docs/reports/anki-captures --path docs/reports/anki-r2-notes.json --path docs/reports/anki-r3-notes.json --path docs/reports/runtime`
   - revisar que el árbol filtrado no contenga los patrones sensibles antes de publicar.
3. Publicar únicamente el espejo filtrado, previa autorización expresa del propietario. El repositorio/rama actual permanece intacto y privado.
4. Si en el futuro se acuerda limpiar el historial del repositorio principal, hacerlo solo con autorización explícita, clon espejo y respaldo; no se ejecuta en esta ronda.

## 4. Verificación antes de publicar

- Listar el contenido del ZIP/espejo y confirmar ausencia de `anki-captures`, `anki-r2-notes.json`, `anki-r3-notes.json`, `runtime/**`, perfiles, claves BYOK y `test-results`.
- Escanear texto en busca de rutas de perfil local, correos, tokens (`sk-`, `ghp_`, `AIza`) y cookies; fallar si aparecen.
- Confirmar que los corpus y evaluadores solo contienen datos sintéticos/derivados y las rutas relativas del proyecto.
- Registrar SHA-256 de cada ZIP entregado fuera del repositorio.

## 5. Estado de los ZIPs R4A

Los ZIPs `Kivara-R4A-Code-Review.zip` y `Kivara-R4A-Linguistic-Audit.zip` se generan fuera del repositorio con lista blanca de código/diffs/informes derivados de esta ronda. No se incluye `Kivara-R4A-Anki-Visual-Review.zip` porque no hay capturas reales nuevas autorizadas en R4A. No se incluyen datos personales, credenciales ni perfiles.
