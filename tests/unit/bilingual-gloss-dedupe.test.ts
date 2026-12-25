/**
 * Una fila por acepción en el campo bilingüe.
 *
 * Evidencia RED (live, mazo real `Kivara QA`, 2026-12-17): las tarjetas
 * nacieron con `bilingual` = `"llamada · anillo · llamar · llamada · anillo ·
 * llamar"` y `"dirigir · gestionar · administrar · correr · (verbo) correr"`.
 * El gloss contextual llega como LISTA YA UNIDA ("llamada · anillo · llamar")
 * y se añadía entera después de sus propias piezas, y la etiqueta de categoría
 * del paquete ("(verbo) correr") no colapsaba con su forma limpia ("correr").
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

function setupMocks(opts: {
  tokenTranslation?: string;
  tokenBilingual?: string;
  vipTranslations?: string[];
} = {}) {
  const addNote = vi.fn(async () => 123);
  const findNotes = vi.fn(async () => [] as number[]);
  const notesInfo = vi.fn(async () => [] as Array<{ noteId: number; fields: Record<string, { value: string }> }>);
  const storeMediaFile = vi.fn(async (filename: string) => filename);

  vi.doMock('../../src/background/anki-connect', () => ({
    ankiConnect: { addNote, findNotes, notesInfo, storeMediaFile },
    dataUrlToBase64: (s: string) => s,
    AnkiConnectError: class extends Error {},
  }));
  vi.doMock('../../src/shared/db', () => ({
    getDB: () => ({
      saved_notes: {
        where: () => ({ equals: () => ({ first: async () => null }) }),
        put: async () => undefined,
      },
      pending_notes: { add: async () => undefined, update: async () => undefined, delete: async () => undefined },
      translation_cache: { get: async () => undefined, put: async () => undefined },
      media_cache: { get: async () => undefined, put: async () => undefined },
      ai_cache: { get: async () => undefined, put: async () => undefined },
    }),
  }));
  vi.doMock('../../src/background/translate', () => ({
    translateToken: async () => ({
      type: 'word',
      translation: opts.tokenTranslation ?? 'correr',
      ...(opts.tokenBilingual ? { bilingual: opts.tokenBilingual } : {}),
    }),
    translateText: async () => ({ ok: true, translatedText: 'Ella dirige la empresa.' }),
  }));
  vi.doMock('../../src/background/ai-enrich', () => ({
    getAiSettings: async () => ({ provider: 'disabled', enrichOnSave: false }),
    getResolvedNativeLang: async () => 'es',
    enrichWithAi: async () => ({ ok: false, error: 'disabled' }),
  }));
  vi.doMock('../../src/background/enrichment/orchestrator', () => ({
    runEnrichment: async () => ({
      entry: null,
      ...(opts.vipTranslations ? { vip: { translations: opts.vipTranslations.map((text) => ({ text })) } } : {}),
    }),
  }));
  vi.doMock('../../src/background/tts', () => ({
    generateTtsAudio: async () => ({ ok: false, error: 'disabled' }),
  }));
  vi.doMock('../../src/background/audio-capture-manager', () => ({
    getAudioCaptureStatus: async () => ({ active: false }),
    extractAudioClip: async () => ({ ok: false }),
  }));
  vi.doMock('../../src/background/vip-settings', () => ({
    getVipSettings: async () => ({ enabled: false }),
    loadTranslateTargetLang: async () => 'es',
  }));
  vi.doMock('../../src/background/phonetic-augment', () => ({ getMissingPhonetic: async () => '' }));
  vi.doMock('../../src/background/cue-window', () => ({
    computeCueWindow: () => ({ start: 0, end: 0, cueEndInFuture: false }),
    shouldFallbackToTts: () => true,
    waitForCueTailMs: () => 0,
  }));
  vi.doMock('../../src/shared/net-guard', () => ({
    fetchMediaWithLimits: async () => { throw new Error('offline'); },
    mediaExtFor: () => 'jpg',
  }));
  return { addNote };
}

const MAPPING = {
  ankiUrl: 'http://127.0.0.1:8765',
  deckName: 'Kivara QA',
  modelName: 'KivaraLingo',
  fieldSources: { word: 'word', translation: 'translation', bilingual: 'bilingual' },
} as const;

function bilingualOf(addNote: ReturnType<typeof vi.fn>): string {
  const call = addNote.mock.calls[0] as unknown as [{ fields: Record<string, string> }];
  return call[0].fields.bilingual ?? '';
}

beforeEach(() => {
  vi.resetModules();
});

describe('campo bilingüe — una fila por acepción', () => {
  it('un gloss contextual que ya es lista unida no se añade dos veces', async () => {
    const { addNote } = setupMocks({
      vipTranslations: ['llamada', 'anillo', 'llamar'],
    });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'ring',
      sentence: 'Give me a ring tonight.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
      contextGloss: 'llamada · anillo · llamar',
      contextGlossSource: 'local-default',
      media: { platform: 'netflix', series: 'Stranger Things', season: 1, episode: 1, title: 'Chapter One', url: 'https://www.netflix.com/watch/1' },
    }, MAPPING as never, undefined as never);

    const bilingual = bilingualOf(addNote);
    expect(bilingual.split(' · ')).toEqual(['llamada', 'anillo', 'llamar']);
  });

  it('"(verbo) correr" colapsa con "correr" (misma acepción)', async () => {
    const { addNote } = setupMocks({
      tokenBilingual: '(verbo) correr',
      vipTranslations: ['dirigir', 'gestionar', 'administrar', 'correr'],
    });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
      contextGloss: '(verbo) correr',
      contextGlossSource: 'local-default',
      media: { platform: 'netflix', series: 'Stranger Things', season: 1, episode: 1, title: 'Chapter One', url: 'https://www.netflix.com/watch/1' },
    }, MAPPING as never, undefined as never);

    const rows = bilingualOf(addNote).split(' · ');
    // R4B precision cap: at most 3 clean senses; the duplicate `correr`
    // collapses and never appears twice.
    expect(rows).toEqual(['dirigir', 'gestionar', 'administrar']);
    expect(rows.filter((r) => /correr/.test(r))).toHaveLength(0);
  });

  it('conserva la acepción sin etiqueta cuando la etiquetada llega primero', async () => {
    const { addNote } = setupMocks({
      tokenBilingual: 'banco (dinero)',
      vipTranslations: ['orilla'],
    });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'bank',
      sentence: 'Meet me by the river bank.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
      contextGloss: 'banco (dinero)',
      contextGlossSource: 'local-default',
      media: { platform: 'netflix', series: 'Stranger Things', season: 1, episode: 1, title: 'Chapter One', url: 'https://www.netflix.com/watch/1' },
    }, MAPPING as never, undefined as never);

    const rows = bilingualOf(addNote).split(' · ');
    expect(rows[0]).toBe('orilla');
    expect(rows).toContain('banco (dinero)');
    expect(rows).toHaveLength(2);
  });
});
