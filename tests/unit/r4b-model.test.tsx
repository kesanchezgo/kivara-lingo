import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import {
  buildKivaraModel,
  KIVARA_MODEL_FIELDS,
  needsKivaraTemplateRepair,
} from '../../src/shared/anki-model';
import { detectFieldSource } from '../../src/shared/anki-field-detect';
import { CardFace } from '../../src/app/components/tabs/CardPreview';

function chromeStub(): void {
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage: async () => ({}),
      onMessage: { addListener() {}, removeListener() {} },
      getURL: (p: string) => p, id: 'test', lastError: null,
    },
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
}

beforeEach(() => {
  chromeStub();
});

describe('R4B KivaraLingo v2 model', () => {
  it('adds the nuance field, auto-maps it to ai-nuance and renders it on the Back', () => {
    expect([...KIVARA_MODEL_FIELDS]).toContain('nuance');
    expect(detectFieldSource('nuance', 'KivaraLingo')).toBe('ai-nuance');
    const model = buildKivaraModel();
    const back = model.cardTemplates[0]!.Back;
    expect(back).toContain('{{#nuance}}');
    expect(back).toContain('{{nuance}}');
    expect(back).toContain('{{/nuance}}');
    expect(model.css).toContain('.kvl-target');
    expect(model.css).toContain('.kvl-nuance');
  });

  it('offers the Word + Sentence front style and keeps the word-only default', () => {
    const wordFront = buildKivaraModel('word').cardTemplates[0]!.Front;
    const sentenceFront = buildKivaraModel('word-sentence').cardTemplates[0]!.Front;
    expect(wordFront).not.toContain('<div class="kvl-sentence">{{sentence}}</div>');
    expect(sentenceFront).toContain('{{#sentence}}');
    expect(sentenceFront).toContain('<div class="kvl-sentence">{{sentence}}</div>');
    expect(sentenceFront).toContain('<div class="kvl-word">{{word}}</div>');
    expect(needsKivaraTemplateRepair(
      buildKivaraModel('word-sentence').cardTemplates[0]!.Back,
      sentenceFront,
      'word-sentence',
    )).toBe(false);
    expect(needsKivaraTemplateRepair(
      buildKivaraModel('word').cardTemplates[0]!.Back,
      wordFront,
      'word-sentence',
    )).toBe(true);
  });

  it('keeps CardPreview 1:1 with nuance and the Word + Sentence front', () => {
    const mapping = {
      ankiUrl: '', deckName: 'QA', modelName: 'KivaraLingo',
      frontStyle: 'word-sentence',
      fieldSources: {
        word: 'selection', sentence: 'cue', nuance: 'ai-nuance',
        bilingual: 'bilingual', translation: 'translation',
      },
    };
    const fields = ['word', 'sentence', 'nuance', 'bilingual', 'translation'];
    const card = {
      word: 'run',
      targetSentence: 'She runs the company.',
      nativeSentence: 'Ella dirige la empresa.',
      translation: 'dirigir',
      bilingual: 'dirigir',
      phonetic: '/rʌn/',
      ai: { nuance: 'dirigir · formal' },
    } as never;
    const front = render(<CardFace side="front" mapping={mapping as never} fields={fields} card={card} />);
    expect(front.container.textContent).toContain('She runs the company.');
    front.unmount();
    const back = render(<CardFace side="back" mapping={mapping as never} fields={fields} card={card} aiOn />);
    expect(back.container.textContent).toContain('dirigir · formal');
    expect(back.container.textContent).toContain('dirigir');
  });

  it('exposes the front-style selector and nuance field in CardsTab', () => {
    const src = readFileSync('src/app/components/tabs/CardsTab.tsx', 'utf8');
    expect(src).toContain("cards.frontStyle");
    expect(src).toContain("frontStyle");
    expect(src).toContain("'nuance'");
  });
});
