import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeFields } from '../../src/background/enrichment/merge';
import { collectContextDomains, buildResolvedSense } from '../../src/background/enrichment/sense';
import type { ContextDecision, LexicalTarget } from '../../src/shared/types';
import type { EnrichmentContext, EnrichmentSource, SourcePartial } from '../../src/background/enrichment/types';
import { buildContextDecision, decisionMatchesTarget, isStrongDecision } from '../../src/shared/context-decision';
import { applyDecisionToSense } from '../../src/background/enrichment/decision-sense';
import { makeLexicalTarget } from '../../src/content/nlp/lexical-target';

const BANK_SENTENCE = 'She went to the bank.';
const bankTarget: LexicalTarget = makeLexicalTarget({
  sentence: BANK_SENTENCE, surface: 'bank', lookupKey: 'bank', lemma: 'bank', lexicalUnit: 'bank',
  start: BANK_SENTENCE.indexOf('bank'), end: BANK_SENTENCE.indexOf('bank') + 4,
})!;

function src(id: string): EnrichmentSource {
  return { id, label: id } as unknown as EnrichmentSource;
}

function mergeBank(nativeHint?: string, nativeHintKind?: EnrichmentContext['nativeHintKind'], decision?: ContextDecision) {
  const partial: SourcePartial = {
    translations: ['banco · orilla · contar con'],
    definitions: ['A financial institution; the land alongside a river or lake; to rely on or depend on.'],
  };
  return mergeFields('bank', [{ source: src('bundled'), partial }], {
    sourceLang: 'en', targetLang: 'es', timeoutMs: 1000,
    sentence: BANK_SENTENCE, nativeHint, nativeHintKind, target: bankTarget,
    ...(decision ? { decision } : {}),
  } as EnrichmentContext);
}

describe('R4A Bloque 5 — cinco escenarios de pista nativa (resolución)', () => {
  it('1) pista humana "Fue al banco." → dominio finance y glosa banco', () => {
    const domains = [...collectContextDomains({ sentence: BANK_SENTENCE, token: 'bank', target: bankTarget, nativeHint: 'Fue al banco.', nativeHintKind: 'native-track' })];
    expect(domains).toContain('finance');
    const r = mergeBank('Fue al banco.', 'native-track');
    expect(r.entry?.translation).toBe('banco');
    expect(r.entry?.bilingual).not.toMatch(/orilla/);
    expect(r.vip.sense?.evidence.some((e) => e.source === 'nativeHint')).toBe(true);
  });

  it('2) pista humana "Fue a la orilla." → dominio water_edge y glosa orilla', () => {
    const domains = [...collectContextDomains({ sentence: BANK_SENTENCE, token: 'bank', target: bankTarget, nativeHint: 'Fue a la orilla.', nativeHintKind: 'native-track' })];
    expect(domains).toContain('water_edge');
    const r = mergeBank('Fue a la orilla.', 'native-track');
    expect(r.entry?.translation).toBe('orilla');
    expect(r.entry?.bilingual).not.toMatch(/banco/);
    expect(r.vip.sense?.evidence.some((e) => e.source === 'nativeHint')).toBe(true);
  });

  it('3) sin pista → sin dominios ni evidencia nativeHint', () => {
    expect([...collectContextDomains({ sentence: BANK_SENTENCE, token: 'bank', target: bankTarget })]).toEqual([]);
    const r = mergeBank();
    expect(r.vip.sense?.evidence.some((e) => e.source === 'nativeHint')).toBe(false);
  });

  it('4) traducción automática NO es evidencia', () => {
    expect([...collectContextDomains({ sentence: BANK_SENTENCE, token: 'bank', target: bankTarget, nativeHint: 'Fue al banco.', nativeHintKind: 'machine-translation' })]).toEqual([]);
    const r = mergeBank('Fue al banco.', 'machine-translation');
    expect(r.vip.sense?.evidence.some((e) => e.source === 'nativeHint')).toBe(false);
    const noHint = mergeBank();
    expect(r.entry?.translation).toBe(noHint.entry?.translation);
    expect(r.entry?.bilingual).toBe(noHint.entry?.bilingual);
  });

  it('5) procedencia desconocida (undefined o unknown) NO se asume humana', () => {
    for (const kind of [undefined, 'unknown'] as const) {
      expect([...collectContextDomains({ sentence: BANK_SENTENCE, token: 'bank', target: bankTarget, nativeHint: 'Fue al banco.', nativeHintKind: kind })]).toEqual([]);
      const r = mergeBank('Fue al banco.', kind);
      expect(r.vip.sense?.evidence.some((e) => e.source === 'nativeHint')).toBe(false);
      const noHint = mergeBank();
      expect(r.entry?.translation).toBe(noHint.entry?.translation);
      expect(r.entry?.bilingual).toBe(noHint.entry?.bilingual);
    }
  });

  it('buildResolvedSense sin nativeHintKind explícito no registra evidencia humana', () => {
    const sense = buildResolvedSense({
      token: 'bank', sentence: BANK_SENTENCE, nativeHint: 'Fue al banco.',
      targetLang: 'es', glosses: ['banco', 'orilla'], definitions: ['A financial institution.'],
      target: bankTarget,
    });
    expect(sense.evidence.some((e) => e.source === 'nativeHint')).toBe(false);
  });
});

describe('R4A Bloque 5 — contrato de decisión contextual hover → guardado', () => {
  const senseHigh = {
    lexicalUnit: 'bank', lemma: 'bank', surface: 'bank', pos: 'noun' as const,
    senseId: 'bank::finance', contextualGloss: 'banco',
    contextualDefinition: 'A financial institution.',
    compatibleTranslations: ['banco'], alternativeTranslations: ['orilla'],
    confidence: 'high' as const,
    evidence: [{ source: 'sentence' as const, signal: 'domain:finance' }],
  };

  it('construye una decisión mínima con target, sentido, glosa, restricciones y procedencia', () => {
    const d = buildContextDecision({
      target: bankTarget, sense: senseHigh, mainGloss: 'banco',
      nativeHint: 'Fue al banco.', nativeHintKind: 'native-track',
    })!;
    expect(d.version).toBe(1);
    expect(d.target).toMatchObject({ surface: 'bank', startOffset: bankTarget.startOffset, endOffset: bankTarget.endOffset });
    expect(d).toMatchObject({
      senseId: 'bank::finance', pos: 'noun', mainGloss: 'banco',
      compatibleTranslations: ['banco'], alternativeTranslations: ['orilla'],
      confidence: 'high', provisional: false,
      nativeHint: { text: 'Fue al banco.', kind: 'native-track' },
    });
    expect(d.provenance).toEqual([{ source: 'sentence', detail: 'domain:finance' }]);
    expect(JSON.stringify(d)).not.toContain('definitions'); // no arrastra payload de proveedor
    expect(decisionMatchesTarget(d, bankTarget, BANK_SENTENCE)).toBe(true);
    expect(decisionMatchesTarget(d, { ...bankTarget, startOffset: 0, endOffset: 4, sentence: BANK_SENTENCE }, BANK_SENTENCE)).toBe(false);
  });

  it('una decisión fuerte no se sustituye por otra acepción incompatible; una provisional sí puede mejorar', () => {
    const fresh = {
      ...senseHigh, senseId: 'bank::water_edge', contextualGloss: 'orilla',
      compatibleTranslations: ['orilla'], alternativeTranslations: ['banco'],
    };
    const strong = buildContextDecision({ target: bankTarget, sense: senseHigh, mainGloss: 'banco' })!;
    expect(isStrongDecision(strong)).toBe(true);
    const kept = applyDecisionToSense(fresh, strong);
    expect(kept.contextualGloss).toBe('banco');
    expect(kept.compatibleTranslations).toContain('banco');
    expect(kept.compatibleTranslations).not.toContain('orilla');
    expect(kept.alternativeTranslations).toContain('orilla');

    const weak = buildContextDecision({
      target: bankTarget,
      sense: { ...senseHigh, confidence: 'medium' }, mainGloss: 'banco',
    })!;
    expect(isStrongDecision(weak)).toBe(false);
    expect(applyDecisionToSense(fresh, weak)).toBe(fresh);

    const explicit = buildContextDecision({
      target: bankTarget,
      sense: { ...senseHigh, confidence: 'low' }, mainGloss: 'banco', userSelected: true,
    })!;
    expect(explicit.userSelected).toBe(true);
    expect(isStrongDecision(explicit)).toBe(true);
    expect(applyDecisionToSense(fresh, explicit).contextualGloss).toBe('banco');
  });

  it('mergeFields aplica la decisión fuerte aunque las fuentes nuevas solo traigan la acepción incompatible', () => {
    const decision = buildContextDecision({ target: bankTarget, sense: senseHigh, mainGloss: 'banco' })!;
    const partial: SourcePartial = {
      translations: ['orilla'],
      definitions: ['The land alongside a river or lake.'],
    };
    const merged = mergeFields('bank', [{ source: src('bundled'), partial }], {
      sourceLang: 'en', targetLang: 'es', timeoutMs: 1000,
      sentence: BANK_SENTENCE, target: bankTarget, decision,
    } as EnrichmentContext);
    expect(merged.entry?.bilingual).toMatch(/banco/);
    expect(merged.entry?.bilingual).not.toMatch(/orilla/);
    expect(merged.vip.sense?.compatibleTranslations).toContain('banco');
  });

  it('la clave de caché distingue ocurrencias de la misma palabra en la misma oración', async () => {
    const mod = await import('../../src/background/enrichment/orchestrator');
    const vip = { enabled: false } as never;
    const sentence = 'He runs a company and runs every morning.';
    const first = makeLexicalTarget({ sentence, surface: 'runs', lookupKey: 'run', lemma: 'run', lexicalUnit: 'run', start: 3, end: 7 })!;
    const second = makeLexicalTarget({ sentence, surface: 'runs', lookupKey: 'run', lemma: 'run', lexicalUnit: 'run', start: 22, end: 26 })!;
    const base = { sourceLang: 'en', targetLang: 'es', sentence, timeoutMs: 1000 } as EnrichmentContext;
    const k1 = mod.makeCacheKey('run', { ...base, target: first } as EnrichmentContext, vip, 'popover');
    const k2 = mod.makeCacheKey('run', { ...base, target: second } as EnrichmentContext, vip, 'popover');
    const legacy = mod.makeCacheKey('run', base, vip, 'popover');
    expect(k1).not.toBe(k2);
    expect(k1).not.toContain('|legacy');
    expect(legacy.endsWith('|legacy')).toBe(true);
    expect(k1.split('|')).toHaveLength(12);
  });
});

// ── Nota final: capture-orchestrator reenvía target/decision/nativeHint y
// escribe la tarjeta con la glosa/definición de la resolución -------------
class FakeAnkiError extends Error {
  constructor(message: string, public readonly code?: string) { super(message); this.name = 'AnkiConnectError'; }
}

function setupCaptureMocks() {
  const addNote = vi.fn(async (..._args: any[]) => 777);
  const runEnrichment = vi.fn(async (token: string, opts: any) => {
    const isHuman = opts?.nativeHintKind === 'native-track' && /orilla/i.test(String(opts?.nativeHint ?? ''));
    return {
      entry: {
        token, type: 'word',
        translation: isHuman ? 'orilla' : 'banco',
        bilingual: isHuman ? 'orilla' : 'banco',
        monolingual: isHuman ? 'The land alongside a river or lake.' : 'A financial institution.',
        phonetic: '/bæŋk/',
      },
      vip: {
        sense: {
          lexicalUnit: 'bank', lemma: 'bank', surface: 'bank', pos: 'noun',
          senseId: isHuman ? 'bank::water_edge' : 'bank::finance',
          contextualGloss: isHuman ? 'orilla' : 'banco',
          contextualDefinition: isHuman ? 'The land alongside a river or lake.' : 'A financial institution.',
          compatibleTranslations: [isHuman ? 'orilla' : 'banco'],
          alternativeTranslations: [isHuman ? 'banco' : 'orilla'],
          confidence: isHuman ? 'high' : 'medium',
          evidence: isHuman ? [{ source: 'nativeHint', signal: 'domain:water_edge' }] : [],
        },
        definitions: [], translations: [], provenance: [],
      },
    };
  });
  vi.doMock('../../src/background/anki-connect', () => ({
    ankiConnect: {
      addNote,
      findNotes: async () => [],
      notesInfo: async () => [],
      storeMediaFile: async (f: string) => f,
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
    translateToken: async (token: string) => ({ token, type: 'word', translation: 'banco' }),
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

const CAPTURE_MAPPING = {
  ankiUrl: 'http://127.0.0.1:8765',
  deckName: 'QA',
  modelName: 'Basic',
  fieldSources: { Front: 'selection', Sentence: 'cue', Meaning: 'bilingual', Definition: 'monolingual', Cloze: 'cloze' },
};

describe('R4A Bloque 5 — nota final conserva target/decisión/pista nativa', () => {
  beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });

  it('con pista humana "Fue a la orilla." la tarjeta guarda orilla/definición de orilla y forwarding completo', async () => {
    const { addNote, runEnrichment } = setupCaptureMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const decision = buildContextDecision({ target: bankTarget, sense: null }) ?? {
      version: 1 as const, target: bankTarget, senseId: 'bank::finance', mainGloss: 'banco',
      compatibleTranslations: ['banco'], alternativeTranslations: ['orilla'], confidence: 'high' as const,
      provenance: [], provisional: false,
    };
    const res = await createCardFromRequest({
      token: 'bank', sentence: BANK_SENTENCE, lang: 'en', deck: 'QA',
      target: bankTarget, decision,
      nativeHint: 'Fue a la orilla.', nativeHintKind: 'native-track',
    } as never, CAPTURE_MAPPING as never, undefined as never);
    expect(res.ok).toBe(true);
    expect(runEnrichment).toHaveBeenCalled();
    const call = runEnrichment.mock.calls[0]![1] as any;
    expect(call).toMatchObject({
      target: bankTarget, nativeHint: 'Fue a la orilla.', nativeHintKind: 'native-track', decision,
    });
    const payload = addNote.mock.calls[0]![0] as any;
    expect(payload.fields.Meaning).toContain('orilla');
    expect(payload.fields.Definition).toMatch(/river|lake/i);
    expect(payload.fields.Cloze).toContain('<b>bank</b>');
  });

  it('con MT "Fue al banco." la pista viaja como machine-translation (no evidencia) y la tarjeta usa banco', async () => {
    const { addNote, runEnrichment } = setupCaptureMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const res = await createCardFromRequest({
      token: 'bank', sentence: BANK_SENTENCE, lang: 'en', deck: 'QA',
      target: bankTarget, nativeHint: 'Fue al banco.', nativeHintKind: 'machine-translation',
    } as never, CAPTURE_MAPPING as never, undefined as never);
    expect(res.ok).toBe(true);
    const call = runEnrichment.mock.calls[0]![1] as any;
    expect(call.nativeHintKind).toBe('machine-translation');
    const payload = addNote.mock.calls[0]![0] as any;
    expect(payload.fields.Meaning).toContain('banco');
    expect(payload.fields.Definition).toMatch(/financial/i);
  });

  it('cloze con target discontinuo guarda verbo y partícula en la misma nota', async () => {
    const { addNote } = setupCaptureMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    const sentence = 'Can you turn it off?';
    const target = makeLexicalTarget({
      sentence, surface: 'turn', lookupKey: 'turn off', lemma: 'turn off', lexicalUnit: 'turn off',
      start: 8, end: 12, spans: [{ start: 8, end: 12 }, { start: 16, end: 19 }],
    })!;
    await createCardFromRequest({
      token: 'turn off', sentence, lang: 'en', deck: 'QA', target,
    } as never, CAPTURE_MAPPING as never, undefined as never);
    const payload = addNote.mock.calls[0]![0] as any;
    expect(payload.fields.Cloze).toBe('Can you <b>turn</b> it <b>off</b>?');
  });
});
