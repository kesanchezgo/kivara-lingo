/**
 * A note type the preview does not draw itself still uses ITS OWN template.
 *
 * The prototype keeps `MODEL_TEMPLATES` (mocks/anki.ts) with the templates of
 * the three note types a learner is most likely to already have — Basic, Cloze
 * and Migaku — and `GenericSide` prefers them over the "first field on the
 * front, the rest on the back" guess. The app kept the guess only, so the
 * preview of a Migaku note drew the WORD where the card shows the SENTENCE and
 * its audio, and the back lost the template's own order.
 *
 * The templates are the published ones (AnkiConnect hands the real
 * `modelTemplates` when it is connected; this is the offline fallback, which is
 * exactly when the preview is all the user has).
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { CardFace } from '../../src/app/components/tabs/CardPreview';
import { MODEL_TEMPLATES } from '../../src/shared/anki-model';

function chromeStub(): void {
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
}

beforeEach(() => { chromeStub(); });

/** A Migaku note: the field order of that note type. */
const MIGAKU_FIELDS = ['word', 'definition', 'sentence', 'audio', 'picture'];
const card = {
  word: 'rat',
  targetSentence: 'The rat runs away.',
  nativeSentence: 'La rata escapa.',
} as never;

const migaku = {
  modelName: 'Migaku',
  deckName: 'Default',
  fieldSources: {
    word: 'selection',
    definition: 'translation',
    sentence: 'cue',
    audio: 'sentence-audio',
    picture: 'frame',
  },
} as never;

describe('MODEL_TEMPLATES', () => {
  it('carries the three note types the learner is most likely to have', () => {
    expect(Object.keys(MODEL_TEMPLATES).sort()).toEqual(['Basic', 'Cloze', 'Migaku']);
    // The published templates, verbatim (`{{cloze:Text}}` is what draws the gap).
    expect(MODEL_TEMPLATES.Basic).toEqual({
      front: '{{Front}}',
      back: '{{FrontSide}}<hr id=answer>{{Back}}',
    });
    expect(MODEL_TEMPLATES.Cloze.front).toBe('{{cloze:Text}}');
    expect(MODEL_TEMPLATES.Migaku.front).toBe('{{sentence}}<br>{{audio}}');
  });
});

describe('CardFace · a known model uses its own template', () => {
  it('draws the Migaku front as the sentence + audio, not as the word', () => {
    const { container } = render(
      <CardFace side="front" mapping={migaku} fields={MIGAKU_FIELDS} card={card} />,
    );
    expect(container.textContent).toContain('The rat runs away.');
    expect(container.textContent, 'the word is not the front of a Migaku card').not.toContain('rat —');
    // The front is the sentence and nothing else: no definition on this side.
    expect(container.textContent).not.toContain('La rata escapa.');
  });

  it('draws the Migaku back in the template’s order', () => {
    const { container } = render(
      <CardFace side="back" mapping={migaku} fields={MIGAKU_FIELDS} card={card} />,
    );
    const text = container.textContent ?? '';
    // FrontSide first, then word → definition → picture (the template's order).
    const at = (needle: string) => text.indexOf(needle);
    expect(at('The rat runs away.'), 'the front side repeats on the back').toBeGreaterThanOrEqual(0);
    expect(at('La rata escapa.'), 'the definition is on the back').toBeGreaterThan(at('The rat runs away.'));
    expect(container.querySelector('hr'), 'the template’s <hr id=answer> is drawn').toBeTruthy();
  });

  it('still guesses for a model it has no template for', () => {
    const unknown = {
      modelName: 'MiTipoDeNota',
      deckName: 'Default',
      fieldSources: { Uno: 'selection', Dos: 'translation' },
    } as never;
    const { container } = render(
      <CardFace side="front" mapping={unknown} fields={['Uno', 'Dos']} card={card} />,
    );
    expect(container.textContent, 'first field on the front').toContain('rat');
  });
});
