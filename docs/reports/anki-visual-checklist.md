# Checklist de validación visual manual — Anki Desktop (Fase 9)

Estado de la fase: **PENDIENTE DE VALIDACIÓN MANUAL**. El entorno de esta
ronda no permite abrir Anki Desktop ni capturar su render; `modelFieldNames`,
`modelTemplates`, `modelStyling` y `notesInfo` verifican el contrato de datos,
NO la apariencia. No se ha simulado ninguna captura.

Modelo: `KivaraLingo` (18 campos) · Mazo QA: `Kivara QA` (8 notas) ·
`modelStyling` = 6148 bytes idénticos a `buildKivaraModel()`.

## Preparación
1. Abrir Anki Desktop con la colección donde está `KivaraLingo` (AnkiConnect en
   `127.0.0.1:8765`).
2. Herramientas → Gestionar tipos de nota → `KivaraLingo` → confirmar que
   Tarjetas muestra `Card 1` y que el CSS empieza por `.card {`.
3. Abrir el navegador de Anki filtrado por `deck:"Kivara QA"`.

## Por cada nota (ring, bank, run, talk, turn off, piece of cake, id, wait)

### Anverso
- [ ] Superficie blanca (o `#14141b` en modo noche) centrada, borde redondeado
      18 px, sombra suave, ancho máximo ~520 px.
- [ ] Eyebrow `TARGET` con punto índigo; audio de palabra a la derecha cuando
      existe (`ring`, `bank`, `run`, `talk`, `piece of cake`, `id`, `wait`).
- [ ] Palabra/expresión en 30 px negrita; IPA en monoespaciada y **borrosa**
      hasta hover/focus/click (revelado `.kvl-peek`).
- [ ] Caja `CONTEXT` con la oración y la palabra objetivo como pastilla
      `[ … ]` índigo (no debe verse la palabra real ni `{{c1::…}}`).
- [ ] No aparece ninguna definición, traducción, sinónimo ni audio de oración.
- [ ] `turn off`: la pastilla `[ … ]` cubre solo `turn` y deja visible
      `it off` (phrasal separable); el resto de la oración es legible.

### Reverso
- [ ] Cabecera `VOCAB`, palabra, IPA, chip de frecuencia (si existe) y audio de
      palabra en la misma fila sin desbordar.
- [ ] Separador fino y sección `MEANING` con la glosa bilingüe de la escena
      (p. ej. `ring` → `llamada · llamar · sonar · anillo`).
- [ ] Caja punteada `DEFINITION` con la definición inglesa **borrosa** que se
      revela al pasar el ratón o al enfocar con Tab (no depende de hover).
- [ ] Imagen redondeada si la hay (`piece of cake` no tiene imagen: no debe
      quedar hueco ni borde vacío).
- [ ] Caja `IN CONTEXT`: oración con la palabra resaltada en índigo suave,
      audio de oración si existe, y caja punteada `TRANSLATION` con la
      traducción de la frase (también revelable).
- [ ] Filas de extras solo si tienen contenido: `SYNONYMS`, `ANTONYMS`,
      `COLLOCATIONS`, `EXAMPLES`, `ETYMOLOGY`, `MNEMONIC`; las vacías no
      muestran etiqueta.
- [ ] Pie `source` con icono de película (`Stranger Things · S1 E1 · Netflix`).
- [ ] Sin HTML literal (`<b>`, `<img`, `&#39;` visibles como texto).
- [ ] Texto largo (`etymology` de `ring`/`bank`) no rompe el ancho ni tapa el
      resto; el reverso hace scroll dentro de `#answer` sin barra horizontal.

## Modo oscuro
- [ ] Activar modo noche en Anki (Cambiar apariencia / `night_mode`).
- [ ] Fondo `#0b0b10`, shell `#14141b`, texto claro, borde y sombra oscuros.
- [ ] Pastillas, cajas punteadas, chip de frecuencia y resaltado del cloze
      siguen siendo legibles (contraste suficiente).
- [ ] El revelado `.kvl-peek` funciona igual en oscuro.

## Variantes de contenido
- [ ] Tarjeta sin multimedia (`piece of cake`: sin imagen; `turn off`: sin audio
      de palabra) se ve completa y sin huecos.
- [ ] Tarjeta de palabra simple (`wait`), phrasal (`turn off`), idiom
      (`piece of cake`), sigla (`id`).
- [ ] Tarjeta con oración larga o con caracteres especiales (`talk`:
      `talkin'` con apóstrofo escapado correctamente).
- [ ] Reproducción de audio (`[sound:…]`): el botón suena y no desborda.

## Registro
- Fecha/hora:
- Versión de Anki:
- Resultado por nota (OK / defecto + captura):
- Notas del revisor:
