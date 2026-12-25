/**
 * RED TESTS — round 12 (base main@64f4f70). Five independent points.
 * Read-only source assertions where the contract is structural, real module
 * imports where behavior is at stake. Every test here FAILS on 64f4f70.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const modelSrc = () => readFileSync('src/shared/anki-model.ts', 'utf-8');
const orchSrc = () => readFileSync('src/background/capture-orchestrator.ts', 'utf-8');
const busSrc = () => readFileSync('src/content/platform-adapters/intercepted-bus.ts', 'utf-8');
const indexSrc = () => readFileSync('src/content/index.tsx', 'utf-8');
const netflixSrc = () => readFileSync('src/content/platform-adapters/netflix.ts', 'utf-8');
const popoverSrc = () => readFileSync('src/content/ui/WordPopover.tsx', 'utf-8');

describe('P1 — ONE KivaraLingo card template', () => {
  it('buildKivaraModel emits exactly ONE template named Card 1 with Front/Back', async () => {
    const { buildKivaraModel } = await import('../../src/shared/anki-model');
    const model = buildKivaraModel();
    expect(model.cardTemplates).toHaveLength(1);
    expect(model.cardTemplates[0]?.Name).toBe('Card 1');
    // Back carries its own .kvl-shell with <div id="answer"> for Anki scroll.
    expect(model.cardTemplates[0]?.Back).toContain('id="answer"');
    expect(model.cardTemplates[0]?.Back).toContain('kvl-shell');
  });

  it('KIVARA_MODEL_FIELDS is exported for the automap path', async () => {
    const m = await import('../../src/shared/anki-model');
    expect((m as unknown as { KIVARA_MODEL_FIELDS?: readonly string[] }).KIVARA_MODEL_FIELDS)
      .toEqual([
        'word', 'phonetic', 'sentence', 'cloze', 'translation', 'bilingual',
        'monolingual', 'picture', 'sentence audio', 'word audio', 'source',
        'frequency', 'synonyms', 'antonyms', 'collocations', 'examples',
        'etymology', 'mnemonic', 'nuance',
      ]);
  });
});

describe('P1b — template aligned with CardPreview (bloque 2)', () => {
  it('Front shows word + phonetic + WORD audio (never the sentence audio)', async () => {
    const { buildKivaraModel } = await import('../../src/shared/anki-model');
    const front = buildKivaraModel().cardTemplates[0]?.Front ?? '';
    expect(front).toContain('{{word}}');
    expect(front).toContain('{{#phonetic}}');
    expect(front).toContain('{{#word audio}}');
    expect(front).toContain('{{word audio}}');
    expect(front).not.toContain('sentence audio');
  });

  it('Front wraps the word in .kvl-word so the CSS rule applies', async () => {
    const { buildKivaraModel } = await import('../../src/shared/anki-model');
    const front = buildKivaraModel().cardTemplates[0]?.Front ?? '';
    expect(front).toContain('<div class="kvl-word">{{word}}</div>');
  });

  it('Back order: shell + #answer, header, bilingual, monolingual, picture, context', async () => {
    const { buildKivaraModel } = await import('../../src/shared/anki-model');
    const back = buildKivaraModel().cardTemplates[0]?.Back ?? '';
    const idx = (s: string) => back.indexOf(s);
    // The Back draws its own shell and header; it never repeats {{FrontSide}}
    // (which would duplicate word/IPA and play the word MP3 twice on flip).
    expect(back.startsWith('<div class="kvl-shell">')).toBe(true);
    expect(back).not.toContain('{{FrontSide}}');
    expect(idx('id="answer"')).toBeGreaterThan(-1);
    expect(idx('{{word}}')).toBeGreaterThan(idx('id="answer"'));
    expect(idx('{{#bilingual}}')).toBeGreaterThan(idx('{{word}}'));
    expect(idx('{{#monolingual}}')).toBeGreaterThan(idx('{{#bilingual}}'));
    expect(idx('{{#picture}}')).toBeGreaterThan(idx('{{#monolingual}}'));
    expect(idx('{{sentence}}')).toBeGreaterThan(idx('{{#picture}}'));
    expect(back).toContain('{{sentence audio}}');
    expect(back).toContain('{{translation}}');
  });

  it('picture renders the field verbatim — never a nested <img src="{{picture}}">', async () => {
    const { buildKivaraModel } = await import('../../src/shared/anki-model');
    const model = buildKivaraModel();
    expect(model.cardTemplates[0]?.Back).not.toContain('src="{{picture}}"');
    expect(model.cardTemplates[0]?.Back).toContain('{{#picture}}<div class="kvl-pic">{{picture}}</div>{{/picture}}');
    expect(model.css).toContain('.kvl-pic img');
  });
});

describe('ensureKivaraModel repair (bloque 2 §3)', () => {
  beforeEach(() => vi.resetModules());

  function modelMocks(existingBack: string | null, existingFront = '<div class="kvl-shell"><div class="kvl-word">{{word}}</div></div>') {
    const modelNames = vi.fn(async () => (existingBack == null ? [] : ['KivaraLingo']));
    const modelFieldNames = vi.fn(async () => [
      'word', 'phonetic', 'sentence', 'cloze', 'translation', 'bilingual',
      'monolingual', 'picture', 'sentence audio', 'word audio', 'source',
      'frequency', 'synonyms', 'antonyms', 'collocations', 'examples',
      'etymology', 'mnemonic', 'nuance',
    ]);
    // Real AnkiConnect v6 shape: an OBJECT keyed by template name.
    const modelFieldAdd = vi.fn(async () => null);
    const modelTemplates = vi.fn(async () => (existingBack == null ? {} : { 'Card 1': { Front: existingFront, Back: existingBack } }));
    const updateModelTemplates = vi.fn(async () => null);
    const updateModelStyling = vi.fn(async () => null);
    const createModel = vi.fn(async () => null);
    vi.doMock('../../src/background/anki-connect', () => ({
      ankiConnect: { modelNames, modelFieldNames, modelFieldAdd, modelTemplates, updateModelTemplates, updateModelStyling, createModel },
    }));
    return { modelNames, modelTemplates, updateModelTemplates, updateModelStyling, createModel };
  }

  it('preserves an unknown template carrying an img shape (not an exact official version)', async () => {
    // R4A Bloque 8: ya no se repara por patrón. Esta plantilla sintética no
    // coincide exactamente con ninguna versión oficial conocida, así que se
    // preserva como personalizada; restoreKivaraModel sigue siendo explícito.
    const m = modelMocks('{{FrontSide}}<hr><img src="{{picture}}">');
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('repairs a model installed by the exact double-header build (a8b24eb)', async () => {
    const legacy = (await import('../../src/shared/anki-model-versions'))
      .KNOWN_OFFICIAL_KIVARA_VERSIONS.find((v) => v.id === 'legacy-a8b24eb-double-header')!;
    const m = modelMocks(legacy.back, legacy.front);
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).toHaveBeenCalledTimes(1);
    const written = (m.updateModelTemplates.mock.calls[0] as unknown as [
      string, Record<string, { Front: string; Back: string }>,
    ])[1];
    expect(written['Card 1']?.Back).not.toContain('{{FrontSide}}<hr id="answer">{{word}}');
  });

  it('leaves a healthy installed model untouched', async () => {
    const canonical = (await import('../../src/shared/anki-model')).buildKivaraModel();
    const m = modelMocks(canonical.cardTemplates[0]!.Back);
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.createModel).not.toHaveBeenCalled();
  });
});

describe('P2 — full auto-provision of model + deck in ONE save', () => {
  class FakeAnkiError extends Error {
    constructor(message: string, public readonly code?: string) {
      super(message);
      this.name = 'AnkiConnectError';
    }
  }

  function mocks(opts: { modelError?: boolean; deckError?: boolean; deckMissing?: boolean } = {}) {
    let attempt = 0;
    const addNoteImpl = async () => {
      attempt += 1;
      if (attempt === 1 && opts.modelError) throw new FakeAnkiError('model "KivaraLingo" was not found');
      if ((attempt === 1 && !opts.modelError) || (attempt === 2 && opts.modelError && opts.deckError)) {
        if (opts.deckError || opts.deckMissing) throw new FakeAnkiError('deck "English vocabulary" was not found');
      }
      return 900;
    };
    const addNote = vi.fn(addNoteImpl);
    const createDeck = vi.fn(async () => 1);
    const createModel = vi.fn(async () => null);
    const modelNames = vi.fn(async () => [] as string[]);
    const findNotes = vi.fn(async () => [] as number[]);
    const notesInfo = vi.fn(async () => []);
    const storeMediaFile = vi.fn(async (f: string) => f);
    vi.doMock('../../src/background/anki-connect', () => ({
      ankiConnect: { addNote, createDeck, createModel, modelNames, findNotes, notesInfo, storeMediaFile },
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
      translateToken: async (token: string) => ({ token, type: 'word', translation: 'correr' }),
      translateText: async () => ({ ok: false, error: 'offline' }),
    }));
    vi.doMock('../../src/background/ai-enrich', () => ({
      getAiSettings: async () => ({ provider: 'disabled', enrichOnSave: false }),
      getResolvedNativeLang: async () => 'es',
      enrichWithAi: async () => ({ ok: false, error: 'disabled' }),
    }));
    vi.doMock('../../src/background/enrichment/orchestrator', () => ({ runEnrichment: async () => ({ entry: null }) }));
    vi.doMock('../../src/background/tts', () => ({ generateTtsAudio: async () => ({ ok: false }) }));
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
    return { addNote, createDeck, createModel, modelNames };
  }

  beforeEach(() => vi.resetModules());

  it('empty fieldSources + KivaraLingo automaps the 18 fields; both missing pieces are created in one save', async () => {
    const m = mocks({ modelError: true, deckError: true });
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const res = await createCardFromRequest({
      token: 'run', sentence: 'RUN is hard work', lang: 'en', kind: 'word', deck: 'English vocabulary',
    } as never, {
      ankiUrl: 'http://127.0.0.1:8765', deckName: '', modelName: 'KivaraLingo', fieldSources: {},
    } as never, undefined as never);
    expect(res.ok).toBe(true);
    expect(m.createModel).toHaveBeenCalledTimes(1);
    expect(m.createDeck).toHaveBeenCalledTimes(1);
    expect(m.addNote).toHaveBeenCalledTimes(3);
    const lastCall = m.addNote.mock.calls.at(-1) as unknown as [{ fields: Record<string, string> }] | undefined;
    const fields = lastCall?.[0]?.fields ?? {};
    expect(Object.keys(fields).sort()).toEqual([
      'word', 'phonetic', 'sentence', 'cloze', 'translation', 'bilingual',
      'monolingual', 'picture', 'sentence audio', 'word audio', 'source',
      'frequency', 'synonyms', 'antonyms', 'collocations', 'examples',
      'etymology', 'mnemonic', 'nuance',
    ].sort());
  });

  it('the wizard model button installs KivaraLingo with no free-text name', () => {
    const src = readFileSync('src/onboarding/steps/MappingStep.tsx', 'utf-8');
    // The new-model branch must FIX the name, not let the user type one.
    expect(src).toContain("KIVARA_MODEL_NAME");
    const modelInput = /modelCreateMode\s*\?\s*\(\s*<input/.test(src);
    expect(modelInput).toBe(false);
  });
});

describe('P3 — DASH src vs tgt background flag', () => {
  it('downloadAndPublishDashTrack takes isBackground: src adopts, tgt stays auxiliary', () => {
    const src = busSrc();
    expect(src).toMatch(/async function downloadAndPublishDashTrack\(\n\s*track:[^\n]*\n\s*langKey: string,\n\s*isBackground: boolean,/);
    expect(src).toContain('isBackground ? true : undefined');
    expect(src).toContain('if (!isBackground) lastTrack = tTrack;');
  });
});

describe('P4 — manifest lifecycle across nav vs language change', () => {
  it('lastNetflixManifest is saved BEFORE the language filter', () => {
    const src = busSrc();
    const atSave = src.indexOf('lastNetflixManifest = { tracks, nativeBody, nativeUrl };');
    const atFilter = src.indexOf('if (!targetPrimary || tracksByLang.has(targetPrimary)) return;');
    expect(atSave).toBeGreaterThan(-1);
    expect(atSave).toBeLessThan(atFilter);
  });

  it('clearBus takes keepManifests; language changes keep, navigation clears', () => {
    const bus = busSrc();
    expect(bus).toContain('keepManifests?: boolean');
    const index = indexSrc();
    // Both language-change blocks (source and target) preserve manifests.
    expect((index.match(/clearBus\(\{ keepManifests: true \}\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('the Netflix auto-track watcher ignores auxiliary tracks in hasTrackFor', () => {
    expect(netflixSrc()).toContain('!t.background');
  });
});

describe('P5 — full-bleed button geometry inside the padded body', () => {
  it('the three bottom buttons use the calc width, not w-full', () => {
    const src = popoverSrc();
    expect((src.match(/-mx-4 w-\[calc\(100%\+2rem\)\]/g) ?? []).length).toBe(3);
    expect(src).not.toMatch(/-mx-4 w-full/);
  });
});
