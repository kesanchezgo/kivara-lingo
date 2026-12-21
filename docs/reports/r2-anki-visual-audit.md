# Ronda 3 — Evidencia visual REAL de Anki Desktop (mazo `Kivara QA R2`)

Fecha de captura: 2026-12-20/21 (hora local). Entorno: Anki Desktop en
Windows, perfil local `Kevin`, AnkiConnect v6 en `127.0.0.1:8765`.
Capturas tomadas de la **ventana Preview real de Anki** (Browser → `Ctrl+Shift+P`),
recortadas a la ventana Preview (582×1361 px). No se respondió/grabó ninguna
tarjeta: no se alteró el historial ni la programación. No se modificó el mazo
`Kivara QA R2`; solo lecturas AnkiConnect (`findNotes`, `notesInfo`,
`findCardIds`, `guiBrowse`, `guiSelectCard`) y Preview de solo lectura.

Las capturas de depuración de pantalla completa (que podían incluir otras
ventanas personales) se borraron; solo se conservan recortes de la ventana
Preview de Anki en `docs/reports/anki-captures/`.

## Archivos de evidencia (reales, no generados por IA)

- Claro, anverso/reverso de las 8 tarjetas:
  `anki-r2-{ring,bank,run,talk,turn-off,piece-of-cake,id,wait}-{front,back}-light.png`
- Oscuro, anverso/reverso de las 8 tarjetas:
  `anki-r2-{ring,bank,run,talk,turn-off,piece-of-cake,id,wait}-{front,back}-dark.png`
- `ring` con definición y traducción reveladas (tema claro; hover real):
  `anki-r2-ring-back-definition-revealed.png` ("A phone call.") y
  `anki-r2-ring-back-translation-revealed.png` ("Llámame esta noche."). El
  revelado en oscuro se verificó visualmente durante la captura y se volverá a
  capturar como archivo `-dark-revealed` si la sesión de Anki vuelve a modo
  noche; las capturas `-dark.png` de anverso/reverso sí están guardadas.
- Hoja de contacto de verificación de etiquetas: `_sheet-light.jpg` (no es
  evidencia primaria; sirve para comprobar que cada archivo corresponde a su
  palabra).
- Datos de campos y distribución: `docs/reports/anki-r2-notes.json` y
  `docs/reports/anki-media-audit.json`.

## Verificación archivo ↔ palabra

Cada captura se tomó seleccionando la única tarjeta con `guiSelectCard` antes
de abrir Preview (tras un primer intento con selección heredada que produjo
nombres cruzados, se detectó y se rehízo todo el lote con selección explícita;
las capturas erróneas antiguas se eliminaron). La hoja de contacto confirma:
ring, bank, run, talk, turn off, piece of cake, id, wait en su archivo correcto.

## Observaciones por tarjeta (datos R2 reales)

| Tarjeta | Anverso (real) | Reverso (real) | Defectos observados |
|---|---|---|---|
| **ring** "Give me a ring tonight." | `TARGET`, audio, `ring`, IPA borrosa, contexto `Give me a [ … ] tonight.` | `MEANING: llamada · llamar · sonar · anillo`; definición `A phone call.` (revelada); imagen anillo de diamantes; `TRANSLATION: Llámame esta noche.` (revelada); ejemplo `Give me a ring tonight.`; fuente Netflix; chip Frecuente | **Mezcla de sentidos en MEANING** (`anillo`); **imagen de joyería contradice** la aceición telefónica; definición y traducción correctas |
| **bank** "Meet me by the river bank." | `TARGET`, audio, `bank`, IPA, contexto `[ … ]` | `MEANING: orilla · ribera · banco · contar con`; definición `The land alongside a river or lake.`; imagen bolsa de arpillera `BANK` con dólares; sin ejemplos; etimología financiera (`banque`, `moneychanger's bench`); fuente Netflix | **Mezcla de sentidos**; **imagen financiera contradice** la aceición río; **etimología financiera**; traducción y definición correctas |
| **run** "She runs the company." | `TARGET`, audio, `run`, IPA, contexto `She [ … ] the company.` | `MEANING: dirigir · gestionar · administrar · funcionar · quedarse sin · correr`; definición `To manage or control.`; imagen corredor en pista; colocaciones `run fast, run home`; ejemplos `She ran home.`, `…didn't run the qualifying time.`; etimología de movimiento | **Mezcla de sentidos**; **imagen y colocaciones/ejemplos de movimiento** contradicen la aceición dirigir |
| **talk** "What are you talkin' about?" | `TARGET`, audio, `talk`, IPA, contexto con `talkin’` (apóstrofo escapado) | `MEANING: hablar · conversar · charla`; definición `(transitive) To speak (a certain language).`; imagen charla TED; ejemplos con `have a talk`, `talk big money`, `talk holidays` | **Definición de lengua equivocada** para "talk about"; imagen genérica de charla (compatible pero no específica); ejemplos no siempre de hablar sobre algo |
| **turn off** "Can you turn it off?" | `TARGET`, audio de palabra ausente, `turn off`, contexto `Can you [ … ] it off?` (pastilla solo sobre `turn`) | `MEANING: apagar · salir de · desagradar`; definición `To switch off a device.`; **imagen de mujer en ropa interior/blanca y negra**; sin audio de palabra; sin audio de oración; sin etimología | **Imagen sin relación semántica** (ni dispositivo ni disgusto); **MEANING mezcla sentidos**; falta audio de palabra |
| **piece of cake** "The exam was a piece of cake." | `TARGET`, audio, `piece of cake`, contexto enmascarado | `MEANING: pan comido · (idiom) muy fácil`; definición `Something very easy to do.` (breve, correcta); **sin imagen** (no deja hueco); ejemplos correctos; sin etimología | Sin imagen (ausencia, no error); `(idiom) muy fácil` es alternativa aceptable; definición breve ya correcta en R2 capturada |
| **id** "Show your I.D. please." | `TARGET`, audio, `id`, IPA, contexto `Show your I.D. please.` | `MEANING: identificación · documento de identidad`; definición `An identification card or document.`; imagen mujer mostrando tarjeta de identificación; etimología `idem`; sin audio de oración | Correcta en campos mostrados; imagen compatible |
| **wait** "Wait 'til tomorrow." | `TARGET`, audio, `wait`, IPA, contexto `[ … ] 'til tomorrow.` | `MEANING: esperar · espera · retraso`; definición `(intransitive) To delay movement or action until some event or time.`; imagen B/N persona apoyada en pared; sinónimo `time wasted`; ejemplos `to wait dinner`, `to wait one's turn`, `She used to wait in this joint.`, `They lay in wait for the patrol.`; etimología de vigilar/guardar | **Sinónimo `time wasted` y ejemplos no representativos**; MEANING con nominales (`espera`, `retraso`); imagen genérica ilustrativa (no es frame de escena) |

## Distribución de campos (8 notas, 18 campos)

`docs/reports/anki-r2-notes.json` — no vacíos / 8:
`word 8`, `phonetic 6`, `sentence 8`, `translation 8`, `bilingual 8`,
`monolingual 8`, `picture 7` (falta `piece of cake`), `sentence audio 0`,
`word audio 7` (falta `turn off`), `cloze 8`, `source 8`, `frequency 7`,
`synonyms 2`, `antonyms 0`, `collocations 1`, `examples 6`, `etymology 4`,
`mnemonic 0`.

## CardPreview vs Anki Desktop

`CardPreview` (`src/app/components/tabs/CardPreview.tsx`) dibuja los mismos
campos con la misma jerarquía visual (`TARGET` + audio + IPA borrosa + contexto;
`VOCAB`, `MEANING`, `DEFINITION`, imagen, `IN CONTEXT`, `TRANSLATION`, filas
extras condicionales, fuente). El render real de Anki confirma que la
plantilla `.kvl-shell` produce el mismo diseño claro/oscuro, el mismo
enmascarado `[ … ]` y el revelado por hover/focus (`.kvl-peek`) sin depender
de JavaScript. Diferencia de fidelidad: Anki muestra los archivos multimedia
reales almacenados y su Preview es el render final del modelo `KivaraLingo`
(18 campos); `CardPreview` es una reconstrucción React de la misma información
para el panel, no un render del motor de plantillas de Anki. Los defectos de
contenido R2 (MEANING mezclado, imágenes de otra aceición) aparecen en ambos
porque ambos consumen los mismos campos; no son defectos de CSS.

## Comparación con `Kivara QA` y preservación

El mazo `Kivara QA` anterior permanece en la colección (2 tarjetas nuevas en
la lista de mazos); `Kivara QA R2` conserva sus 8 notas. No se creó ni modificó
ninguna nota en R2 durante esta auditoría. La fuente de las notas R2 dice
`Stranger Things · S1 E1 · Netflix`, pero las oraciones son QA sintéticas y
las imágenes son imágenes de proveedor de enriquecimiento (nombre
`kivara_<word>_img_<ts>.jpg`), **no fotogramas reales de la escena**.
