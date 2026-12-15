/**
 * Bug 2 — the UI store must repair field mappings itself: a Basic mapping
 * persisted with `Back: 'manual'` (the old detector's bug) must hydrate as
 * `bilingual` with `fieldRulesVersion: 2`, or editing any other field in
 * CardsTab re-saves the broken manual mapping. One-time: a manual chosen
 * AFTER the repair stands.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_ANKI_MAPPING, type KivaraState } from '../../src/shared/store';

function currentState(): KivaraState {
  return { ankiMapping: { ...DEFAULT_ANKI_MAPPING } } as KivaraState;
}

describe('store hydration repairs fieldSources (rules v2)', () => {
  it('Back: manual → bilingual with fieldRulesVersion stamped', async () => {
    const { mergePersisted } = await import('../../src/shared/store');
    const persisted = {
      ankiMapping: {
        deckName: 'D', modelName: 'Basic',
        fieldSources: { Front: 'selection', Back: 'manual', Sentence: 'cue' },
      },
    };
    const out = mergePersisted(persisted, currentState());
    expect(out.ankiMapping.fieldSources.Back).toBe('bilingual');
    expect(out.ankiMapping.fieldRulesVersion).toBe(2);
  });

  it('a manual chosen AFTER the repair is never re-touched', async () => {
    const { mergePersisted } = await import('../../src/shared/store');
    const persisted = {
      ankiMapping: {
        deckName: 'D', modelName: 'Basic', fieldRulesVersion: 2,
        fieldSources: { Front: 'selection', Back: 'manual' },
      },
    };
    const out = mergePersisted(persisted, currentState());
    expect(out.ankiMapping.fieldSources.Back).toBe('manual');
  });

  it('Text on a Cloze model hydrates to cloze', async () => {
    const { mergePersisted } = await import('../../src/shared/store');
    const persisted = {
      ankiMapping: {
        deckName: 'D', modelName: 'Cloze',
        fieldSources: { Text: 'manual', Extra: 'bilingual' },
      },
    };
    const out = mergePersisted(persisted, currentState());
    expect(out.ankiMapping.fieldSources.Text).toBe('cloze');
  });
});
