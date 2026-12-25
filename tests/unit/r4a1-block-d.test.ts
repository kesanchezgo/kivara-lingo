import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeFields } from '../../src/background/enrichment/merge';
import type { EnrichmentContext, EnrichmentSource, SourcePartial } from '../../src/background/enrichment/types';
import type { ContextDecision, LexicalTarget, ResolvedSense } from '../../src/shared/types';
import { buildContextDecision } from '../../src/shared/context-decision';
import { applyDecisionToSense } from '../../src/background/enrichment/decision-sense';
import { makeLexicalTarget } from '../../src/content/nlp/lexical-target';
import { senseTag } from '../../src/shared/word-identity';

const SENTENCE = 'He runs a company and runs every morning.';
const target = (offset: number): LexicalTarget => makeLexicalTarget({
  sentence: SENTENCE, surface: 'runs', lookupKey: 'run', lemma: 'run', lexicalUnit: 'run',
  start: offset, end: offset + 4,
})!;

function src(id: string): EnrichmentSource { return { id, label: id } as unknown as EnrichmentSource; }

class FakeAnkiError extends Error {}

const MAPPING = {
  ankiUrl: 'http://127.0.0.1:8765', deckName: 'QA', modelName: 'Basic',
  fieldSources: { Front: 'selection', Sentence: 'cue', Meaning: 'bilingual', Definition: 'monolingual' },
};

function setupCaptureMocks(opts: {
  enrich?: any;
  existingFee?: boolean;
  noteTags?: string[];
  noteFields?: Record<string, string>;
} = {}) {
  const addNote = vi.fn(async (..._args: any[]) => 501);
  const findNotes = vi.fn(async () => (opts.existingFee === false ? [] : [42]));
  const notesInfo = vi.fn(async () => [{
    noteId: 42,
    fields: Object.fromEntries(Object.entries(opts.noteFields ?? {
      Front: 'runs', Meaning: 'dirigir', Sentence: SENTENCE,
    }).map(([k, v]) => [k, { value: v }])),
    tags: opts.noteTags ?? ['kivara-lingo', 'kivara::lemma::run', 'kivara::sense::dirigir'],
  }]);
  const runEnrichment = vi.fn(async () => opts.enrich ?? {
    entry: {
      token: 'run', type: 'word', translation: 'correr', bilingual: 'correr',
      monolingual: 'Move fast on foot.',
    },
    vip: {
      sense: {
        lexicalUnit: 'run', lemma: 'run', surface: 'runs', pos: 'verb',
        senseId: 'run::motion', contextualGloss: 'correr',
        contextualDefinition: 'Move fast on foot.',
        compatibleTranslations: ['correr'], alternativeTranslations: ['dirigir'],
        confidence: 'high', evidence: [],
      } satisfies ResolvedSense,
      definitions: [], translations: [], provenance: [],
    },
    fieldStates: {
      translation: 'available', bilingual: 'available', monolingual: 'available',
      examples: 'available', synonyms: 'missing', antonyms: 'missing', collocations: 'missing',
    },
    successfulSources: [], failedSources: [],
  });
  vi.doMock('../../src/background/anki-connect', () => ({
    ankiConnect: {
      addNote, findNotes, notesInfo, storeMediaFile: async (f: string) => f,
    },
    dataUrlToBase64: (s: string) => s,
    AnkiConnectError: FakeAnkiError,
  }));
  vi.doMock('../../src/shared/db', () => ({
    getDB: () => ({
      saved_notes: { where: () => ({ equals: () => ({ first: async () => null }) }), put: async () => undefined },
      pending_notes: { add: async () => undefined, update: async () => undefined, delete: async () => undefined },
      translation_cache: { get: async () => undefined, put: async () => undefined },
      media_cache: { get: async () => undefined, put: async () => undefined },
      ai_cache: { get: async () => undefined, put: async () => undefined },
    }),
  }));
  vi.doMock('../../src/background/translate', () => ({
    translateToken: async (token: string) => ({ token, type: 'word', translation: 'dirigir' }),
    translateText: async () => ({ ok: false, error: 'offline' }),
  }));
  vi.doMock('../../src/background/ai-enrich', () => ({
    getAiSettings: async () => ({ provider: 'disabled', enrichOnSave: false }),
    getResolvedNativeLang: async () => 'es',
    enrichWithAi: async () => ({ ok: false, error: 'disabled' }),
  }));
  vi.doMock('../../src/background/enrichment/orchestrator', () => ({ runEnrichment }));
  vi.doMock('../../src/background/tts', () => ({ generateTtsAudio: async () => ({ ok: false, error: 'disabled' }) }));
  vi.doMock('../../src/background/audio-capture-manager', () => ({
    getAudioCaptureStatus: async () => ({ active: false }), extractAudioClip: async () => ({ ok: false }),
  }));
  vi.doMock('../../src/background/vip-settings', () => ({
    getVipSettings: async () => ({ enabled: false }), loadTranslateTargetLang: async () => 'es',
  }));
  vi.doMock('../../src/background/phonetic-augment', () => ({ getMissingPhonetic: async () => '' }));
  return { addNote, findNotes, notesInfo, runEnrichment };
}

describe('R4A.1 Bloque D — deduplicación, coherencia y caché', () => {
  beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });

  it('D1: two senses in the same sentence are new-sense (not same-context) and forceNewSense creates the second card', async () => {
    const m = setupCaptureMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const first = await createCardFromRequest({
      token: 'run', identityKey: 'run', surface: 'runs', sentence: SENTENCE,
      contextGloss: 'correr', language: 'en', deck: 'QA',
    } as never, MAPPING as never, undefined as never);
    expect(first.ok).toBe(true);
    expect(first.reused).toBe('other-context');
    expect(first.sense).toBe('new-sense');
    expect(first.storedGloss).toContain('dirigir');
    expect(m.addNote).not.toHaveBeenCalled();

    const second = await createCardFromRequest({
      token: 'run', identityKey: 'run', surface: 'runs', sentence: SENTENCE,
      contextGloss: 'correr', forceNewSense: true, language: 'en', deck: 'QA',
    } as never, MAPPING as never, undefined as never);
    expect(second.ok).toBe(true);
    expect(m.addNote).toHaveBeenCalledTimes(1);
    const payload = m.addNote.mock.calls[0]![0] as any;
    expect(payload.options.allowDuplicate).toBe(true);
    expect(payload.tags).toContain(senseTag('correr'));
    expect(payload.fields.Meaning).toContain('correr');
  });

  it('D2: a strong decision filters incompatible definition and cannot leak alternative translations', () => {
    const senseHigh: ResolvedSense = {
      lexicalUnit: 'bank', lemma: 'bank', surface: 'bank', pos: 'noun',
      senseId: 'bank::finance', contextualGloss: 'banco',
      contextualDefinition: 'A financial institution.',
      compatibleTranslations: ['banco'], alternativeTranslations: ['orilla'],
      confidence: 'high', evidence: [{ source: 'sentence', signal: 'domain:finance' }],
    };
    const decision: ContextDecision = buildContextDecision({
      target: makeLexicalTarget({
        sentence: 'She went to the bank.', surface: 'bank', lookupKey: 'bank', lemma: 'bank',
        lexicalUnit: 'bank', start: 16, end: 20,
      })!,
      sense: senseHigh,
      mainGloss: 'banco',
    })!;
    const fresh: ResolvedSense = {
      ...senseHigh, senseId: 'bank::water_edge', contextualGloss: 'orilla',
      contextualDefinition: 'The land alongside a river or lake.',
      compatibleTranslations: ['orilla'], alternativeTranslations: ['banco'],
    };
    const kept = applyDecisionToSense(fresh, decision);
    expect(kept.contextualGloss).toBe('banco');
    expect(kept.compatibleTranslations).toEqual(['banco']);
    expect(kept.alternativeTranslations).toContain('orilla');
    expect(kept.contextualDefinition).toBeUndefined();

    const partial: SourcePartial = {
      translations: ['orilla', 'banco'],
      definitions: ['The land alongside a river or lake.'],
    };
    const merged = mergeFields('bank', [{ source: src('bundled'), partial }], {
      sourceLang: 'en', targetLang: 'es', timeoutMs: 1000,
      sentence: 'She went to the bank.', target: decision.target, decision,
    } as EnrichmentContext);
    expect(merged.entry?.bilingual).toBe('banco');
    expect(merged.entry?.bilingual).not.toContain('orilla');
    expect(merged.entry?.monolingual).toBeUndefined();
    expect(merged.fieldStates.monolingual).toBe('rejected');
  });

  it('D2/R4A.2: compatible + alternatives separados por POS nunca vuelcan alternativas en bilingual', () => {
    const partial: SourcePartial = {
      translations: ['carrera', 'correr'],
      definitions: ['Move fast on foot.'],
    };
    const merged = mergeFields('run', [{ source: src('bundled'), partial }], {
      sourceLang: 'en', targetLang: 'es', timeoutMs: 1000, sentence: 'They run.',
    } as EnrichmentContext);
    expect(merged.vip.sense?.compatibleTranslations).toContain('correr');
    expect(merged.vip.sense?.alternativeTranslations).toContain('carrera');
    expect(merged.entry?.bilingual).toContain('correr');
    expect(merged.entry?.bilingual).not.toContain('carrera');
  });

  it('D2: a compatible definition candidate survives a strong decision', () => {
    const decision: ContextDecision = {
      version: 1,
      target: makeLexicalTarget({
        sentence: 'She went to the bank.', surface: 'bank', lookupKey: 'bank', lemma: 'bank',
        lexicalUnit: 'bank', start: 16, end: 20,
      })!,
      senseId: 'bank::finance', pos: 'noun', mainGloss: 'banco',
      compatibleTranslations: ['banco'], alternativeTranslations: ['orilla'],
      confidence: 'high',
      provenance: [{ source: 'sentence', detail: 'domain:finance' }],
      provisional: false,
    };
    const partial: SourcePartial = {
      translations: ['banco', 'orilla'],
      definitions: ['The land alongside a river or lake.', 'A financial institution.'],
    };
    const merged = mergeFields('bank', [{ source: src('bundled'), partial }], {
      sourceLang: 'en', targetLang: 'es', timeoutMs: 1000,
      sentence: 'She went to the bank.', target: decision.target, decision,
    } as EnrichmentContext);
    expect(merged.entry?.bilingual).toBe('banco');
    expect(merged.entry?.monolingual).toMatch(/financial institution/i);
    expect(merged.fieldStates.monolingual).toBe('available');
  });

  it('D3: sense tag derives from the final published gloss (orilla), never the stale request gloss (banco)', async () => {
    const m = setupCaptureMocks({
      existingFee: false,
      enrich: {
        entry: { token: 'bank', type: 'word', translation: 'orilla', bilingual: 'orilla' },
        vip: {
          sense: {
            lexicalUnit: 'bank', lemma: 'bank', surface: 'bank', pos: 'noun',
            senseId: 'bank::water_edge', contextualGloss: 'orilla',
            compatibleTranslations: ['orilla'], alternativeTranslations: ['banco'],
            confidence: 'high', evidence: [{ source: 'sentence', signal: 'domain:water_edge' }],
          },
          definitions: [], translations: [], provenance: [],
        },
        fieldStates: {
          translation: 'available', bilingual: 'available', monolingual: 'missing',
          examples: 'missing', synonyms: 'missing', antonyms: 'missing', collocations: 'missing',
        },
        successfulSources: [], failedSources: [],
      },
    });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'bank', sentence: 'Meet me by the river bank.', language: 'en', deck: 'QA',
      contextGloss: 'banco',
    } as never, MAPPING as never, undefined as never);
    const payload = m.addNote.mock.calls[0]![0] as any;
    expect(payload.fields.Meaning).toBe('orilla');
    expect(payload.tags).toContain(senseTag('orilla'));
    expect(payload.tags).not.toContain(senseTag('banco'));
  });

  it('D4: rejected translation/bilingual/monolingual never resurrect from local dictionary prefill', async () => {
    const m = setupCaptureMocks({
      existingFee: false,
      enrich: {
        entry: { token: 'bank', type: 'word', translation: 'banco', bilingual: 'banco', monolingual: 'A financial institution.' },
        vip: {
          sense: {
            lexicalUnit: 'bank', lemma: 'bank', surface: 'bank', pos: 'noun',
            senseId: 'bank::water_edge', contextualGloss: 'orilla',
            compatibleTranslations: ['orilla'], alternativeTranslations: ['banco'],
            confidence: 'low', evidence: [],
          },
          definitions: [], translations: [], provenance: [],
        },
        fieldStates: {
          translation: 'rejected', bilingual: 'rejected', monolingual: 'rejected',
          examples: 'rejected', synonyms: 'rejected', antonyms: 'rejected', collocations: 'rejected',
        },
        successfulSources: [], failedSources: [],
      },
    });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'bank', sentence: 'Meet me by the river bank.', language: 'en', deck: 'QA',
      contextGloss: 'banco',
    } as never, MAPPING as never, undefined as never);
    const payload = m.addNote.mock.calls[0]![0] as any;
    expect(payload.fields.Meaning ?? '').toBe('');
    expect(payload.fields.Definition ?? '').toBe('');
    expect(payload.tags.some((t: string) => t.startsWith('kivara::sense::'))).toBe(false);
  });

  it('R4A.3: publishedPrimaryGloss derives the sense tag from a lexical translation-only model', async () => {
    const m = setupCaptureMocks({ existingFee: false });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const translationMapping = {
      ...MAPPING,
      modelName: 'CustomTranslation',
      fieldSources: { Front: 'selection', Translation: 'translation' },
    };
    await createCardFromRequest({
      token: 'run', sentence: 'She runs the company.', language: 'en', deck: 'QA',
      contextGloss: 'dirigir', sentenceTranslation: 'correr',
    } as never, translationMapping as never, undefined as never);
    const payload = m.addNote.mock.calls[0]![0] as any;
    expect(payload.fields.Translation).toBe('correr');
    expect(payload.tags).toContain(senseTag('correr'));
    expect(payload.tags).not.toContain(senseTag('dirigir'));
  });

  it('R4A.3: Basic model without fieldSources uses ctx.translation for the published sense tag', async () => {
    const m = setupCaptureMocks({ existingFee: false });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const basicMapping = {
      ankiUrl: MAPPING.ankiUrl, deckName: 'QA', modelName: 'Basic',
    };
    await createCardFromRequest({
      token: 'run', sentence: 'She runs the company.', language: 'en', deck: 'QA',
      contextGloss: 'correr',
    } as never, basicMapping as never, undefined as never);
    const payload = m.addNote.mock.calls[0]![0] as any;
    expect(payload.fields.Front).toBe('run');
    expect(payload.fields.Back).toContain('dirigir');
    expect(payload.tags).toContain(senseTag('dirigir'));
    expect(payload.tags).not.toContain(senseTag('correr'));
  });

  it('R4A.3: a sentence translation and a rejected bilingual field never emit a sense tag', async () => {
    const m = setupCaptureMocks({
      existingFee: false,
      enrich: {
        entry: { token: 'run', type: 'word', translation: '', bilingual: '' },
        vip: { sense: null, definitions: [], translations: [], provenance: [] },
        fieldStates: {
          translation: 'rejected', bilingual: 'rejected', monolingual: 'rejected',
          examples: 'rejected', synonyms: 'rejected', antonyms: 'rejected', collocations: 'rejected',
        },
        successfulSources: [], failedSources: [],
      },
    });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const translationMapping = {
      ...MAPPING,
      modelName: 'CustomTranslationRejected',
      fieldSources: { Front: 'selection', Translation: 'translation', Meaning: 'bilingual' },
    };
    await createCardFromRequest({
      token: 'run', sentence: 'She runs the company.', language: 'en', deck: 'QA',
      contextGloss: 'dirigir', sentenceTranslation: 'Ella dirige la empresa.',
    } as never, translationMapping as never, undefined as never);
    const payload = m.addNote.mock.calls[0]![0] as any;
    expect(payload.fields.Meaning ?? '').toBe('');
    expect(payload.fields.Translation).toBe('Ella dirige la empresa.');
    expect(payload.tags.some((tag: string) => tag.startsWith('kivara::sense::'))).toBe(false);
  });

  it('D5: cache key includes decision signature and version was bumped', async () => {
    vi.doUnmock('../../src/background/enrichment/orchestrator');
    vi.resetModules();
    const mod = await import('../../src/background/enrichment/orchestrator');
    expect(mod.ENRICHMENT_CACHE_VERSION).toBe(10);
    vi.doUnmock('../../src/background/enrichment/orchestrator');
    vi.resetModules();
    const bankSentence = 'She went to the bank.';
    const t = makeLexicalTarget({
      sentence: bankSentence, surface: 'bank', lookupKey: 'bank', lemma: 'bank',
      lexicalUnit: 'bank', start: 16, end: 20,
    })!;
    const base = { sourceLang: 'en', targetLang: 'es', sentence: bankSentence, timeoutMs: 1000, target: t } as EnrichmentContext;
    const vip = { enabled: false } as never;
    const decisionBanco: ContextDecision = {
      version: 1, target: t, senseId: 'bank::finance', mainGloss: 'banco',
      compatibleTranslations: ['banco'], alternativeTranslations: ['orilla'],
      confidence: 'high', provenance: [{ source: 'sentence', detail: 'domain:finance' }], provisional: false,
    };
    const decisionOrilla: ContextDecision = {
      ...decisionBanco, senseId: 'bank::water_edge', mainGloss: 'orilla',
      compatibleTranslations: ['orilla'], alternativeTranslations: ['banco'],
      provenance: [{ source: 'sentence', detail: 'domain:water_edge' }],
    };
    for (const purpose of ['popover', 'card'] as const) {
      const noDecision = mod.makeCacheKey('bank', base, vip, purpose);
      const banco = mod.makeCacheKey('bank', { ...base, decision: decisionBanco }, vip, purpose);
      const orilla = mod.makeCacheKey('bank', { ...base, decision: decisionOrilla }, vip, purpose);
      expect(noDecision).not.toBe(banco);
      expect(banco).not.toBe(orilla);
      expect(banco.split('|')).toHaveLength(13);
      // Bidirectional sanity: each decision has a stable key of its own.
      expect(mod.makeCacheKey('bank', { ...base, decision: decisionBanco }, vip, purpose)).toBe(banco);
      expect(mod.makeCacheKey('bank', { ...base, decision: decisionOrilla }, vip, purpose)).toBe(orilla);
    }
  });
});
