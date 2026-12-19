/**
 * Bloques 1 y 2 — modelo KivaraLingo completo (18 campos) y diseño de
 * exposición 1:1 entre CardPreview y la plantilla real de Anki.
 *
 * RED antes de tocar producción: campos canónicos, auto-mapeo 1:1, migración
 * no destructiva con modelFieldAdd, normalización de mapping y la plantilla
 * .kvl-shell claro/.night_mode con el cloze enmascarado por CSS.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const CANONICAL_18 = [
  'word', 'phonetic', 'sentence', 'cloze', 'translation', 'bilingual',
  'monolingual', 'picture', 'sentence audio', 'word audio', 'source',
  'frequency', 'synonyms', 'antonyms', 'collocations', 'examples',
  'etymology', 'mnemonic',
];

describe('Bloque 1 — modelo KivaraLingo de 18 campos', () => {
  it('KIVARA_MODEL_FIELDS expone los 18 campos canónicos en orden', async () => {
    const { KIVARA_MODEL_FIELDS } = await import('../../src/shared/anki-model');
    expect([...KIVARA_MODEL_FIELDS]).toEqual(CANONICAL_18);
  });

  it('buildKivaraModel instala los 18 campos en orden', async () => {
    const { buildKivaraModel } = await import('../../src/shared/anki-model');
    expect(buildKivaraModel().inOrderFields).toEqual(CANONICAL_18);
  });

  it('FALLBACK_FIELDS de CardsTab lista los 18 campos', () => {
    const src = readFileSync('src/app/components/tabs/CardsTab.tsx', 'utf8');
    for (const field of CANONICAL_18) {
      expect(src, `FALLBACK_FIELDS debe incluir '${field}'`).toContain(`'${field}'`);
    }
  });

  it('detectFieldSource auto-mapea los 18 nombres exactos 1:1', async () => {
    const { detectFieldSource } = await import('../../src/shared/anki-field-detect');
    const expected: Record<string, string> = {
      word: 'selection',
      phonetic: 'phonetic',
      sentence: 'cue',
      cloze: 'cloze',
      translation: 'translation',
      bilingual: 'bilingual',
      monolingual: 'monolingual',
      picture: 'frame',
      'sentence audio': 'sentence-audio',
      'word audio': 'word-audio',
      source: 'source',
      frequency: 'frequency',
      synonyms: 'synonyms',
      antonyms: 'antonyms',
      collocations: 'collocations',
      examples: 'examples',
      etymology: 'etymology',
      mnemonic: 'mnemonic',
    };
    for (const field of CANONICAL_18) {
      expect(detectFieldSource(field, 'KivaraLingo'), field).toBe(expected[field]);
    }
  });

  it('normalizeAnkiMapping autocompleta los campos nuevos sin pisar elecciones manuales', async () => {
    const { normalizeAnkiMapping } = await import('../../src/shared/anki-model');
    const mapping = {
      deckName: 'D',
      modelName: 'KivaraLingo',
      fieldSources: {
        word: 'manual',
        phonetic: 'phonetic',
        cloze: 'manual',
      },
    } as never;
    const normalized = normalizeAnkiMapping(mapping);
    const sources = (normalized as { fieldSources: Record<string, string> }).fieldSources;
    expect(sources.word, 'la elección manual previa se conserva').toBe('manual');
    expect(sources.cloze, 'la elección manual previa se conserva').toBe('manual');
    for (const field of CANONICAL_18) {
      expect(sources[field], `falta ${field}`).toBeTruthy();
    }
  });
});

describe('Bloque 1 — modelFieldAdd y migración en ensureKivaraModel', () => {
  beforeEach(() => vi.resetModules());

  it('ankiConnect.modelFieldAdd llama a la acción v6 con modelName y fieldName', async () => {
    const calls: Array<{ action: string; params: Record<string, unknown> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { action: string; params: Record<string, unknown> };
      calls.push({ action: body.action, params: body.params });
      return new Response(JSON.stringify({ result: null, error: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }));
    const { ankiConnect } = await import('../../src/background/anki-connect');
    await ankiConnect.modelFieldAdd('KivaraLingo', 'cloze', 'http://127.0.0.1:8765');
    expect(calls).toEqual([
      { action: 'modelFieldAdd', params: { modelName: 'KivaraLingo', fieldName: 'cloze' } },
    ]);
    vi.unstubAllGlobals();
  });

  function modelMocks(
    existingFields: string[],
    templates: Record<string, { Front: string; Back: string }>,
    styling?: string,
  ) {
    const modelNames = vi.fn(async () => ['KivaraLingo']);
    const modelFieldNames = vi.fn(async () => existingFields);
    const modelFieldAdd = vi.fn(async () => null);
    const modelTemplates = vi.fn(async () => templates);
    const modelStyling = vi.fn(async () => ({ css: styling ?? '' }));
    const updateModelTemplates = vi.fn(async () => null);
    const updateModelStyling = vi.fn(async () => null);
    const createModel = vi.fn(async () => null);
    vi.doMock('../../src/background/anki-connect', () => ({
      ankiConnect: {
        modelNames, modelFieldNames, modelFieldAdd, modelTemplates, modelStyling,
        updateModelTemplates, updateModelStyling, createModel,
      },
    }));
    return {
      modelNames, modelFieldNames, modelFieldAdd, modelTemplates, modelStyling,
      updateModelTemplates, updateModelStyling, createModel,
    };
  }

  it('añade con modelFieldAdd, en orden, los campos que falten sin recrear el modelo', async () => {
    const m = modelMocks(
      ['word', 'phonetic', 'sentence', 'translation', 'bilingual', 'monolingual', 'picture', 'sentence audio', 'word audio'],
      { 'Card 1': { Front: '<div class="kvl-shell">x</div>', Back: '<div class="kvl-shell">y</div>' } },
    );
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.createModel).not.toHaveBeenCalled();
    expect(m.modelFieldAdd.mock.calls.map((c) => (c as unknown as [string, string])[1])).toEqual([
      'cloze', 'source', 'frequency', 'synonyms', 'antonyms', 'collocations', 'examples', 'etymology', 'mnemonic',
    ]);
    // Cada alta va precedida de su lectura de campos (una sola lectura).
    expect(m.modelFieldNames).toHaveBeenCalledTimes(1);
  });

  it('repara plantilla y CSS antiguos (.kvl-card sin .kvl-shell) en sitio', async () => {
    const m = modelMocks(CANONICAL_18, {
      'Card 1': {
        Front: '<div class="kvl-card"><div class="kvl-word">{{word}}</div></div>',
        Back: '{{FrontSide}}<hr id="answer">{{#bilingual}}<div class="kvl-meaning">{{bilingual}}</div>{{/bilingual}}',
      },
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).toHaveBeenCalledTimes(1);
    expect(m.updateModelStyling).toHaveBeenCalledTimes(1);
    const written = (m.updateModelTemplates.mock.calls[0] as unknown as [
      string, Record<string, { Front: string; Back: string }>,
    ])[1];
    expect(written['Card 1']?.Front).toContain('kvl-shell');
    expect(written['Card 1']?.Back).toContain('kvl-shell');
    const css = (m.updateModelStyling.mock.calls[0] as unknown as [string, string])[1];
    expect(css).toContain('.kvl-shell');
    expect(css).toContain('.night_mode .kvl-shell');
  });

  it('repara el CSS (y solo el CSS) cuando la plantilla es canónica pero el estilo no lo es', async () => {
    // Caso real: la plantilla se actualizó a mano en Anki o el CSS quedó
    // sustituido por el de otro mazo; el render sale sin .kvl-shell y las
    // tarjetas se ven como un note pelado. La plantilla no debe reescribirse
    // (el usuario pudo retocarla) pero el estilo sí.
    const { buildKivaraModel } = await import('../../src/shared/anki-model');
    const canonical = buildKivaraModel();
    const m = modelMocks(
      CANONICAL_18,
      { 'Card 1': { Front: canonical.cardTemplates[0]!.Front, Back: canonical.cardTemplates[0]!.Back } },
      '.card { text-align: center; }',
    );
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).toHaveBeenCalledTimes(1);
    const css = (m.updateModelStyling.mock.calls[0] as unknown as [string, string])[1];
    expect(css).toContain('.kvl-shell');
    expect(css).toContain('.night_mode .kvl-shell');
  });

  it('un modelo sano con .kvl-shell no se toca', async () => {
    const { buildKivaraModel } = await import('../../src/shared/anki-model');
    const canonical = buildKivaraModel();
    const m = modelMocks(
      CANONICAL_18,
      { 'Card 1': { Front: canonical.cardTemplates[0]!.Front, Back: canonical.cardTemplates[0]!.Back } },
      canonical.css,
    );
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.modelFieldAdd).not.toHaveBeenCalled();
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });
});

describe('Bloque 2 — plantilla real .kvl-shell y diseño de exposición', () => {
  it('Front: eyebrow, audio de palabra, palabra 30px, IPA con peek y caja de contexto con cloze enmascarado', async () => {
    const { buildKivaraModel } = await import('../../src/shared/anki-model');
    const front = buildKivaraModel().cardTemplates[0]?.Front ?? '';
    expect(front).toContain('kvl-shell');
    expect(front).toContain('kvl-eyebrow');
    expect(front).toContain('{{word audio}}');
    expect(front).toContain('<div class="kvl-word">{{word}}</div>');
    expect(front).toContain('kvl-ipa kvl-peek');
    expect(front).toContain('{{#cloze}}');
    expect(front).toContain('kvl-cloze-front');
    expect(front).not.toContain('{{c1::');
  });

  it('Back: shell propia con #answer, cabecera, divisor, significado, definición, imagen, contexto, extras y origen', async () => {
    const { buildKivaraModel } = await import('../../src/shared/anki-model');
    const back = buildKivaraModel().cardTemplates[0]?.Back ?? '';
    expect(back).toContain('<div class="kvl-shell">');
    expect(back.startsWith('<div class="kvl-shell">')).toBe(true);
    expect(back.indexOf('id="answer"')).toBeGreaterThan(-1);
    expect(back.indexOf('id="answer"')).toBeLessThan(back.indexOf('{{word}}'));
    expect(back).toContain('kvl-eyebrow');
    expect(back).toContain('kvl-sep');
    expect(back).toContain('{{#frequency}}');
    expect(back).toContain('kvl-chip');
    expect(back).toContain('{{bilingual}}');
    expect(back).toContain('kvl-dashed');
    expect(back).toContain('{{monolingual}}');
    expect(back).toContain('{{#picture}}');
    expect(back).toContain('kvl-pic');
    expect(back).toContain('{{sentence audio}}');
    expect(back).toContain('kvl-cloze-back');
    expect(back).toContain('{{^cloze}}');
    expect(back).toContain('{{translation}}');
    for (const extra of ['synonyms', 'antonyms', 'collocations', 'examples', 'etymology', 'mnemonic']) {
      expect(back, `extra ${extra}`).toContain(`{{#${extra}}}`);
      expect(back, `cierre ${extra}`).toContain(`{{/${extra}}}`);
    }
    expect(back).toContain('kvl-source');
    expect(back).toContain('{{#source}}');
    expect(back).not.toContain('{{c1::');
    expect(back).not.toContain('{{FrontSide}}');
    expect(back).not.toContain('src="{{picture}}"');
  });

  it('CSS: .kvl-shell claro y .night_mode con las medidas del contrato y peek/cloze puros', async () => {
    const { buildKivaraModel } = await import('../../src/shared/anki-model');
    const css = buildKivaraModel().css;
    expect(css).toContain('.kvl-shell');
    expect(css).toContain('max-width: 520px');
    expect(css).toContain('margin: 18px auto');
    expect(css).toContain('padding: 22px 24px');
    expect(css).toContain('border-radius: 18px');
    expect(css).toContain('background: #ffffff');
    expect(css).toContain('color: #18181b');
    expect(css).toContain('box-shadow: 0 12px 32px -16px rgba(0,0,0,0.18)');
    expect(css).toContain('.night_mode .kvl-shell');
    expect(css).toContain('background: #14141b');
    expect(css).toContain('color: #f4f4f5');
    expect(css).toContain('filter: blur(4.5px)');
    expect(css).toContain('opacity: 0.38');
    expect(css).toContain('.kvl-peek:hover');
    expect(css).toContain('.kvl-cloze-front b');
    expect(css).toContain('.kvl-cloze-front b::after');
    expect(css).toContain('content: "[ … ]"');
    expect(css).toContain('.kvl-cloze-back b');
    expect(css).toContain('.kvl-word');
    expect(css).toContain('font-size: 30px');
  });

  it('needsKivaraTemplateRepair detecta plantillas sin .kvl-shell', async () => {
    const { buildKivaraModel, needsKivaraTemplateRepair } = await import('../../src/shared/anki-model');
    const model = buildKivaraModel();
    const front = model.cardTemplates[0]!.Front;
    const back = model.cardTemplates[0]!.Back;
    expect(needsKivaraTemplateRepair(back, front)).toBe(false);
    expect(needsKivaraTemplateRepair('<div class="kvl-card">{{word}}</div>', front)).toBe(true);
    expect(needsKivaraTemplateRepair(back, '<div class="kvl-card">{{word}}</div>')).toBe(true);
    expect(needsKivaraTemplateRepair('{{FrontSide}}<hr id="answer">{{#bilingual}}{{bilingual}}{{/bilingual}}')).toBe(true);
  });

  it('i18n: cards.tplCloze existe en es y en', async () => {
    const { ALL_MESSAGES } = await import('../../src/shared/i18n');
    expect(ALL_MESSAGES.es['cards.tplCloze']).toBe('Completa la frase');
    expect(ALL_MESSAGES.en['cards.tplCloze']).toBe('Fill in the sentence');
  });
});

describe('Bloque 2 — cloze sin {{c1::}} en modelo no-Cloze', () => {
  beforeEach(() => vi.resetModules());

  it('clozeHtml envuelve la palabra en <b> y jamás emite {{c1::}} en KivaraLingo', async () => {
    const addNote = vi.fn(async () => 1);
    const findNotes = vi.fn(async () => [] as number[]);
    const notesInfo = vi.fn(async () => []);
    vi.doMock('../../src/background/anki-connect', () => ({
      ankiConnect: { addNote, findNotes, notesInfo, storeMediaFile: vi.fn(async (f: string) => f) },
      dataUrlToBase64: (s: string) => s,
      AnkiConnectError: class extends Error {},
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
      translateToken: async () => ({ type: 'word', translation: 'anillo' }),
      translateText: async () => ({ ok: true, translatedText: 'Llámame esta noche.' }),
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
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    await createCardFromRequest({
      token: 'ring',
      sentence: 'Give me a ring tonight.',
      kind: 'word',
      lang: 'en',
      deck: 'Kivara QA',
    }, {
      ankiUrl: 'http://127.0.0.1:8765',
      deckName: 'Kivara QA',
      modelName: 'KivaraLingo',
      fieldSources: {},
    } as never, undefined as never);
    const note = (addNote.mock.calls as unknown as Array<[{ fields: Record<string, string> }]>)[0][0];
    expect(note.fields.cloze).toContain('<b>ring</b>');
    expect(note.fields.cloze).not.toContain('{{c1::');
  });
});
