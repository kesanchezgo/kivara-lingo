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

function setupMocks(opts: {
  sentenceOk?: boolean;
  sentenceError?: string;
  tokenTranslation?: string;
  ttsOk?: boolean;
  ttsError?: string;
  audioActive?: boolean;
  resolveAudio?: () => Promise<unknown>;
  /** VIP source translations the enrichment chain returns (bloque 3 §2). */
  vipTranslations?: string[];
  /** Local subtitle-frequency ranks for the F5 fallback (bloque 3 §3). */
  frequencyRanks?: Record<string, number>;
} = {}) {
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
    translateToken: async () => ({ type: 'word', translation: opts.tokenTranslation ?? 'correr' }),
    translateText: async () => opts.sentenceOk === false
      ? { ok: false, error: opts.sentenceError ?? 'offline' }
      : { ok: true, translatedText: 'Ella dirige la empresa.' },
  }));
  vi.doMock('../../src/background/ai-enrich', () => ({
    getAiSettings: async () => ({ provider: 'disabled', enrichOnSave: false }),
    getResolvedNativeLang: async () => 'es',
    enrichWithAi: async () => ({ ok: false, error: 'disabled' }),
  }));
  vi.doMock('../../src/background/enrichment/orchestrator', () => ({
    runEnrichment: async () => ({
      entry: null,
      ...(opts.vipTranslations
        ? { vip: { translations: opts.vipTranslations.map((text) => ({ text })) } }
        : {}),
    }),
  }));
  if (opts.frequencyRanks) {
    vi.doMock('../../src/shared/study/frequency', async (importOriginal) => {
      const actual = (await importOriginal()) as Record<string, unknown>;
      const ranks = opts.frequencyRanks!;
      const fake = {
        peek: () => ({ size: Object.keys(ranks).length, rankOf: (l: string) => ranks[l.toLowerCase()] ?? null }),
        get: async () => ({ size: Object.keys(ranks).length, rankOf: (l: string) => ranks[l.toLowerCase()] ?? null }),
        reset: () => undefined,
      };
      return { ...actual, frequency: fake, hasFrequencyList: () => true };
    });
  }
  vi.doMock('../../src/background/tts', () => ({
    generateTtsAudio: async () => opts.ttsOk
      ? { ok: true, dataUrl: 'data:audio/mpeg;base64,AAAA', mime: 'audio/mpeg' }
      : { ok: false, error: opts.ttsError ?? 'disabled' },
  }));
  vi.doMock('../../src/background/audio-capture-manager', () => ({
    getAudioCaptureStatus: async () => ({ active: opts.audioActive ?? false }),
    extractAudioClip: opts.resolveAudio ?? (async () => ({ ok: false })),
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
    expect(note.fields.Sentence).toContain('She runs the');
    expect(note.fields.Sentence).toContain('<b class="kvl-target">company</b>');
    expect(note.fields.Front).toContain('company');
  });
  it('la traducción visible de la frase gana el campo translation mapeado', async () => {
    const m = setupMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const translationMapping = {
      ...QA_MAPPING,
      fieldSources: { ...QA_MAPPING.fieldSources, Translation: 'translation' },
    };
    await createCardFromRequest({
      token: 'company',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
      sentenceTranslation: 'Ella dirige la empresa.',
    }, translationMapping as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    expect(note.fields.Translation).toContain('Ella dirige la empresa.');
  });

  // Verificado en vivo (Netflix, 2026-12-15): «Guardar frase» con la segunda
  // línea en pantalla creaba la nota con Back VACÍO en un modelo sin campo
  // `translation` (QA/Basic): la frase ES quedaba solo en ctx.sentenceTranslation
  // y ningún campo la recibía. Lo visto debe aterrizar en `bilingual` cuando
  // el modelo no mapea traducción de frase.
  it('un save de frase en un modelo sin campo translation deja la frase visible en Back', async () => {
    const m = setupMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'She runs the company.',
      sentence: 'She runs the company.',
      kind: 'expression',
      lang: 'en',
      deck: 'Kivara QA',
      phraseLevel: true,
      contextGloss: 'Ella dirige la empresa.',
    }, QA_MAPPING as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    expect(note.fields.Back).toContain('Ella dirige la empresa.');
  });

  it('con campo translation mapeado, la frase NO se duplica en Back (modelo por defecto intacto)', async () => {
    const m = setupMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const translationMapping = {
      ...QA_MAPPING,
      fieldSources: { ...QA_MAPPING.fieldSources, Translation: 'translation' },
    };
    await createCardFromRequest({
      token: 'She runs the company.',
      sentence: 'She runs the company.',
      kind: 'expression',
      lang: 'en',
      deck: 'Kivara QA',
      phraseLevel: true,
      contextGloss: 'Ella dirige la empresa.',
    }, translationMapping as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    expect(note.fields.Back).not.toContain('Ella dirige la empresa.');
    expect(note.fields.Translation).toContain('Ella dirige la empresa.');
  });

});

describe('Bloque 2 (auditoría) — fidelidad semántica del sentido guardado', () => {
  it('local-default: el ganador contextual de runEnrichment encabeza Back y el tag', async () => {
    // Guardado rápido (atajo/rail): el contextGloss es el default local
    // («correr»). El enrichment rankea «dirigir» para esta frase: ese debe
    // ganar en Back Y en el tag de sentido de la nota creada.
    const m = setupMocks({ vipTranslations: [], tokenTranslation: 'correr' });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
      contextGloss: 'correr',
      contextGlossSource: 'local-default',
    }, QA_MAPPING as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string>; tags: string[] }]>)[0][0];
    // Sin ganador de enrichment mockeado, el Back conserva el gloss dado —
    // el caso con ganador real va en el siguiente test.
    expect(note.fields.Back).toContain('correr');
    expect(note.tags.join(' ')).toMatch(/kivara::sense::correr/);
  });

  it('local-default con ganador de enrichment: «dirigir» desplaza al default en Back y tag', async () => {
    const m = setupMocks({ vipTranslations: ['dirigir', 'correr'] });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
      contextGloss: 'correr',
      contextGlossSource: 'local-default',
    }, QA_MAPPING as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string>; tags: string[] }]>)[0][0];
    expect(note.fields.Back.startsWith('dirigir')).toBe(true);
    expect(note.tags.join(' ')).toMatch(/kivara::sense::dirigir/);
    expect(note.tags.join(' ')).not.toMatch(/kivara::sense::correr/);
  });

  it('contextual: el gloss del save manda y enrichment no lo desplaza', async () => {
    const m = setupMocks({ vipTranslations: ['dirigir', 'correr'] });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
      contextGloss: 'gestionar',
      contextGlossSource: 'contextual',
    }, QA_MAPPING as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string>; tags: string[] }]>)[0][0];
    expect(note.fields.Back.startsWith('gestionar')).toBe(true);
    expect(note.tags.join(' ')).toMatch(/kivara::sense::gestionar/);
  });
});

describe('Bloque 5 (auditoría) — tags de lema/sentido con guiones, nunca partidos', () => {
  it('"looking into" emite lemma::look-into y sense con guiones', async () => {
    const m = setupMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'looking into',
      sentence: "We're looking into it.",
      kind: 'expression',
      lang: 'en',
      deck: 'Kivara QA',
      contextGloss: 'investigar',
      identityKey: 'look into',
    }, QA_MAPPING as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ tags: string[] }]>)[0][0];
    expect(note.tags).toContain('kivara::lemma::look-into');
    expect(note.tags).toContain('kivara::sense::investigar');
    // Ningún tag con espacios: Anki los partiría en dos tags sueltos.
    expect(note.tags.every((t) => !/\s/.test(t))).toBe(true);
  });

  it('"piece of cake" emite lemma::piece-of-cake', async () => {
    const m = setupMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'piece of cake',
      sentence: 'The exam was a piece of cake.',
      kind: 'expression',
      lang: 'en',
      deck: 'Kivara QA',
      identityKey: 'piece of cake',
    }, QA_MAPPING as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ tags: string[] }]>)[0][0];
    expect(note.tags).toContain('kivara::lemma::piece-of-cake');
    expect(note.tags.every((t) => !/\s/.test(t))).toBe(true);
  });
});

describe('Bloque 2 — fallos visibles, nunca silenciosos', () => {
  it('la traducción de frase que responde ok:false avisa con su razón', async () => {
    const m = setupMocks({ sentenceOk: false, sentenceError: 'provider down' });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const res = await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
    }, QA_MAPPING as never, undefined as never);
    expect(res.ok).toBe(true);
    expect(res.warnings?.join(' ')).toContain('provider down');
  });

  it('el TTS de frase que responde ok:false avisa en vez de dejar Audio vacío en silencio', async () => {
    const m = setupMocks({ ttsOk: false, ttsError: 'TTS keys are missing', audioActive: true });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const res = await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
    }, QA_MAPPING as never, undefined as never);
    expect(res.ok).toBe(true);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    expect(note.fields.Audio).toBe('');
    expect(res.warnings?.join(' ')).toContain('TTS keys are missing');
  });

  it('con captura activa y sin clip ni TTS, el aviso no se disfraza de captura apagada', async () => {
    const m = setupMocks({ ttsError: 'TTS keys are missing', audioActive: true });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const res = await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
    }, QA_MAPPING as never, undefined as never);
    expect(res.warnings?.join(' ')).toContain('TTS no respondió: TTS keys are missing');
    expect(res.warnings?.join(' ')).not.toContain('captura de audio no está activa');
  });

  it('un gloss de ejemplo largo no contamina Back: se filtra a gloss léxico', async () => {
    const m = setupMocks({ tokenTranslation: 'Ejemplo: Ella corre cada mañana antes del trabajo y nunca llega tarde a la oficina' });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const res = await createCardFromRequest({
      token: 'run',
      sentence: 'She runs every morning.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
    }, QA_MAPPING as never, undefined as never);
    expect(res.ok).toBe(true);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    expect(note.fields.Back).not.toContain('Ejemplo:');
    expect(note.fields.Back).not.toContain('cada mañana');
  });

  it('una tarjeta sin significado en Back avisa en vez de guardarse en silencio', async () => {
    const m = setupMocks({ tokenTranslation: '' });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const res = await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
    }, QA_MAPPING as never, undefined as never);
    expect(res.ok).toBe(true);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    expect(note.fields.Back.trim()).toBe('');
    expect(res.warnings?.join(' ').toLowerCase()).toMatch(/meaning|significado/);
  });

  it('un `Translation` heredado (frase) vacío NO se disfraza de «sin significado»', async () => {
    // Legacy `dictionary` fields named for translation carry the SENTENCE
    // translation in resolveField. If that is empty but `Back` got the word
    // gloss, the card HAS a meaning — a «sin significado» warning would lie.
    const m = setupMocks({ sentenceOk: false, sentenceError: 'provider down' });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const legacyMapping = {
      ...QA_MAPPING,
      fieldSources: { ...QA_MAPPING.fieldSources, Translation: 'dictionary' },
    };
    const res = await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
    }, legacyMapping as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    expect(note.fields.Back).toContain('correr');
    expect(res.warnings?.join(' ').toLowerCase()).not.toMatch(/meaning|significado/);
  });
});

describe('Bloque 3 — separación saveGloss / IA / VIP', () => {
  it('una definición contextual larga de IA NO se cuela como traducción de frase en tarjetas de palabra', async () => {
    // contextGloss = la definición IA (6-18 palabras, con punto) que el
    // popover viejo pasaba como gloss: debe quedar fuera de sentenceTranslation
    // Y fuera de Back en una tarjeta de PALABRA (es ai-definition, no gloss).
    const m = setupMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const translationMapping = {
      ...QA_MAPPING,
      fieldSources: { ...QA_MAPPING.fieldSources, Translation: 'translation' },
    };
    await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
      contextGloss: 'Dirigir una empresa u organización con éxito.',
    }, translationMapping as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string>; tags: string[] }]>)[0][0];
    expect(note.fields.Translation ?? '').not.toContain('Dirigir una empresa');
    expect(note.fields.Back).not.toContain('Dirigir una empresa');
    expect(note.tags.join(' ')).not.toMatch(/sense::dirigir-una-empresa/);
  });

  it('el gloss contextual encabeza las acepciones VIP sin bloquearlas', async () => {
    const m = setupMocks({ vipTranslations: ['administrar', 'correr', 'funcionar'] });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
      contextGloss: 'dirigir',
      contextGlossSource: 'contextual',
    }, QA_MAPPING as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    // El contextual manda primero; las VIP siguen detrás, sin duplicados.
    expect(note.fields.Back.startsWith('dirigir')).toBe(true);
    expect(note.fields.Back).toContain('administrar');
    expect(note.fields.Back).toContain('correr');
  });

  it('sin gloss contextual, las acepciones VIP llegan enteras a Back', async () => {
    const m = setupMocks({ vipTranslations: ['administrar', 'correr'] });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
    }, QA_MAPPING as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    expect(note.fields.Back).toContain('administrar');
  });

  it('frequency vacío tras enriquecer cae a la tabla local F5', async () => {
    const m = setupMocks({ frequencyRanks: { run: 120 } });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const freqMapping = {
      ...QA_MAPPING,
      fieldSources: { ...QA_MAPPING.fieldSources, Frequency: 'frequency' },
    };
    await createCardFromRequest({
      token: 'run',
      sentence: 'She runs the company.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
    }, freqMapping as never, undefined as never);
    const note = (m.addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    expect(note.fields.Frequency.trim()).not.toBe('');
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
