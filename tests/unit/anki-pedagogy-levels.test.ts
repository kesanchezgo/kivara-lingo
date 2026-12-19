/**
 * Fase 7 — auditoría pedagógica y visual del modelo `KivaraLingo`.
 *
 * Tres niveles de información, sin ficha enciclopédica:
 *  - NIVEL 1 (recuperación): palabra/expresión, audio de palabra, IPA
 *    revelable, oración con cloze enmascarado.
 *  - NIVEL 2 (comprensión): significado contextual, definición compatible,
 *    oración resaltada, traducción, imagen, audio de oración, fuente.
 *  - NIVEL 3 (profundización opcional): frecuencia, sinónimos, antónimos,
 *    colocaciones, ejemplos, etimología, mnemotecnia — cada uno solo si
 *    tiene contenido ({{#campo}}…{{/campo}}).
 *
 * Comprueba también:
 *  - el anverso nunca filtra la respuesta (ni {{monolingual}}, ni {{bilingual}},
 *    ni {{translation}}, ni audio de oración);
 *  - el revelado funciona sin hover (el estado enmascarado es legible y el
 *    contenido está en el DOM, no oculto con display:none);
 *  - los campos vacíos no dejan contenedores visibles (secciones condicionales);
 *  - escape/saneamiento: el HTML de diccionario que llega a un campo ya pasó
 *    por `escField` en el orquestador; la plantilla no re-escapa ni inyecta;
 *  - campos largos: el reverso tiene contenedor con scroll (`#answer`), no
 *    rompe el layout.
 */
import { describe, expect, it } from 'vitest';
import { buildKivaraModel, KIVARA_MODEL_FIELDS, needsKivaraStylingRepair, needsKivaraTemplateRepair } from '../../src/shared/anki-model';

const model = buildKivaraModel();
const front = model.cardTemplates[0]!.Front;
const back = model.cardTemplates[0]!.Back;
const css = model.css;

describe('Fase 7 — tres niveles de información', () => {
  it('NIVEL 1 en el anverso: palabra, audio de palabra, IPA revelable y contexto enmascarado', () => {
    expect(front).toContain('<div class="kvl-word">{{word}}</div>');
    expect(front).toContain('{{#word audio}}');
    expect(front).toContain('kvl-ipa kvl-peek" tabindex="0">{{phonetic}}');
    expect(front).toContain('kvl-cloze-front">{{cloze}}');
    // La máscara CSS convierte el <b> en [ … ] sin JavaScript.
    expect(css).toMatch(/\.kvl-cloze-front b::after\s*\{[^}]*content:\s*"\[ … \]"/);
  });

  it('NIVEL 2 en el reverso: significado, definición, oración, traducción, imagen, audio, fuente', () => {
    for (const marker of [
      '{{bilingual}}', '{{monolingual}}', '{{picture}}', '{{sentence audio}}',
      '{{translation}}', '{{source}}',
    ]) {
      expect(back, marker).toContain(marker);
    }
    expect(back).toContain('{{#sentence audio}}');
    expect(back).toContain('kvl-source');
  });

  it('NIVEL 3 opcional: cada extra va condicional y solo si existe', () => {
    for (const field of ['frequency', 'synonyms', 'antonyms', 'collocations', 'examples', 'etymology', 'mnemonic']) {
      expect(back, field).toContain(`{{#${field}}}`);
      expect(back, field).toContain(`{{/${field}}}`);
    }
    expect(back).toContain('kvl-chip">{{frequency}}');
  });

  it('todos los campos canónicos tienen un hueco en la plantilla (sin campos muertos)', () => {
    const combined = front + back;
    const missing = KIVARA_MODEL_FIELDS.filter((field) => !combined.includes(`{{${field}}}`) && !combined.includes(`{{#${field}}}`));
    // `sentence` se usa como fallback {{^cloze}}{{#sentence}} y el resto directo.
    expect(missing).toEqual([]);
  });

  it('el anverso nunca filtra la respuesta', () => {
    for (const forbidden of ['{{monolingual}}', '{{bilingual}}', '{{translation}}', '{{sentence audio}}', '{{examples}}', '{{synonyms}}']) {
      expect(front, forbidden).not.toContain(forbidden);
    }
  });

  it('el revelado no depende de hover: el contenido está en el DOM y es enfocable', () => {
    expect(css).toMatch(/\.kvl-peek\s*\{[^}]*filter:\s*blur/);
    expect(css).toMatch(/\.kvl-peek:hover,\s*\.kvl-peek:active,\s*\.kvl-peek:focus,\s*\.kvl-peek:focus-visible\s*\{[^}]*filter:\s*none/);
    expect(css).not.toMatch(/\.kvl-peek[^}]*display:\s*none/);
    // Tacto/teclado: los elementos revelables son enfocables (tabindex=0).
    expect(back).toContain('kvl-mono kvl-peek" tabindex="0"');
    expect(back).toContain('kvl-translation-body kvl-peek" tabindex="0"');
    expect(front).toContain('kvl-ipa kvl-peek" tabindex="0"');
    expect(back).toContain('kvl-peek" tabindex="0">{{monolingual}}');
    expect(back).toContain('kvl-peek" tabindex="0">{{translation}}');
  });

  it('el reverso tiene contenedor con scroll para contenido largo y ancho acotado', () => {
    expect(back).toContain('id="answer"');
    expect(css).toMatch(/\.kvl-shell\s*\{[^}]*max-width:\s*520px/);
  });

  it('los campos vacíos no dejan secciones ni etiquetas visibles', () => {
    // Las etiquetas viven DENTRO de los condicionales.
    const conditionalLabels: Array<[string, string]> = [
      ['bilingual', 'MEANING'],
      ['monolingual', 'DEFINITION'],
      ['translation', 'TRANSLATION'],
      ['source', 'kvl-source'],
    ];
    for (const [field, label] of conditionalLabels) {
      const start = back.indexOf(`{{#${field}}}`);
      const end = back.indexOf(`{{/${field}}}`, start);
      expect(start, field).toBeGreaterThanOrEqual(0);
      expect(back.slice(start, end), field).toContain(label);
    }
  });

  it('estilos de diseño acordados presentes: claro, oscuro, índigo, separadores, radios', () => {
    expect(css).toMatch(/\.kvl-shell\s*\{[^}]*border-radius:\s*18px/);
    expect(css).toMatch(/\.night_mode\s+\.kvl-shell\s*\{/);
    expect(css).toContain('#6366f1');
    expect(css).toMatch(/\.kvl-sep\s*\{[^}]*height:\s*1px/);
    expect(css).toMatch(/\.kvl-pic img\s*\{[^}]*border-radius:\s*12px/);
    expect(css).toMatch(/\.kvl-dashed\s*\{[^}]*border:\s*1px dashed/);
  });

  it('la plantilla no ejecuta HTML ajeno ni re-escapa el cloze ya escapado', () => {
    // Los campos se escapan en el orquestador (`escField`); la plantilla solo
    // inserta marcado propio (kvl-*) y referencias {{campo}}. Ningún <script>.
    expect(front.toLowerCase()).not.toContain('<script');
    expect(back.toLowerCase()).not.toContain('<script');
    expect(back.toLowerCase()).not.toContain('onerror=');
    expect(back.toLowerCase()).not.toContain('onload=');
  });

  it('el modelo sigue siendo no-Cloze y la plantilla no contiene {{c1::}} literal', () => {
    expect(model.isCloze).toBe(false);
    expect(front).not.toContain('{{c1::');
    expect(back).not.toContain('{{c1::');
  });

  it('helpers de reparación coherentes con la plantilla canónica', () => {
    expect(needsKivaraTemplateRepair(back, front)).toBe(false);
    expect(needsKivaraStylingRepair(css)).toBe(false);
  });
});
