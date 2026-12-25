import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiSettings } from '../../src/shared/types';

class FakeAnkiError extends Error {
  constructor(message: string, public readonly code?: string) {
    super(message);
    this.name = 'AnkiConnectError';
  }
}

const h = vi.hoisted(() => ({
  addNote: vi.fn(async (..._args: unknown[]) => 123),
  storeMediaFile: vi.fn(async (filename: string) => filename),
  translateText: vi.fn(async (..._args: unknown[]) => ({ ok: false, error: 'offline' })),
  translateToken: vi.fn(async (token: string) => ({ token, type: 'word', translation: 'correr' })),
  aiSettings: {
    provider: 'disabled',
    apiKey: '',
    model: 'gpt-4o-mini',
    enrichOnSave: false,
    enrichOnHover: false,
    cacheTtlDays: 30,
    preferAiMnemonic: true,
    preferAiEtymology: true,
    enableDalleFallback: false,
  } as AiSettings,
  enrichWithAi: vi.fn(async (..._args: unknown[]): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> => ({ ok: false, error: 'disabled' })),
  enrichmentResult: { entry: null, vip: {}, fieldStates: {} } as Record<string, unknown>,
  runEnrichment: vi.fn(async (_token: string, _opts: Record<string, unknown>) => h.enrichmentResult),
  fetchMedia: vi.fn(async (..._args: unknown[]) => ({ bytes: new Uint8Array([1, 2, 3]), contentType: 'image/jpeg' })),
}));

vi.mock('../../src/shared/db', () => ({
  getDB: () => ({
    saved_notes: {
      where: () => ({ equals: () => ({ first: async () => null }) }),
      put: async () => undefined,
    },
    pending_notes: { add: async () => 1, update: async () => undefined, delete: async () => undefined },
    translation_cache: { get: async () => undefined, put: async () => undefined },
    media_cache: { get: async () => undefined, put: async () => undefined },
    ai_cache: { get: async () => undefined, put: async () => undefined },
  }),
}));
vi.mock('../../src/background/anki-connect', () => ({
  ankiConnect: {
    addNote: (...args: unknown[]) => h.addNote(...args),
    findNotes: async () => [],
    notesInfo: async () => [],
    storeMediaFile: (...args: [string]) => h.storeMediaFile(...args),
  },
  dataUrlToBase64: (value: string) => value,
  AnkiConnectError: FakeAnkiError,
}));
vi.mock('../../src/background/translate', () => ({
  translateToken: (token: string) => h.translateToken(token),
  translateText: (...args: unknown[]) => h.translateText(...args),
}));
vi.mock('../../src/background/ai-enrich', () => ({
  getAiSettings: async () => h.aiSettings,
  getResolvedNativeLang: async () => 'es',
  enrichWithAi: (...args: unknown[]) => h.enrichWithAi(...args),
}));
vi.mock('../../src/background/enrichment/orchestrator', () => ({
  runEnrichment: (token: string, opts: Record<string, unknown>) => h.runEnrichment(token, opts),
}));
vi.mock('../../src/background/tts', () => ({
  generateTtsAudio: async () => ({ ok: false, error: 'disabled' }),
}));
vi.mock('../../src/background/audio-capture-manager', () => ({
  getAudioCaptureStatus: async () => ({ active: false }),
  extractAudioClip: async () => ({ ok: false }),
}));
vi.mock('../../src/background/vip-settings', () => ({
  getVipSettings: async () => ({ enabled: false, perSourceTimeoutMs: 4000 }),
  loadTranslateTargetLang: async () => 'es',
}));
vi.mock('../../src/background/phonetic-augment', () => ({
  getMissingPhonetic: async () => '',
}));
vi.mock('../../src/background/cue-window', () => ({
  computeCueWindow: () => ({ start: 0, end: 0, cueEndInFuture: false }),
  shouldFallbackToTts: () => true,
  waitForCueTailMs: () => 0,
}));
vi.mock('../../src/shared/net-guard', () => ({
  fetchMediaWithLimits: (...args: unknown[]) => h.fetchMedia(...args),
  mediaExtFor: () => 'jpg',
}));

const MAPPING = {
  ankiUrl: 'http://127.0.0.1:8765',
  deckName: 'QA',
  modelName: 'KivaraLingo',
  fieldSources: {
    word: 'selection',
    sentence: 'cue',
    translation: 'translation',
    bilingual: 'bilingual',
    monolingual: 'monolingual',
    nuance: 'ai-nuance',
  },
} as const;

async function create(request: Record<string, unknown>, mapping: unknown = MAPPING) {
  const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
  h.addNote.mockClear();
  const res = await createCardFromRequest({
    token: 'run', sentence: 'She runs the company.', kind: 'word', lang: 'en', deck: 'QA',
    ...request,
  } as never, mapping as never, undefined as never);
  const call = h.addNote.mock.calls.at(-1) as unknown as [{
    fields: Record<string, string>;
    tags: string[];
  }] | undefined;
  return { res, note: call?.[0] };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.translateText.mockResolvedValue({ ok: false, error: 'offline' });
  h.translateToken.mockImplementation(async (token: string) => ({ token, type: 'word', translation: 'correr' }));
  h.aiSettings = {
    provider: 'disabled', apiKey: '', model: 'gpt-4o-mini',
    enrichOnSave: false, enrichOnHover: false, cacheTtlDays: 30,
    preferAiMnemonic: true, preferAiEtymology: true, enableDalleFallback: false,
  };
  h.enrichWithAi.mockResolvedValue({ ok: false, error: 'disabled' });
  h.enrichmentResult = { entry: null, vip: {}, fieldStates: {} };
  h.runEnrichment.mockImplementation(async () => h.enrichmentResult);
  h.fetchMedia.mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]), contentType: 'image/jpeg' });
});

describe('R4B AI semantic authority on cards', () => {
  it('AI gloss heads bilingual, aligns monolingual, governs the sense tag, highlights sentence and fills nuance', async () => {
    const { res, note } = await create({
      aiGloss: 'dirigir',
      aiSenseNote: 'dirigir una empresa',
      aiCategory: 'phrasal_verb',
      sentenceTranslation: 'Ella dirige la empresa.',
      sentenceTranslationSource: 'ai',
    });
    expect(res.ok).toBe(true);
    expect(note!.fields.bilingual).toBe('dirigir');
    expect(note!.fields.monolingual).toBe('dirigir una empresa');
    expect(note!.fields.translation).toBe('Ella dirige la empresa.');
    expect(note!.fields.sentence).toContain('<b class="kvl-target">runs</b>');
    expect(note!.fields.nuance).toBe('Verbo frasal');
    expect(note!.fields.nuance).not.toContain('dirigir');
    expect(note!.fields.nuance).not.toContain('IA');
    expect(note!.fields.nuance).not.toContain('phrasal_verb');
    expect(note!.tags).toContain('kivara::sense::dirigir');
    expect(h.translateText).not.toHaveBeenCalled();
  });

  it('uses enrichOnSave AI output (loopback keyless) for bilingual, monolingual and nuance', async () => {
    h.aiSettings = {
      ...h.aiSettings,
      provider: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:6660/v1',
      apiKey: '',
      model: 'tr/deepseek/deepseek-v4.1-flash-1214-free',
      enrichOnSave: true,
    };
    h.enrichWithAi.mockResolvedValue({
      ok: true,
      data: {
        nuancedTranslation: 'dirigir',
        contextualDefinition: 'to manage and control a company',
        register: 'formal',
        provider: 'openai-compatible',
        synonyms: [], collocations: [], appropriateness: '',
        mnemonic: 'run a company', etymology: 'Old English',
        latencyMs: 50, cached: false,
      },
    });
    const { res, note } = await create({});
    expect(res.ok).toBe(true);
    expect(h.enrichWithAi).toHaveBeenCalledTimes(1);
    expect(note!.fields.bilingual).toBe('dirigir');
    expect(note!.fields.monolingual).toBe('to manage and control a company');
    // `dirigir` is the bilingual gloss (never duplicated); only the real
    // register extra remains, and the raw provider is never exposed.
    expect(note!.fields.nuance).toBe('formal');
    expect(note!.fields.nuance).not.toContain('openai-compatible');
    expect(note!.fields.nuance).not.toContain('IA');
    expect(note!.tags).toContain('kivara::sense::dirigir');
  });

  it('composes nuance with a distinct AI gloss, register and localized category only', async () => {
    h.aiSettings = {
      ...h.aiSettings,
      provider: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:6660/v1',
      apiKey: '',
      model: 'tr/deepseek/deepseek-v4.1-flash-1214-free',
      enrichOnSave: true,
    };
    h.enrichWithAi.mockResolvedValue({
      ok: true,
      data: {
        nuancedTranslation: 'gestionar',
        contextualDefinition: 'to manage and control a company',
        register: 'formal',
        appropriateness: 'apropiado para subtítulos',
        provider: 'openai-compatible',
        synonyms: [], collocations: [],
        latencyMs: 50, cached: false,
      },
    });
    const { note } = await create({ aiGloss: 'dirigir', aiCategory: 'phrasal_verb' });
    expect(note!.fields.bilingual).toBe('dirigir');
    expect(note!.fields.nuance).toBe('gestionar — formal — Verbo frasal');
    expect(note!.fields.nuance).not.toContain('openai-compatible');
    expect(note!.fields.nuance).not.toContain('phrasal_verb');
    expect(note!.fields.nuance).not.toContain('IA');
  });

  it('returns an empty nuance when there is no real extra information', async () => {
    h.enrichmentResult = {
      entry: { token: 'run', type: 'word', translation: 'dirigir', bilingual: 'dirigir', monolingual: 'gestionar' },
      vip: {},
      fieldStates: { translation: 'available', bilingual: 'available', monolingual: 'available' },
    };
    const { note } = await create({ aiGloss: 'dirigir', aiSenseNote: 'gestionar' });
    expect(note!.fields.nuance).toBe('');
  });

  it('closes rejected meaning fields when only an AI definition exists (aiGlossAuthority=false)', async () => {
    h.enrichmentResult = {
      entry: { token: 'run', type: 'word', translation: 'correr', bilingual: 'correr', monolingual: 'definición fuga' },
      vip: { translations: [{ source: 'bundled', text: 'correr' }] },
      fieldStates: { translation: 'rejected', bilingual: 'rejected' },
    };
    const { note } = await create({ aiSenseNote: 'dirigir una empresa' });
    expect(note!.fields.bilingual).toBe('');
    expect(note!.fields.monolingual).toBe('dirigir una empresa');
    expect(note!.fields.nuance).toBe('');
  });

  it('keeps AI authority even when enrichment marks fields rejected', async () => {
    h.enrichmentResult = {
      entry: { token: 'run', type: 'word', translation: '', bilingual: '', monolingual: '' },
      vip: {},
      fieldStates: {
        translation: 'rejected', bilingual: 'rejected', monolingual: 'rejected',
        examples: 'rejected', synonyms: 'rejected', antonyms: 'rejected', collocations: 'rejected',
      },
    };
    const { note } = await create({ aiGloss: 'dirigir', aiSenseNote: 'gestionar' });
    expect(note!.fields.bilingual).toBe('dirigir');
    expect(note!.fields.monolingual).toBe('gestionar');
    expect(note!.tags).toContain('kivara::sense::dirigir');
  });
});

describe('R4B bilingual precision cap', () => {
  function withGlosses(extra: Record<string, unknown> = {}) {
    h.enrichmentResult = {
      entry: { token: 'run', type: 'word', translation: 'dirigir', bilingual: 'dirigir', monolingual: 'to manage' },
      vip: {
        translations: [
          { source: 'bundled', text: 'dirigir' },
          { source: 'cambridge', text: 'gestionar' },
          { source: 'longman', text: 'administrar' },
          { source: 'wordReference', text: 'correr' },
          { source: 'extra', text: 'funcionar' },
        ],
      },
      fieldStates: { translation: 'available', bilingual: 'available', monolingual: 'available' },
      ...extra,
    };
  }

  it('publishes at most 3 clean glosses by default', async () => {
    withGlosses();
    const { note } = await create({
      sentence: 'She runs the company.', token: 'run',
      contextGloss: 'dirigir', contextGlossSource: 'local-default',
    });
    const rows = note!.fields.bilingual.split(' · ');
    expect(rows.length).toBeLessThanOrEqual(3);
    expect(rows).toEqual(['dirigir', 'gestionar', 'administrar']);
  });

  it('publishes a single gloss when the hover decision has high confidence', async () => {
    withGlosses();
    const { note } = await create({
      contextGloss: 'dirigir', contextGlossSource: 'local-default',
      decision: { version: 1, mainGloss: 'dirigir', confidence: 'high' },
    });
    expect(note!.fields.bilingual).toBe('dirigir');
  });
});

describe('R4B target highlight escaping and image fallback', () => {
  it('escapes HTML before wrapping the target', async () => {
    const { note } = await create({
      token: 'runs', sentence: 'She said "<b>runs</b>" today.',
    });
    expect(note!.fields.sentence).toContain('&lt;b&gt;');
    expect(note!.fields.sentence).toContain('<b class="kvl-target">runs</b>');
    expect(note!.fields.sentence).not.toContain('<b>runs</b>');
  });

  it('skips web-image fallback for function/abstract words when only a frame field is mapped', async () => {
    h.enrichmentResult = {
      entry: null,
      vip: { imageUrl: 'https://images.example/generic.jpg' },
      fieldStates: {},
    };
    const frameMapping = {
      ankiUrl: 'http://127.0.0.1:8765', deckName: 'QA', modelName: 'QA Basic',
      fieldSources: { Front: 'selection', Sentence: 'cue', Image: 'frame' },
    };
    const { res, note } = await create({
      token: 'it', sentence: 'It is fine.', pos: 'pronoun',
    }, frameMapping);
    expect(res.ok).toBe(true);
    // Even if an image URL slipped through, the frame fallback does not attach it.
    expect(note!.fields.Image ?? '').not.toContain('<img');
    const opts = h.runEnrichment.mock.calls[0]![1] as { neededBuckets?: Set<string>; hasFrame?: boolean };
    expect([...(opts.neededBuckets ?? [])]).not.toContain('image');
    expect(opts.hasFrame).toBe(false);
    expect(h.fetchMedia).not.toHaveBeenCalled();

    // With the real no-image result, the protected-video warning is emitted.
    h.enrichmentResult = { entry: null, vip: {}, fieldStates: {} };
    const second = await create({ token: 'it', sentence: 'It is fine.', pos: 'pronoun' }, frameMapping);
    expect(second.res.warnings?.join(' ')).toMatch(/protegido|protected/i);
  });

  it('allows fallback for concrete nouns, explicit image fields and skip images when a real frame exists', async () => {
    h.enrichmentResult = {
      entry: null,
      vip: { imageUrl: 'https://images.example/house.jpg' },
      fieldStates: {},
    };
    const frameMapping = {
      ankiUrl: 'http://127.0.0.1:8765', deckName: 'QA', modelName: 'QA Basic',
      fieldSources: { Front: 'selection', Sentence: 'cue', Image: 'frame' },
    };
    const noun = await create({ token: 'chimes', sentence: 'The chimes ring.' }, frameMapping);
    expect(noun.note!.fields.Image).toContain('<img');
    expect([...(h.runEnrichment.mock.calls[0]![1] as { neededBuckets?: Set<string> }).neededBuckets ?? []]).toContain('image');

    h.fetchMedia.mockClear();
    const withFrame = await create({
      token: 'chimes', sentence: 'The chimes ring.',
      frame: 'data:image/jpeg;base64,AAA',
    }, frameMapping);
    expect(withFrame.note!.fields.Image).toContain('<img');
    expect(withFrame.note!.fields.Image).toContain('kivara_chimes');
    expect(h.fetchMedia).not.toHaveBeenCalled();
    const frameOpts = h.runEnrichment.mock.calls.at(-1)![1] as { neededBuckets?: Set<string>; hasFrame?: boolean };
    expect(frameOpts.hasFrame).toBe(true);
    expect([...(frameOpts.neededBuckets ?? [])]).not.toContain('image');

    h.fetchMedia.mockClear();
    const imageMapping = {
      ankiUrl: 'http://127.0.0.1:8765', deckName: 'QA', modelName: 'QA Basic',
      fieldSources: { Front: 'selection', Sentence: 'cue', Image: 'image' },
    };
    const explicit = await create({ token: 'it', sentence: 'It is fine.', pos: 'pronoun' }, imageMapping);
    expect(explicit.note!.fields.Image).toContain('<img');
    expect(h.fetchMedia).toHaveBeenCalledTimes(1);
    const explicitOpts = h.runEnrichment.mock.calls.at(-1)![1] as { neededBuckets?: Set<string> };
    expect([...(explicitOpts.neededBuckets ?? [])]).toContain('image');
  });
});

describe('R4B.2 legitimate single-word Spanish glosses', () => {
  it.each([
    ['gift', 'She gave a gift.', 'regalo'],
    ['taxi driver', 'The taxi driver waved.', 'taxista'],
    ['although', 'Although it rained, we left.', 'aunque'],
    ['while', 'Read while I cook.', 'mientras'],
  ])('keeps %s -> %s and its sense tag', async (token, sentence, gloss) => {
    h.enrichmentResult = {
      entry: { token, type: 'word', translation: gloss, bilingual: gloss, monolingual: 'definition' },
      vip: { translations: [{ source: 'bundled', text: gloss }] },
      fieldStates: { translation: 'available', bilingual: 'available', monolingual: 'available' },
    };
    const { res, note } = await create({ token, sentence });
    expect(res.ok).toBe(true);
    expect(note!.fields.bilingual).toContain(gloss);
    expect(note!.tags).toContain(`kivara::sense::${gloss}`);
  });
});
