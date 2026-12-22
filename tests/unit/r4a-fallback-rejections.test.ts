import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeFields } from '../../src/background/enrichment/merge';
import type { ResolvedSense } from '../../src/shared/types';
import type { EnrichmentContext, EnrichmentSource, SourcePartial } from '../../src/background/enrichment/types';

function src(id: string): EnrichmentSource {
  return { id, label: id } as unknown as EnrichmentSource;
}

describe('R4A Bloque 6 — estados de campo y fallbacks que no resucitan rechazos', () => {
  it('definición financiera rechazada en bank-orilla queda rejected y no se publica', () => {
    const partial: SourcePartial = {
      translations: ['banco', 'orilla'],
      definitions: ['A financial institution that accepts deposits.'],
    };
    const merged = mergeFields('bank', [{ source: src('bundled'), partial }], {
      sourceLang: 'en', targetLang: 'es', timeoutMs: 1000,
      sentence: 'Meet me by the river bank.',
    } as EnrichmentContext);
    expect(merged.fieldStates.monolingual).toBe('rejected');
    expect(merged.entry?.monolingual).toBeUndefined();
    expect(merged.entry?.translation).toBe('orilla');
  });

  it('definición compatible publicada queda available', () => {
    const partial: SourcePartial = {
      translations: ['orilla'],
      definitions: ['The land alongside a river or lake.'],
    };
    const merged = mergeFields('bank', [{ source: src('bundled'), partial }], {
      sourceLang: 'en', targetLang: 'es', timeoutMs: 1000,
      sentence: 'Meet me by the river bank.',
    } as EnrichmentContext);
    expect(merged.fieldStates.monolingual).toBe('available');
    expect(merged.entry?.monolingual).toMatch(/river|lake/i);
  });

  it('ejemplo financiero se descarta en bank-orilla y queda marcado rejected', () => {
    const partial: SourcePartial = {
      translations: ['orilla'],
      definitions: ['The land alongside a river or lake.'],
      examples: [
        { text: 'He deposited money in the bank.' },
        { text: 'We sat on the river bank and watched the boats.' },
      ],
    };
    const merged = mergeFields('bank', [{ source: src('tatoeba'), partial }], {
      sourceLang: 'en', targetLang: 'es', timeoutMs: 1000,
      sentence: 'Meet me by the river bank.',
    } as EnrichmentContext);
    const examples = merged.entry?.examples ?? [];
    expect(examples.join(' | ')).not.toMatch(/deposited money|financial/i);
    expect(merged.fieldStates.rejectedExamples ?? []).toContain('He deposited money in the bank.');
  });

  it('sinónimos de flujo (flow/feed/course) no reaparecen en run-correr; el grupo correcto gana', () => {
    const partial: SourcePartial = {
      definitions: ['To move quickly on foot.', 'move along, of liquids'],
      definitionsPos: [
        { text: 'To move quickly on foot.', pos: 'verb' },
        { text: 'move along, of liquids', pos: 'verb' },
      ],
      synonyms: ['flow', 'feed', 'course'],
      relationGroups: [
        {
          definition: "move fast by using one's feet, with one foot off the ground at any given time",
          partOfSpeech: 'verb',
          synonyms: [],
        },
        {
          definition: 'move along, of liquids',
          partOfSpeech: 'verb',
          synonyms: ['flow', 'feed', 'course'],
        },
      ],
    };
    const merged = mergeFields('run', [{ source: src('wordnet'), partial }], {
      sourceLang: 'en', targetLang: 'es', timeoutMs: 1000,
      sentence: 'He runs every morning.',
    } as EnrichmentContext);
    const syn = merged.entry?.synonyms ?? [];
    expect(syn).not.toContain('flow');
    expect(syn).not.toContain('feed');
    expect(syn).not.toContain('course');
    expect(merged.entry?.monolingual).toMatch(/quickly|fast|foot|feet/i);
  });
});

// ── Hover: resolve-word no debe recuperar del bundle local un campo rejected ─
class FakeAnkiError extends Error {}

function setupResolveMocks(enrichResult: any) {
  vi.doMock('../../src/background/enrichment/orchestrator', () => ({
    runEnrichment: vi.fn(async () => enrichResult),
  }));
  vi.doMock('../../src/background/vip-settings', () => ({
    getVipSettings: async () => ({ enabled: false }),
    loadTranslateTargetLang: async () => 'es',
  }));
  vi.doMock('../../src/background/translate', () => ({
    translateText: async () => ({ ok: false, error: 'offline' }),
    translateToken: async (token: string) => ({ token, type: 'word', translation: '' }),
  }));
  vi.doMock('../../src/background/ai-enrich', () => ({
    getAiSettings: async () => ({ provider: 'disabled', enrichOnSave: false }),
    getResolvedNativeLang: async () => 'es',
    enrichWithAi: async () => ({ ok: false, error: 'disabled' }),
  }));
}

function rejectedBankResult(): any {
  const sense: ResolvedSense = {
    lexicalUnit: 'bank', lemma: 'bank', surface: 'bank', pos: 'noun',
    senseId: 'bank::water_edge', contextualGloss: 'orilla',
    compatibleTranslations: ['orilla'], alternativeTranslations: ['banco'],
    confidence: 'medium', evidence: [{ source: 'sentence', signal: 'domain:water_edge' }],
  };
  return {
    entry: {
      token: 'bank', type: 'word', translation: 'orilla', bilingual: 'orilla',
      vip: { sense },
    },
    vip: { sense, definitions: [{ source: 'bundled', text: 'A financial institution.' }], translations: [], provenance: [] },
    fieldStates: {
      monolingual: 'rejected', translation: 'available', bilingual: 'available',
      examples: 'rejected', synonyms: 'rejected', antonyms: 'missing', collocations: 'missing',
      rejectedExamples: ['blood bank; data bank; sperm bank'],
    },
    successfulSources: [], failedSources: [],
  };
}

describe('R4A Bloque 6 — hover no resucita definición/ejemplos/sinónimos rechazados', () => {
  beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });

  it('una definición incompatible descartada no reaparece desde el bundle local en hover', async () => {
    setupResolveMocks(rejectedBankResult());
    const { resolveWordStreaming } = await import('../../src/background/resolve-word');
    const waves: any[] = [];
    await resolveWordStreaming({
      token: 'bank', sentence: 'Meet me by the river bank.', sourceLang: 'en', includeAi: false,
    }, (m) => waves.push(m));
    const enrichment = waves.find((w) => w.phase === 'enrichment');
    expect(enrichment?.entry?.translation).toBe('orilla');
    expect(enrichment?.entry?.bilingual).toBe('orilla');
    const mono = String(enrichment?.entry?.monolingual ?? '');
    expect(mono).not.toMatch(/financial institution/i);
    const examples = (enrichment?.entry?.examples ?? []).join(' | ');
    expect(examples).not.toMatch(/blood bank|data bank/i);
    expect(enrichment?.entry?.vip?.sense?.contextualGloss).toBe('orilla');
  });

  it('un campo missing (sin datos) sí puede conservar fallback local compatible', async () => {
    const base = rejectedBankResult();
    base.fieldStates = { ...base.fieldStates, monolingual: 'missing', examples: 'missing', synonyms: 'missing' };
    setupResolveMocks(base);
    const { resolveWordStreaming } = await import('../../src/background/resolve-word');
    const waves: any[] = [];
    await resolveWordStreaming({
      token: 'bank', sentence: 'Meet me by the river bank.', sourceLang: 'en', includeAi: false,
    }, (m) => waves.push(m));
    const enrichment = waves.find((w) => w.phase === 'enrichment');
    expect(enrichment?.entry?.monolingual).toMatch(/financial|river|land/i);
  });
});

// ── Captura: bilingual no reintroduce alternativas; ejemplo financiero fuera;
//    tarjeta rápida conserva coherencia ────────────────────────────────────
const MAPPING = {
  ankiUrl: 'http://127.0.0.1:8765',
  deckName: 'QA', modelName: 'Basic',
  fieldSources: {
    Front: 'selection', Sentence: 'cue', Meaning: 'bilingual', Definition: 'monolingual',
    Examples: 'examples', Cloze: 'cloze',
  },
};

function setupCaptureMocks(opts: { enrich: any; localExamples?: string[] }) {
  const addNote = vi.fn(async (..._args: any[]) => 321);
  const runEnrichment = vi.fn(async () => opts.enrich);
  vi.doMock('../../src/background/anki-connect', () => ({
    ankiConnect: {
      addNote, findNotes: async () => [], notesInfo: async () => [], storeMediaFile: async (f: string) => f,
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
    translateToken: async (token: string) => ({
      token, type: 'word', translation: 'banco',
      examples: opts.localExamples ?? [],
    }),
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
  return { addNote, runEnrichment };
}

function orillaEnrich(fieldStatesOver: Record<string, string> = {}): any {
  const sense: ResolvedSense = {
    lexicalUnit: 'bank', lemma: 'bank', surface: 'bank', pos: 'noun',
    senseId: 'bank::water_edge', contextualGloss: 'orilla',
    contextualDefinition: 'The land alongside a river or lake.',
    compatibleTranslations: ['orilla'], alternativeTranslations: ['banco', 'contar con'],
    confidence: 'high', evidence: [{ source: 'sentence', signal: 'domain:water_edge' }],
  };
  return {
    entry: {
      token: 'bank', type: 'word', translation: 'orilla', bilingual: 'orilla',
      monolingual: 'The land alongside a river or lake.',
    },
    vip: { sense, definitions: [], translations: [], provenance: [] },
    fieldStates: {
      monolingual: 'available', translation: 'available', bilingual: 'available',
      examples: 'rejected', synonyms: 'missing', antonyms: 'missing', collocations: 'missing',
      ...fieldStatesOver,
    },
    successfulSources: [], failedSources: [],
  };
}

describe('R4A Bloque 6 — guardado sin resurrección y coherencia rápida', () => {
  beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });

  it('una alternativa descartada no reaparece en bilingual aunque sea el ctxGloss original', async () => {
    const { addNote } = setupCaptureMocks({ enrich: orillaEnrich() });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'bank', sentence: 'Meet me by the river bank.', lang: 'en', deck: 'QA',
      contextGloss: 'banco', contextGlossSource: 'contextual',
    } as never, MAPPING as never, undefined as never);
    const fields = (addNote.mock.calls[0]![0] as any).fields;
    expect(fields.Meaning).toBe('orilla');
    expect(fields.Meaning).not.toMatch(/banco|contar con/);
    expect(fields.Definition).toMatch(/river|lake/i);
  });

  it('un ejemplo financiero del diccionario local no reaparece cuando examples fue rejected', async () => {
    const { addNote } = setupCaptureMocks({
      enrich: orillaEnrich(),
      localExamples: ['He deposited money in the bank.', 'blood bank; data bank'],
    });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'bank', sentence: 'Meet me by the river bank.', lang: 'en', deck: 'QA',
    } as never, MAPPING as never, undefined as never);
    const fields = (addNote.mock.calls[0]![0] as any).fields;
    expect(fields.Examples ?? '').not.toMatch(/deposited money|blood bank/i);
  });

  it('tarjeta guardada rápidamente conserva coherencia semántica bank-orilla', async () => {
    const { addNote } = setupCaptureMocks({ enrich: orillaEnrich() });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const res = await createCardFromRequest({
      token: 'bank', sentence: 'Meet me by the river bank.', lang: 'en', deck: 'QA',
      contextGloss: 'orilla', contextGlossSource: 'local-default',
    } as never, MAPPING as never, undefined as never);
    expect(res.ok).toBe(true);
    const fields = (addNote.mock.calls[0]![0] as any).fields;
    expect(fields.Meaning).toBe('orilla');
    expect(fields.Definition).toMatch(/river|lake/i);
    expect(fields.Cloze).toContain('<b>bank</b>');
  });
});
