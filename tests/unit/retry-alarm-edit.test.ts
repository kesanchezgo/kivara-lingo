/**
 * Bloque 3 (auditoría 2026-12-15) — el drenaje por alarma respeta la edición.
 *
 * `retryPendingNotes` (capture-orchestrator) replayaba `row.request` tal cual
 * desde Dexie. Una quick-edit del panel parchea solo la FILA DEL REGISTRO,
 * así que un reintento por alarma minutos después reconstruía la nota con el
 * texto PRE-edición. El drenaje ahora lee la fila del registro por cardId y
 * aplica la edición (frase + nota personal como contextGloss) antes de
 * llamar a createCardFromRequest — el mismo merge que hace `retryCard`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecentCard } from '../../src/shared/cards';

interface PendingRow {
  id?: number;
  request: Record<string, unknown>;
  retries: number;
  lastError?: string;
  resolvedAudio?: { dataUrl: string; mime: string } | null;
}

function setup(opts: {
  cards?: RecentCard[];
  rows?: PendingRow[];
} = {}) {
  const cards = opts.cards ?? [];
  const rows = opts.rows ?? [];
  const addNote = vi.fn(async () => 123);
  const findNotes = vi.fn(async () => [] as number[]);
  const notesInfo = vi.fn(async () => [] as Array<{ noteId: number; fields: Record<string, { value: string }>; tags?: string[] }>);
  const storeMediaFile = vi.fn(async (filename: string) => filename);

  vi.doMock('../../src/background/anki-connect', () => ({
    ankiConnect: { addNote, findNotes, notesInfo, storeMediaFile },
    dataUrlToBase64: (s: string) => s,
    AnkiConnectError: class extends Error {},
  }));

  const pendingDelete = vi.fn(async () => undefined);
  const pendingUpdate = vi.fn(async () => undefined);
  vi.doMock('../../src/shared/db', () => ({
    getDB: () => ({
      saved_notes: {
        where: () => ({ equals: () => ({ first: async () => null }) }),
        put: async () => undefined,
      },
      pending_notes: {
        where: () => ({ belowOrEqual: () => ({ toArray: async () => rows }) }),
        add: async () => undefined,
        update: pendingUpdate,
        delete: pendingDelete,
      },
      translation_cache: { get: async () => undefined, put: async () => undefined },
      media_cache: { get: async () => undefined, put: async () => undefined },
      ai_cache: { get: async () => undefined, put: async () => undefined },
    }),
  }));

  const registryGet = vi.fn(async (id: string) => cards.find((c) => c.id === id));
  vi.doMock('../../src/background/card-registry', () => ({
    cardRegistry: {
      get: registryGet,
      patch: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
    },
  }));

  vi.doMock('../../src/background/translate', () => ({
    translateToken: async () => ({ type: 'word', translation: 'correr' }),
    translateText: async () => ({ ok: true, translatedText: 'Ella corre.' }),
  }));
  vi.doMock('../../src/background/ai-enrich', () => ({
    getAiSettings: async () => ({ provider: 'disabled', enrichOnSave: false }),
    getResolvedNativeLang: async () => 'es',
    enrichWithAi: async () => ({ ok: false, error: 'disabled' }),
  }));
  vi.doMock('../../src/background/enrichment/orchestrator', () => ({
    runEnrichment: async () => ({ entry: null }),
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
  vi.doMock('../../src/background/phonetic-augment', () => ({
    getMissingPhonetic: async () => '',
  }));
  vi.doMock('../../src/background/cue-window', () => ({
    computeCueWindow: () => ({ start: 0, end: 0, cueEndInFuture: false }),
    shouldFallbackToTts: () => true,
    waitForCueTailMs: () => 0,
  }));
  vi.doMock('../../src/shared/net-guard', () => ({
    fetchMediaWithLimits: async () => { throw new Error('offline'); },
    mediaExtFor: () => 'jpg',
  }));

  return { addNote, registryGet, pendingDelete, pendingUpdate };
}

function registryCard(overrides: Partial<RecentCard> = {}): RecentCard {
  return {
    id: 'card-1',
    word: 'sane',
    sentence: 'Edited line.',
    note: 'edited sense',
    status: 'queued',
    kind: 'word',
    deck: 'English vocabulary',
    lang: 'en',
    createdAt: 1,
    attempts: 1,
    tags: [],
    ...overrides,
  };
}

const MAPPING = {
  ankiUrl: 'http://127.0.0.1:8765',
  deckName: 'English vocabulary',
  modelName: 'KivaraLingo',
  fieldSources: { Front: 'selection', Back: 'bilingual', Sentence: 'cue' },
};

function pendingRow(request: Record<string, unknown>): PendingRow {
  return {
    id: 10,
    request: {
      cardId: 'card-1', token: 'sane', deck: 'English vocabulary',
      lang: 'en', language: 'en', kind: 'word',
      ...request,
    },
    retries: 0,
    resolvedAudio: null,
  };
}

beforeEach(() => {
  vi.resetModules();
});

describe('retryPendingNotes (alarma) aplica la edición del registro', () => {
  it('la nota creada lleva la frase editada y el gloss editado en Back', async () => {
    const m = setup({
      cards: [registryCard()],
      rows: [pendingRow({ sentence: 'Original line.', contextGloss: 'original gloss' })],
    });
    const { retryPendingNotes } = await import('../../src/background/capture-orchestrator');
    const res = await retryPendingNotes(MAPPING as never, {} as never);

    expect(res).toEqual({ retried: 1, succeeded: 1 });
    expect(m.registryGet).toHaveBeenCalledWith('card-1');
    expect(m.addNote).toHaveBeenCalledTimes(1);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    expect(note.fields.Sentence).toContain('Edited line.');
    expect(note.fields.Sentence).not.toContain('Original line.');
    expect(note.fields.Back).toContain('edited sense');
    expect(note.fields.Back).not.toContain('original gloss');
    expect(m.pendingDelete).toHaveBeenCalledWith(10);
  });

  it('sin fila en el registro, la petición encolada se replays tal cual', async () => {
    const m = setup({
      cards: [],
      rows: [pendingRow({ sentence: 'Original line.', contextGloss: 'original gloss' })],
    });
    const { retryPendingNotes } = await import('../../src/background/capture-orchestrator');
    const res = await retryPendingNotes(MAPPING as never, {} as never);

    expect(res).toEqual({ retried: 1, succeeded: 1 });
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    expect(note.fields.Sentence).toContain('Original line.');
    expect(note.fields.Back).toContain('original gloss');
  });
});
