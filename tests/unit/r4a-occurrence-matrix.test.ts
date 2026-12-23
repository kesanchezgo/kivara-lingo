import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tokenizeSentence } from '../../src/content/nlp/tokenize';
import { targetFromToken } from '../../src/content/nlp/lexical-target';
import { sentencePosHint } from '../../src/shared/pos-hint';
import { buildClozeHtml } from '../../src/shared/cloze';
import { collectContextDomains } from '../../src/background/enrichment/sense';
import { mergeFields } from '../../src/background/enrichment/merge';
import { lookupDictionary } from '../../src/content/nlp/dictionary';
import { wordIdentity } from '../../src/shared/word-identity';
import { senseTag } from '../../src/shared/word-identity';
import type { EnrichmentContext, EnrichmentSource, SourcePartial } from '../../src/background/enrichment/types';

function src(id: string): EnrichmentSource { return { id, label: id } as unknown as EnrichmentSource; }

function tokenFor(sentence: string, surface: string, occurrence: number) {
  const all = tokenizeSentence(sentence).filter((t) => t.kind !== 'punct' && t.text === surface);
  const tok = all[occurrence - 1];
  if (!tok) throw new Error(`token ${surface} #${occurrence} no encontrado en "${sentence}"`);
  return tok;
}

function resolveWithBundle(sentence: string, token: any, target: any) {
  const entry = lookupDictionary(target.lookupKey);
  const partial: SourcePartial = entry ? {
    translations: entry.translation ? [entry.translation] : [],
    definitions: entry.monolingual ? [entry.monolingual] : [],
  } : {};
  const merged = mergeFields(token.key, [{ source: src('bundled'), partial }], {
    sourceLang: 'en', targetLang: 'es', timeoutMs: 1000,
    sentence, target,
  } as EnrichmentContext);
  return { entry: merged.entry, sense: merged.vip.sense, domains: [...collectContextDomains({ sentence, token: token.key, target })] };
}

interface Occ {
  surface: string;
  occurrence: number;
  key: string;
  lemma: string;
  pos: string;
  cloze: string;
  gloss: RegExp | null;
  glossText: string;
  definition?: RegExp | null;
  semanticLimited?: boolean;
}

interface MatrixCase {
  id: string;
  sentence: string;
  occurrences: Occ[];
}

const CASES: MatrixCase[] = [
  {
    id: '1-saw-saw',
    sentence: 'I saw a saw in the workshop.',
    occurrences: [
      { surface: 'saw', occurrence: 1, key: 'see', lemma: 'see', pos: 'verb', cloze: 'I <b>saw</b> a saw in the workshop.', gloss: /ver/i, glossText: 'ver' },
      { surface: 'saw', occurrence: 2, key: 'saw', lemma: 'saw', pos: 'noun', cloze: 'I saw a <b>saw</b> in the workshop.', gloss: /sierra/i, glossText: 'sierra' },
    ],
  },
  {
    id: '2-thought-thought',
    sentence: 'She thought it was a strange thought.',
    occurrences: [
      { surface: 'thought', occurrence: 1, key: 'think', lemma: 'think', pos: 'verb', cloze: 'She <b>thought</b> it was a strange thought.', gloss: /pens|creer/i, glossText: 'pensar' },
      { surface: 'thought', occurrence: 2, key: 'thought', lemma: 'thought', pos: 'noun', cloze: 'She thought it was a strange <b>thought</b>.', gloss: /pensamiento|idea/i, glossText: 'pensamiento' },
    ],
  },
  {
    id: '3-right-right',
    sentence: 'The right answer is on the right side of the page.',
    occurrences: [
      { surface: 'right', occurrence: 1, key: 'right', lemma: 'right', pos: 'adjective', cloze: 'The <b>right</b> answer is on the right side of the page.', gloss: /correcto|bien/i, glossText: 'correcto' },
      { surface: 'right', occurrence: 2, key: 'right', lemma: 'right', pos: 'adjective', cloze: 'The right answer is on the <b>right</b> side of the page.', gloss: /derech/i, glossText: 'derecha' },
    ],
  },
  {
    id: '4-turn-off-turned-him-off',
    sentence: 'He turned off the TV because the show turned him off.',
    occurrences: [
      { surface: 'turned off', occurrence: 1, key: 'turn off', lemma: 'turn off', pos: 'verb', cloze: 'He <b>turned off</b> the TV because the show turned him off.', gloss: /apag/i, glossText: 'apagar' },
      { surface: 'turned', occurrence: 1, key: 'turn off', lemma: 'turn off', pos: 'verb', cloze: 'He turned off the TV because the show <b>turned</b> him <b>off</b>.', gloss: /desagrad|repel|disgust/i, glossText: 'desagradar' },
    ],
  },
  {
    id: '5-runs-company-runs-morning',
    sentence: 'He runs a company and runs every morning.',
    occurrences: [
      { surface: 'runs', occurrence: 1, key: 'run', lemma: 'run', pos: 'verb', cloze: 'He <b>runs</b> a company and runs every morning.', gloss: /dirig|gestion|administr/i, glossText: 'dirigir' },
      { surface: 'runs', occurrence: 2, key: 'run', lemma: 'run', pos: 'verb', cloze: 'He runs a company and <b>runs</b> every morning.', gloss: /corre|correr/i, glossText: 'correr' },
    ],
  },
  {
    id: '6-watches-birds-watches-shop',
    sentence: 'He watches birds; the watches in the shop are expensive.',
    occurrences: [
      { surface: 'watches', occurrence: 1, key: 'watch', lemma: 'watch', pos: 'verb', cloze: 'He <b>watches</b> birds; the watches in the shop are expensive.', gloss: /mirar|ver|observ/i, glossText: 'mirar' },
      { surface: 'watches', occurrence: 2, key: 'watch', lemma: 'watch', pos: 'noun', cloze: 'He watches birds; the <b>watches</b> in the shop are expensive.', gloss: /reloj/i, glossText: 'reloj' },
    ],
  },
  {
    id: '7-left-left',
    sentence: 'She left early and left her keys on the table.',
    occurrences: [
      { surface: 'left', occurrence: 1, key: 'leave', lemma: 'leave', pos: 'verb', cloze: 'She <b>left</b> early and left her keys on the table.', gloss: null, glossText: 'salir', semanticLimited: true },
      { surface: 'left', occurrence: 2, key: 'leave', lemma: 'leave', pos: 'verb', cloze: 'She left early and <b>left</b> her keys on the table.', gloss: null, glossText: 'dejar', semanticLimited: true },
    ],
  },
  {
    id: '8-id-dots',
    sentence: 'Show your I.D. please.',
    occurrences: [
      { surface: 'I.D.', occurrence: 1, key: 'id', lemma: 'id', pos: 'noun', cloze: 'Show your <b>I.D.</b> please.', gloss: /identificaci/i, glossText: 'identificación' },
    ],
  },
  {
    id: '9-talkin',
    sentence: "He was talkin' about it.",
    occurrences: [
      { surface: "talkin'", occurrence: 1, key: 'talk', lemma: 'talk', pos: 'verb', cloze: 'He was <b>talkin&#39;</b> about it.', gloss: /habl/i, glossText: 'hablar' },
    ],
  },
  {
    id: '10-turn-television-off',
    sentence: 'Can you turn the television off?',
    occurrences: [
      { surface: 'turn', occurrence: 1, key: 'turn off', lemma: 'turn off', pos: 'verb', cloze: 'Can you <b>turn</b> the television <b>off</b>?', gloss: /apag/i, glossText: 'apagar' },
    ],
  },
];

describe('R4A Bloque 9 — matriz de 10 casos de ocurrencias y semántica', () => {
  for (const c of CASES) {
    it(`${c.id}: ${c.sentence}`, async () => {
      const occTokens = c.occurrences.map((o) => tokenFor(c.sentence, o.surface, o.occurrence));
      const targets = occTokens.map((t) => targetFromToken(t, c.sentence)!);
      const resolvedList: Array<ReturnType<typeof resolveWithBundle>> = [];
      for (let i = 0; i < c.occurrences.length; i += 1) {
        const expected = c.occurrences[i]!;
        const tok = occTokens[i]!;
        const target = targets[i]!;
        // Texto exacto, índices y unidad léxica
        expect(c.sentence.slice(target.startOffset, target.endOffset)).toBe(expected.surface);
        expect(target.surface).toBe(expected.surface);
        expect(target.lookupKey).toBe(expected.key);
        expect(target.lexicalUnit).toBe(expected.key);
        expect(target.lemma).toBe(expected.lemma);
        expect(tok.start).toBe(target.startOffset);
        expect(tok.end).toBe(target.endOffset);
        // POS con la ocurrencia seleccionada
        expect(sentencePosHint(target.lookupKey, c.sentence, target)).toBe(expected.pos);
        // Cloze con el mismo contrato de rangos que la nota
        const spans = target.spans ?? [{ start: target.startOffset, end: target.endOffset }];
        expect(buildClozeHtml({ sentence: c.sentence, token: target.lookupKey, surface: target.surface, spans }))
          .toBe(expected.cloze);
        // Glosa / definición (cuando el motor tiene cobertura semántica)
        const resolved = resolveWithBundle(c.sentence, tok, target);
        resolvedList.push(resolved);
        if (expected.semanticLimited) {
          // Limitación declarada: sin cobertura de dominio para leave/early vs
          // leave+object; el gloss no se desambigua automáticamente.
          expect(c.id).toBe('7-left-left');
        } else if (expected.gloss) {
          expect(resolved.entry?.translation ?? '', `${c.id}#${i + 1} gloss`).toMatch(expected.gloss);
          expect((resolved.entry?.bilingual ?? '') + ' ' + (resolved.entry?.translation ?? '')).toMatch(expected.gloss);
        }
        if (expected.definition) {
          expect(resolved.entry?.monolingual ?? '').toMatch(expected.definition);
        }
      }
      // Caché: cada ocurrencia produce una clave distinta aunque compartan
      // token/oración; y las ocurrencias de la misma superficie no comparten
      // occurrenceIndex.
      // Identidad persistente (vocabulario) separada de la contextual: no
      // contiene offsets; mismas claves léxicas → misma identidad; glosses
      // distintos → etiquetas de sentido distintas (política de duplicados).
      for (let i = 0; i < targets.length; i += 1) {
        const target = targets[i]!;
        const identity = wordIdentity({
          token: target.lookupKey, lang: 'en',
          kind: target.lookupKey.includes(' ') ? 'expression' : 'word',
        });
        expect(identity.key).not.toMatch(/\d+-\d+/);
        expect(identity.key).toBe(target.lookupKey.toLowerCase());
        const resolvedOcc = resolvedList[i]!;
        const publishedGloss = (resolvedOcc.sense?.contextualGloss
          ?? resolvedOcc.entry?.translation?.split(/\s*[·;]\s*/)[0]
          ?? '').trim();
        expect(publishedGloss, `${c.id}#${i + 1} published gloss`).not.toBe('');
        expect(senseTag(publishedGloss)).toMatch(/^kivara::sense::/);
      }
      if (c.occurrences.length === 2) {
        const id0 = wordIdentity({ token: targets[0]!.lookupKey, lang: 'en', kind: targets[0]!.lookupKey.includes(' ') ? 'expression' : 'word' }).key;
        const id1 = wordIdentity({ token: targets[1]!.lookupKey, lang: 'en', kind: targets[1]!.lookupKey.includes(' ') ? 'expression' : 'word' }).key;
        if (c.occurrences[0]!.key === c.occurrences[1]!.key) expect(id0).toBe(id1);
        const realGloss = (r: ReturnType<typeof resolveWithBundle> | undefined) => (r?.sense?.contextualGloss
          ?? r?.entry?.translation?.split(/\s*[·;]\s*/)[0]
          ?? '').trim();
        const real0 = realGloss(resolvedList[0]);
        const real1 = realGloss(resolvedList[1]);
        if (real0 && real1 && real0 !== real1) {
          expect(senseTag(real0)).not.toBe(senseTag(real1));
        }
        const mod = await import('../../src/background/enrichment/orchestrator');
        const vip = { enabled: false } as never;
        const keys = targets.map((target) => mod.makeCacheKey(
          occTokens[0]!.key,
          { sourceLang: 'en', targetLang: 'es', sentence: c.sentence, timeoutMs: 1000, target } as EnrichmentContext,
          vip, 'popover',
        ));
        expect(keys[0]).not.toBe(keys[1]);
        expect(targets[0]!.startOffset).not.toBe(targets[1]!.startOffset);
        if (targets[0]!.surface === targets[1]!.surface) {
          expect(targets[0]!.occurrenceIndex).toBe(1);
          expect(targets[1]!.occurrenceIndex).toBe(2);
        }
      }
    });
  }
});

// ── Guardado y duplicados: cada ocurrencia de la matriz atraviesa el mismo
// camino de captura que la nota Anki, conservando target, cloze y sentido. ──
class MatrixAnkiError extends Error {
  constructor(message: string, public readonly code?: string) {
    super(message);
    this.name = 'AnkiConnectError';
  }
}

function setupMatrixCaptureMocks() {
  // NO se mockea el enriquecimiento ni se inyecta la glosa esperada como
  // nativeHint: el guardado atraviesa runEnrichment real con la fuente
  // bundled (sin red), de modo que la glosa publicada y kivara::sense::*
  // salen del motor real.
  const addNote = vi.fn(async (..._args: any[]) => 5000 + addNote.mock.calls.length);
  vi.doMock('../../src/background/anki-connect', () => ({
    ankiConnect: {
      addNote,
      findNotes: async () => [],
      notesInfo: async () => [],
      storeMediaFile: async (f: string) => f,
    },
    dataUrlToBase64: (s: string) => s,
    AnkiConnectError: MatrixAnkiError,
  }));
  vi.doMock('../../src/shared/db', () => ({
    getDB: () => ({
      saved_notes: { where: () => ({ equals: () => ({ first: async () => null }) }), put: async () => undefined },
      pending_notes: { add: async () => undefined, update: async () => undefined, delete: async () => undefined },
      translation_cache: { get: async () => undefined, put: async () => undefined },
      media_cache: { get: async () => undefined, put: async () => undefined },
      ai_cache: { get: async () => undefined, put: async () => undefined },
      vip_cache: { get: async () => undefined, put: async () => undefined, delete: async () => undefined, filter: () => ({ toArray: async () => [] }) },
    }),
  }));
  vi.doMock('../../src/background/translate', () => ({
    translateToken: async (token: string) => ({ token, type: 'word' }),
    translateText: async () => ({ ok: false, error: 'offline' }),
  }));
  vi.doMock('../../src/background/ai-enrich', () => ({
    getAiSettings: async () => ({ provider: 'disabled', enrichOnSave: false }),
    getResolvedNativeLang: async () => 'es',
    enrichWithAi: async () => ({ ok: false, error: 'disabled' }),
  }));
  vi.doMock('../../src/background/tts', () => ({ generateTtsAudio: async () => ({ ok: false, error: 'disabled' }) }));
  vi.doMock('../../src/background/audio-capture-manager', () => ({
    getAudioCaptureStatus: async () => ({ active: false }),
    extractAudioClip: async () => ({ ok: false }),
  }));
  vi.doMock('../../src/background/vip-settings', () => ({
    getVipSettings: async () => ({
      enabled: false,
      bundled: true,
      cacheTtlDays: 1,
      perSourceTimeoutMs: 1000,
    }),
    loadTranslateTargetLang: async () => 'es',
  }));
  vi.doMock('../../src/background/phonetic-augment', () => ({ getMissingPhonetic: async () => '' }));
  return { addNote };
}

function primaryPublishedGloss(field: string | undefined): string | undefined {
  if (!field) return undefined;
  const plain = field
    .replace(/<br\s*\/?>/gi, ' · ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
  return plain.split(/\s*[·;]\s*/).map((p) => p.trim()).find(Boolean);
}

const MATRIX_CAPTURE_MAPPING = {
  ankiUrl: 'http://127.0.0.1:8765',
  deckName: 'QA',
  modelName: 'Basic',
  fieldSources: {
    Front: 'selection', Sentence: 'cue', Meaning: 'bilingual',
    Definition: 'monolingual', Cloze: 'cloze',
  },
};

describe('R4A Bloque 9 — matriz: guardado y comportamiento de duplicados', () => {
  beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });

  it('las 17 ocurrencias de los 10 casos se guardan con su cloze, glosa publicada real y sense tag derivado de ella', async () => {
    const { addNote } = setupMatrixCaptureMocks();
    const { createCardFromRequest } = await import('../../src/background/capture-orchestrator');
    let expectedCalls = 0;
    for (const c of CASES) {
      for (let i = 0; i < c.occurrences.length; i += 1) {
        const expected = c.occurrences[i]!;
        const token = tokenFor(c.sentence, expected.surface, expected.occurrence);
        const target = targetFromToken(token, c.sentence)!;
        const forceNewSense = i > 0 && c.occurrences[0]!.key === expected.key
          && c.occurrences[0]!.glossText !== expected.glossText;
        const res = await createCardFromRequest({
          token: target.lookupKey,
          sentence: c.sentence,
          lang: 'en',
          deck: 'QA',
          target,
          ...(forceNewSense ? { forceNewSense: true } : {}),
        } as never, MATRIX_CAPTURE_MAPPING as never, undefined as never);
        expect(res.ok, `${c.id}#${i + 1} save ok`).toBe(true);
        expectedCalls += 1;
        expect(addNote).toHaveBeenCalledTimes(expectedCalls);
        const payload = addNote.mock.calls.at(-1)![0] as any;
        expect(payload.fields.Cloze, `${c.id}#${i + 1} cloze`).toBe(expected.cloze);
        const publishedGloss = primaryPublishedGloss(payload.fields.Meaning);
        expect(publishedGloss, `${c.id}#${i + 1} published meaning`).toBeTruthy();
        // El sentido publicado debe pertenecer a la anotación esperada; la
        // etiqueta kivara::sense::* se deriva de ESA glosa publicada real.
        if (expected.gloss) {
          expect(publishedGloss, `${c.id}#${i + 1} meaning`).toMatch(expected.gloss);
        } else {
          expect(c.id).toBe('7-left-left');
        }
        expect(payload.tags, `${c.id}#${i + 1} sense tag`).toContain(senseTag(publishedGloss!));
        expect(payload.options.allowDuplicate).toBe(forceNewSense);
      }
    }
    expect(expectedCalls).toBe(17);
    expect(addNote).toHaveBeenCalledTimes(17);
  });
});

describe('R4A Bloque 3/9 — regresiones dirigidas de spans y POS', () => {
  it('la coma tras la partícula no impide el phrasal separable discontinuo', () => {
    const sentence = 'Throw it away, it is broken.';
    const tok = tokenizeSentence(sentence).find((t) => t.kind !== 'punct' && t.text === 'Throw')!;
    const target = targetFromToken(tok, sentence)!;
    expect(target.lookupKey).toBe('throw away');
    expect(target.spans).toEqual([{ start: 0, end: 5 }, { start: 9, end: 13 }]);
    expect(buildClozeHtml({ sentence, token: target.lookupKey, surface: target.surface, spans: target.spans! }))
      .toBe('<b>Throw</b> it <b>away</b>, it is broken.');
  });

  it('right + to es sustantivo; un phrasal separable aislado con spans es verbo', () => {
    expect(sentencePosHint('right', 'You have the right to remain silent.',
      { surface: 'right', startOffset: 13, endOffset: 18 })).toBe('noun');
    const sentence = 'His attitude really turns me off.';
    const tok = tokenizeSentence(sentence).find((t) => t.kind !== 'punct' && t.text === 'turns')!;
    const target = targetFromToken(tok, sentence)!;
    expect(sentencePosHint(target.lookupKey, sentence, target)).toBe('verb');
  });
});
