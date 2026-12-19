/**
 * Cloze sobre la forma REAL de la frase.
 *
 * Evidencia RED (live, mazo `Kivara QA`, 2026-12-17): la tarjeta de `run` se
 * guardó con `She <b>run</b>s the company.` y la de `talk` con
 * `What are you <b>talk</b>in&#39; about?` — el token de consulta es la forma
 * de cita y la frase trae la flexión (o la elisión oral), así que el resaltado
 * partía la palabra en dos. El wrapper debe cubrir la palabra completa.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

function setupMocks() {
  const addNote = vi.fn(async () => 123);
  vi.doMock('../../src/background/anki-connect', () => ({
    ankiConnect: {
      addNote,
      findNotes: vi.fn(async () => [] as number[]),
      notesInfo: vi.fn(async () => []),
      storeMediaFile: vi.fn(async (f: string) => f),
    },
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
    translateToken: async () => ({ type: 'word', translation: 'correr' }),
    translateText: async () => ({ ok: true, translatedText: 'Ella dirige la empresa.' }),
  }));
  vi.doMock('../../src/background/ai-enrich', () => ({
    getAiSettings: async () => ({ provider: 'disabled', enrichOnSave: false }),
    getResolvedNativeLang: async () => 'es',
    enrichWithAi: async () => ({ ok: false, error: 'disabled' }),
  }));
  vi.doMock('../../src/background/enrichment/orchestrator', () => ({
    runEnrichment: async () => ({ entry: null }),
  }));
  vi.doMock('../../src/background/tts', () => ({ generateTtsAudio: async () => ({ ok: false, error: 'disabled' }) }));
  vi.doMock('../../src/background/audio-capture-manager', () => ({
    getAudioCaptureStatus: async () => ({ active: false }),
    extractAudioClip: async () => ({ ok: false }),
  }));
  vi.doMock('../../src/background/vip-settings', () => ({
    getVipSettings: async () => ({ enabled: false }),
    loadTranslateTargetLang: async () => 'es',
  }));
  vi.doMock('../../src/background/phonetic-augment', () => ({ getMissingPhonetic: async () => '' }));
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
  fieldSources: {},
};

async function clozeFor(token: string, sentence: string): Promise<string> {
  const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
  const { addNote } = setupMocksReturn;
  await createCardFromRequest({
    token,
    sentence,
    kind: 'word',
    lang: 'en',
    deck: 'Kivara QA',
  }, MAPPING as never, undefined as never);
  const calls = addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>;
  const call = calls[calls.length - 1][0];
  return call.fields.cloze ?? '';
}

let setupMocksReturn: { addNote: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.resetModules();
  setupMocksReturn = setupMocks();
});

describe('cloze — resaltado de la forma flexionada', () => {
  it('cubre la flexión verbal ("runs", no "run" + "s")', async () => {
    const cloze = await clozeFor('run', 'She runs the company.');
    expect(cloze).toContain('<b>runs</b>');
    expect(cloze).not.toContain('<b>run</b>s');
  });

  it('cubre la elisión oral del gerundio ("talkin\'")', async () => {
    const cloze = await clozeFor('talk', "What are you talkin' about?");
    expect(cloze).toContain('<b>talkin&#39;</b>');
    expect(cloze).not.toContain('<b>talk</b>');
  });

  it('mantiene el token exacto cuando la frase lo trae tal cual', async () => {
    expect(await clozeFor('ring', 'Give me a ring tonight.')).toContain('<b>ring</b>');
    expect(await clozeFor('wait', "Wait 'til tomorrow.")).toContain('<b>Wait</b>');
  });

  it('nunca se come la palabra vecina ("rundown" no es "run"+d)', async () => {
    expect(await clozeFor('run', 'A rundown of events.')).not.toContain('<b>');
  });

  it('sin coincidencia textual no inventa resaltado (I.D. vs id)', async () => {
    expect(await clozeFor('id', 'Show your I.D. please.')).not.toContain('<b>');
  });
});
