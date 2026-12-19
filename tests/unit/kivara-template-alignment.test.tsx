/**
 * Bloque 5 — CardPreview ↔ KivaraLingo en Anki, 1:1:
 *  - la plantilla real usa clases .kvl-* con jerarquía claro/night y el
 *    Back conserva el orden que el preview enseña;
 *  - el repair detecta la plantilla pre-clases (a8b24eb) y la actualiza;
 *  - TemplateSide interpreta condicionales {{#F}}…{{/F}} / {{^F}}…{{/F}}
 *    de plantillas reales sin pintar separadores huérfanos.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import React from 'react';
import { CardFace, TemplateSide } from '../../src/app/components/tabs/CardPreview';
import { buildKivaraModel, needsKivaraTemplateRepair } from '../../src/shared/anki-model';

beforeEach(() => {
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: async () => ({}), onMessage: { addListener() {}, removeListener() {} }, getURL: (p: string) => p, id: 'test', lastError: null },
    storage: {
      sync: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      session: { get: async () => ({}), remove: async () => {} },
      onChanged: { addListener() {}, removeListener() {} },
    },
    i18n: { getUILanguage: () => 'es' },
    permissions: { contains: async () => true, getAll: async () => ({ origins: [], permissions: [] }) },
    tabs: { query: async () => [], sendMessage: async () => ({}), onRemoved: { addListener() {} } },
    commands: { getAll: async () => [] },
    action: {},
  });
});

describe('buildKivaraModel — clases .kvl-* alineadas', () => {
  it('Front/Back usan las clases del contrato y CSS claro/night', () => {
    const model = buildKivaraModel();
    const front = model.cardTemplates[0]?.Front ?? '';
    const back = model.cardTemplates[0]?.Back ?? '';
    expect(front).toContain('kvl-shell');
    expect(back).toContain('kvl-shell');
    expect(back).toContain('kvl-meaning');
    expect(back).toContain('kvl-box');
    expect(back).toContain('kvl-cloze-back');
    expect(model.css).toContain('.kvl-shell');
    expect(model.css).toContain('.kvl-meaning');
    expect(model.css).toContain('.night_mode .kvl-shell');
  });

  it('el repair detecta la plantilla sin clases (build a8b24eb)', () => {
    const legacy = '{{FrontSide}}<hr id="answer">{{#bilingual}}{{bilingual}}{{/bilingual}}';
    expect(needsKivaraTemplateRepair(legacy)).toBe(true);
    const current = buildKivaraModel().cardTemplates[0]?.Back ?? '';
    expect(needsKivaraTemplateRepair(current)).toBe(false);
  });

  it('el repair detecta un Front sin .kvl-shell aunque el Back esté al día', () => {
    const currentBack = buildKivaraModel().cardTemplates[0]?.Back ?? '';
    const legacyFront = '{{word}}{{#phonetic}}x{{/phonetic}}';
    expect(needsKivaraTemplateRepair(currentBack, legacyFront)).toBe(true);
    expect(needsKivaraTemplateRepair(currentBack, buildKivaraModel().cardTemplates[0]?.Front)).toBe(false);
  });
});

describe('TemplateSide — condicionales reales', () => {
  const card = {
    word: 'rat',
    targetSentence: 'The rat runs.',
    nativeSentence: '',
  } as never;
  // FieldOf mínimo: Audio vacío, Front con valor.
  const v = ((field: string) => (field === 'Front'
    ? { kind: 'text', text: 'rat' }
    : { kind: 'empty', text: '' })) as never;

  it('{{#Audio}}…{{/Audio}} con Audio vacío no pinta el bloque ni el separador', () => {
    const { container } = render(
      <TemplateSide
        tpl={'{{Front}}<hr id=answer>{{#Audio}}<br>{{Audio}}{{/Audio}}{{#Back}}{{Back}}{{/Back}}'}
        frontTpl={'{{Front}}'}
        side="back"
        v={v}
        card={card}
      />,
    );
    expect(container.textContent).not.toContain('{{#Audio}}');
    expect(container.textContent).not.toContain('{{/Audio}}');
    // Sin Audio, el <br> huérfano del bloque tampoco debe aparecer como texto.
    expect(container.querySelectorAll('br')).toHaveLength(0);
  });

  it('{{^Audio}}…{{/Audio}} se muestra solo cuando el campo está vacío', () => {
    const { container } = render(
      <TemplateSide
        tpl={'{{^Audio}}sin audio{{/Audio}}'}
        frontTpl={'{{Front}}'}
        side="back"
        v={v}
        card={card}
      />,
    );
    expect(container.textContent).toContain('sin audio');
  });
});
