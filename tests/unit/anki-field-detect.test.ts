import { describe, it, expect } from 'vitest';
import { detectFieldSource, autoMapFields } from '../../src/shared/anki-field-detect';

describe('detectFieldSource', () => {
  it('maps "Front" to selection', () => {
    expect(detectFieldSource('Front')).toBe('selection');
  });

  it('maps "Back"/"Reverso" to bilingual (meaning), never manual/cue', () => {
    // The 14-empty-Back bug: Basic's Back held the word's meaning, but the
    // detector left it 'manual' so no gloss ever landed there.
    expect(detectFieldSource('Back')).toBe('bilingual');
    expect(detectFieldSource('Reverso')).toBe('bilingual');
  });

  it('"Extra" maps to bilingual (Cloze meaning field), never cue', () => {
    expect(detectFieldSource('Extra')).toBe('bilingual');
  });

  it('"Text"/"Texto" is cloze only on Cloze models', () => {
    expect(detectFieldSource('Text', 'Cloze')).toBe('cloze');
    expect(detectFieldSource('Texto', 'Cloze')).toBe('cloze');
    expect(detectFieldSource('Text', 'Basic')).toBe('manual');
    expect(detectFieldSource('Text')).toBe('manual');
  });

  it('"Source"/"Origen" map to source without breaking etymology', () => {
    expect(detectFieldSource('Source')).toBe('source');
    expect(detectFieldSource('Origen')).toBe('source');
    expect(detectFieldSource('Origin')).toBe('source');
    expect(detectFieldSource('Etymology')).toBe('etymology');
  });

  it('maps "word" fields to selection', () => {
    expect(detectFieldSource('word')).toBe('selection');
    expect(detectFieldSource('Palabra')).toBe('selection');
    expect(detectFieldSource('Front')).toBe('selection');
  });

  it('maps "sentence" fields to cue', () => {
    expect(detectFieldSource('Sentence')).toBe('cue');
    expect(detectFieldSource('frase')).toBe('cue');
    expect(detectFieldSource('Context')).toBe('cue');
  });

  it('maps audio fields correctly', () => {
    expect(detectFieldSource('sentence audio')).toBe('sentence-audio');
    expect(detectFieldSource('word audio')).toBe('word-audio');
    expect(detectFieldSource('Audio')).toBe('sentence-audio');
  });

  it('maps picture/frame fields', () => {
    expect(detectFieldSource('Picture')).toBe('frame');
    expect(detectFieldSource('Screenshot')).toBe('frame');
    expect(detectFieldSource('Frame')).toBe('frame');
    expect(detectFieldSource('image')).toBe('image');
    expect(detectFieldSource('Imagen')).toBe('image');
  });

  it('maps phonetic fields', () => {
    expect(detectFieldSource('phonetic')).toBe('phonetic');
    expect(detectFieldSource('IPA')).toBe('phonetic');
    expect(detectFieldSource('Pronunciation')).toBe('phonetic');
  });

  it('maps translation fields', () => {
    expect(detectFieldSource('Translation')).toBe('translation');
    expect(detectFieldSource('Traducción')).toBe('translation');
    expect(detectFieldSource('español')).toBe('translation');
  });

  it('maps monolingual/definition fields', () => {
    expect(detectFieldSource('Definition')).toBe('monolingual');
    expect(detectFieldSource('Monolingual')).toBe('monolingual');
    expect(detectFieldSource('Meaning')).toBe('monolingual');
  });

  it('maps frequency fields to typed enrichment evidence', () => {
    expect(detectFieldSource('Frequency')).toBe('frequency');
    expect(detectFieldSource('Frecuencia')).toBe('frequency');
    expect(detectFieldSource('Word rank')).toBe('frequency');
  });

  it('maps explicitly named AI rich-card fields', () => {
    expect(detectFieldSource('AI Definition')).toBe('ai-definition');
    expect(detectFieldSource('IA Sinónimos')).toBe('ai-synonyms');
    expect(detectFieldSource('AI Collocations')).toBe('ai-collocations');
    expect(detectFieldSource('IA Matiz')).toBe('ai-nuance');
    expect(detectFieldSource('AI Register')).toBe('ai-register');
  });

  it('returns "manual" for unknown fields', () => {
    expect(detectFieldSource('Notes')).toBe('manual');
    expect(detectFieldSource('Tags')).toBe('manual');
    expect(detectFieldSource('Extra info')).toBe('bilingual'); // 'extra' = meaning field (v2)
  });
});

describe('autoMapFields', () => {
  it('maps KivaraLingo model fields correctly', () => {
    const fields = ['word', 'phonetic', 'sentence', 'translation', 'bilingual', 'monolingual', 'picture', 'sentence audio', 'word audio'];
    const result = autoMapFields(fields);
    expect(result).toEqual({
      word: 'selection',
      phonetic: 'phonetic',
      sentence: 'cue',
      translation: 'translation',
      bilingual: 'bilingual',
      monolingual: 'monolingual',
      picture: 'frame',
      'sentence audio': 'sentence-audio',
      'word audio': 'word-audio',
    });
  });

  it('maps Basic model fields', () => {
    const fields = ['Front', 'Back'];
    const result = autoMapFields(fields);
    expect(result).toEqual({
      Front: 'selection',
      Back: 'bilingual',
    });
  });

  it('preserves existing overrides', () => {
    const fields = ['Front', 'Back'];
    const existing = { Front: 'cue' as const };
    const result = autoMapFields(fields, existing);
    expect(result.Front).toBe('cue'); // user override preserved
    expect(result.Back).toBe('bilingual');
  });

  it('autoMapFields threads modelName into cloze detection', () => {
    const result = autoMapFields(['Text', 'Extra'], {}, 'Cloze');
    expect(result).toEqual({ Text: 'cloze', Extra: 'bilingual' });
  });
});

describe('migrateFieldSources (rules v2)', () => {
  it('repairs manual Back/Text on an outdated mapping exactly once', async () => {
    const { migrateFieldSources, FIELD_RULES_VERSION } = await import('../../src/shared/anki-field-detect');
    const broken = {
      deckName: 'D', modelName: 'Basic',
      fieldSources: { Front: 'selection', Back: 'manual', Notes: 'manual' },
    } as never;
    const migrated = migrateFieldSources(broken);
    expect(migrated.fieldSources).toEqual({ Front: 'selection', Back: 'bilingual', Notes: 'manual' });
    expect(migrated.fieldRulesVersion).toBe(FIELD_RULES_VERSION);
    // Second pass: same object back, no re-touch (a later manual choice stands).
    const again = migrateFieldSources({ ...migrated, fieldSources: { ...migrated.fieldSources, Back: 'manual' } });
    expect(again).toBe(again);
    expect(again.fieldSources.Back).toBe('manual');
  });

  it('repairs Text→cloze only on Cloze models', async () => {
    const { migrateFieldSources } = await import('../../src/shared/anki-field-detect');
    const cloze = migrateFieldSources({
      deckName: 'D', modelName: 'Cloze', fieldSources: { Text: 'manual', Extra: 'manual' },
    } as never);
    // NEW_IN_V2 (prototype contract) repairs Text→cloze here; Extra is not
    // in the v2 repair list, so a manual Extra stands until re-detection.
    expect(cloze.fieldSources).toEqual({ Text: 'cloze', Extra: 'manual' });
    const basic = migrateFieldSources({
      deckName: 'D', modelName: 'Basic', fieldSources: { Text: 'manual' },
    } as never);
    expect(basic.fieldSources.Text).toBe('manual');
  });
});
