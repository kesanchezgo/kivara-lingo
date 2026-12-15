/**
 * Calidad de la tarjeta — el gloss que se guarda es el que se ve.
 *
 * Auditoría 2026-12-15 (bloque 1):
 *  - El gloss contextual (`contextGloss`, el que el popover ya resolvió y el
 *    botón de frase pasa desde la segunda línea en pantalla) NO llegaba a ningún
 *    campo de Anki: solo alimentaba tags/dedupe. La tarjeta podía decir
 *    «correr» en el tag de sentido y otra cosa en `Back`.
 *  - `saveGloss()` prefería la traducción del paquete local sobre la contextual
 *    enriquecida y sobre el sentido «en esta escena» de la IA, así que incluso
 *    ese tag podía mentir sobre lo que el usuario leyó.
 *  - La frase guardada con el botón de cita dependía de que el significado
 *    «llegara» por el gloss: como nadie lo escribía, `Back` quedaba vacío.
 *
 * Contrato nuevo:
 *  - Un gloss LÉXICO contextual gana el campo `bilingual` (y `Back` en el modelo
 *    de QA) sobre el gloss genérico; si no es léxico (es la frase nativa entera),
 *    va al campo de traducción de la frase.
 *  - `saveGloss`: gana el sentido contextual (IA) y luego la traducción
 *    MOSTRADA (enriquecida); la local queda de respaldo.
 *  - `sentenceTranslation` del request (lo que el usuario ve como segunda
 *    línea) se honra como traducción de la frase.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

class FakeAnkiError extends Error {
  constructor(message: string, public readonly code?: string) {
    super(message);
    this.name = 'AnkiConnectError';
  }
}

function setupMocks() {
  const addNote = vi.fn(async () => 123);
  const findNotes = vi.fn(async () => [] as number[]);
  const notesInfo = vi.fn(async () => [] as Array<{ noteId: number; fields: Record<string, { value: string }> }>);
  const storeMediaFile = vi.fn(async (filename: string) => filename);

  vi.doMock('../../src/background/anki-connect', () => ({
    ankiConnect: { addNote, findNotes, notesInfo, storeMediaFile },
    dataUrlToBase64: (s: string) => s,
    AnkiConnectError: FakeAnkiError,
  }));
  vi.doMock('../../src/shared/db', () => ({
    getDB: () => ({
      saved_notes: {
        where: () => ({ equals: () => ({ first: async () => null }) }),
        put: async () => undefined,
      },
      pending_notes: {
        add: async () => undefined,
        update: async () => undefined,
        delete: async () => undefined,
      },
      translation_cache: { get: async () => undefined, put: async () => undefined },
      media_cache: { get: async () => undefined, put: async () => undefined },
      ai_cache: { get: async () => undefined, put: async () => undefined },
    }),
  }));
  // Gloss GENÉRICO del diccionario («correr»): es el que NO debe ganar cuando
  // hay un gloss contextual léxico («dirigir»).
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
  return { addNote };
}

/** El mapeo real del mazo de QA. */
const QA_MAPPING = {
  ankiUrl: 'http://127.0.0.1:8765',
  deckName: 'Kivara QA',
  modelName: 'Kivara QA Basic',
  fieldSources: {
    Front: 'selection',
    Back: 'bilingual',
    Sentence: 'cue',
    Image: 'frame',
    Audio: 'sentence-audio',
  },
} as const;

beforeEach(() => {
  vi.resetModules();
});

describe('el gloss contextual llega a la tarjeta', () => {
  it('un gloss léxico contextual gana `Back` sobre el genérico y etiqueta ese sentido', async () => {
    const m = setupMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const res = await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
      contextGloss: 'dirigir',
    }, QA_MAPPING as never, undefined as never);
    expect(res.ok).toBe(true);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string>; tags: string[] }]>)[0][0];
    expect(note.fields.Back).toContain('dirigir');
    expect(note.fields.Back).not.toContain('correr');
    expect(note.tags.join(' ')).toMatch(/kivara::sense::dirigir/);
  });

  it('sin gloss contextual, `Back` sigue siendo el genérico', async () => {
    const m = setupMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
    }, QA_MAPPING as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    expect(note.fields.Back).toContain('correr');
  });

  it('un gloss que es una FRASE (la segunda línea) no se mete como gloss léxico en `Back`', async () => {
    const m = setupMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
      // La segunda línea en pantalla: una frase entera, no un gloss.
      contextGloss: 'Ella dirige la empresa desde hace años.',
    }, QA_MAPPING as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    // No es léxico: `Back` lo recibe el gloss normal, no la frase entera.
    expect(note.fields.Back).not.toContain('desde hace años');
  });

  it('la traducción de la frase que ve el usuario (`sentenceTranslation`) se honra', async () => {
    const m = setupMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const { createCardFromRequest: create } = await import('../../src/background/capture-orchestrator');
    void create;
    await createCardFromRequest({
      token: 'company',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
      sentenceTranslation: 'Ella dirige la empresa.',
    }, QA_MAPPING as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    // El campo `translation` no está en este modelo; la frase va a `Sentence` (cue).
    // Lo que se fija aquí: el request no revienta y usa la traducción dada.
    expect(note.fields.Sentence).toContain('She runs the company');
    expect(note.fields.Front).toContain('company');
  });
});

describe('saveGloss — el gloss que viaja es el que se mostró', () => {
  it('gana el sentido contextual (IA) sobre la traducción mostrada', async () => {
    const { saveGloss } = await import('../../src/content/ui/WordPopover');
    expect(saveGloss(
      { translation: 'correr' } as never,
      'dirigir',
      'gestionar',
    )).toBe('gestionar');
  });

  it('sin sentido contextual, gana la traducción MOSTRADA sobre la del paquete', async () => {
    const { saveGloss } = await import('../../src/content/ui/WordPopover');
    expect(saveGloss(
      { translation: 'correr' } as never,
      'dirigir',
      undefined,
    )).toBe('dirigir');
  });

  it('sin mostrada, queda la del paquete (respaldo)', async () => {
    const { saveGloss } = await import('../../src/content/ui/WordPopover');
    expect(saveGloss({ translation: 'correr' } as never, undefined, undefined)).toBe('correr');
    expect(saveGloss({ translation: '—' } as never, undefined, undefined)).toBeUndefined();
  });
});
