import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EVALUATOR_V4_VERSION,
  annotatedOccurrenceIndex,
  applyV4Overlay,
  evaluateCaseV4,
  summarizeV4,
  validateCorpusV4,
  type V4Case,
  type V4Observation,
  type V4Overlay,
} from '../helpers/evaluator-v4';

function makeCase(over: Partial<V4Case> = {}): V4Case {
  return {
    id: 'case-1', type: 'word', currentCue: 'She said hi.', token: 'hi', surface: 'hi',
    offsets: { start: 9, end: 11 }, expectedLemma: 'hi', expectedPos: 'noun',
    expressionType: 'word', acceptableTranslations: ['hola'], incompatibleTranslations: ['adiós'],
    expectedDefinitionConcepts: ['greeting', 'hello'], incompatibleDefinitionConcepts: ['goodbye'],
    expectedCloze: 'She said <b>hi</b>.', ...over,
  } as V4Case;
}

function loadCorpus(file: string): V4Case[] {
  return (JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../tests/golden', file), 'utf8')) as { cases: V4Case[] }).cases;
}

describe('R4A Bloque 1 — evaluador v4 versionado', () => {
  it('está versionado por separado sin tocar los corpus originales', () => {
    expect(EVALUATOR_V4_VERSION).toMatch(/^v4\.1/);
  });

  it('detecta contradicciones reales en los corpus sin modificar sus JSON', () => {
    const v1 = validateCorpusV4(loadCorpus('subtitles-corpus.json'));
    const r3 = validateCorpusV4(loadCorpus('independent-corpus-r3.json'));
    const v1OverlapIds = new Set(v1.translationOverlap.map((x) => x.id));
    expect(v1OverlapIds.has('idiom-11-hit-the-nail-on-the-head')).toBe(true);
    expect(v1OverlapIds.has('idiom-16-break-the-ice')).toBe(true);
    expect(v1.nonEnglishDefinitionConceptRows.length).toBe(135);
    expect(v1.invalidOffsets).toEqual([]);
    expect(r3.invalidOffsets).toEqual([]);
    expect(r3.definitionConceptOverlap.length).toBeGreaterThan(0);
    expect(r3.repeatedSurfaceCases.length).toBeGreaterThanOrEqual(10);
    expect(r3.firstMatchOffsetCases).toBe(119);
  });

  it('valida startOffset/endOffset reales y la identidad de ocurrencia', () => {
    const c = makeCase({
      id: 'rep', currentCue: 'I said hi, then she said hi.', token: 'hi', surface: 'hi',
      offsets: { start: 25, end: 27 },
    });
    expect(annotatedOccurrenceIndex(c)).toBe(2);
    const good: V4Observation = { id: c.id, surface: 'hi', startOffset: 25, endOffset: 27 };
    const rGood = evaluateCaseV4(c, good);
    expect(rGood.offsets.status).toBe('pass');
    expect(rGood.occurrence.status).toBe('pass');
    const first: V4Observation = { id: c.id, surface: 'hi', startOffset: 9, endOffset: 11 };
    expect(evaluateCaseV4(c, first).offsets.status).toBe('fail');
    const missing: V4Observation = { id: c.id, surface: 'hi' };
    expect(evaluateCaseV4(c, missing).offsets.status).toBe('not_evaluable');
    const badIdx: V4Observation = { id: c.id, surface: 'hi', occurrenceIndex: 1 };
    expect(evaluateCaseV4(c, badIdx).occurrence.status).toBe('fail');
  });

  it('lematización estricta: no usa surface==lemma ni includes parciales', () => {
    const c = makeCase({
      id: 'elision', currentCue: "Wait 'til tomorrow.", token: "'til", surface: "'til",
      offsets: { start: 5, end: 9 }, expectedLemma: 'until', expressionType: 'elision',
    });
    expect(evaluateCaseV4(c, { id: c.id, lemma: 'til', surface: "'til" }).lemma.status).toBe('fail');
    expect(evaluateCaseV4(c, { id: c.id, lemma: '', surface: "'til" }).lemma.status).toBe('fail');
    expect(evaluateCaseV4(c, { id: c.id, lemma: 'until', surface: "'til" }).lemma.status).toBe('pass');
    const r = evaluateCaseV4(c, {
      id: c.id, lemma: 'until', surface: "'til", lookupKey: 'until', lexicalUnit: 'until',
    });
    expect(r.lemma.status).toBe('pass');
    expect(r.identity.lookupKey).toBe('until');
    expect(r.identity.lexicalUnit).toBe('until');
  });

  it('traducción: respeta frases aceptadas que contienen términos prohibidos y detecta mezclas', () => {
    const neg = makeCase({
      id: 'no-puedo', currentCue: "I can't hear you.", token: "can't", surface: "can't",
      offsets: { start: 2, end: 7 }, expectedLemma: "can't", acceptableTranslations: ['no puedo', 'no'],
      incompatibleTranslations: ['puedo'],
    });
    expect(evaluateCaseV4(neg, { id: neg.id, translation: 'no puedo' }).translation.status).toBe('correct');
    expect(evaluateCaseV4(neg, { id: neg.id, translation: 'puedo' }).translation.status).toBe('wrong_sense');
    expect(evaluateCaseV4(neg, { id: neg.id, translation: 'no puedo · puedo' }).translation.status).toBe('mixed_incompatible');
    const ice = makeCase({
      id: 'ice', currentCue: 'He told a joke to break the ice.', token: 'break the ice', surface: 'break the ice',
      offsets: { start: 18, end: 31 }, expectedLemma: 'break the ice', expressionType: 'idiom',
      acceptableTranslations: ['romper el hielo'], incompatibleTranslations: ['hielo'],
    });
    expect(evaluateCaseV4(ice, { id: ice.id, translation: 'romper el hielo' }).translation.status).toBe('correct');
    expect(evaluateCaseV4(ice, { id: ice.id, translation: 'hielo' }).translation.status).toBe('wrong_sense');
    const mixAlt = makeCase({
      id: 'ring', acceptableTranslations: ['llamada'], incompatibleTranslations: [],
      expectedDefinitionConcepts: ['phone'], incompatibleDefinitionConcepts: [],
    });
    const rMix = evaluateCaseV4(mixAlt, {
      id: mixAlt.id, translation: 'llamada · anillo', alternativeTranslations: ['anillo'],
    });
    expect(rMix.translation.status).toBe('mixed_incompatible');
    expect(rMix.translation.correct).toBe(false);
    expect(evaluateCaseV4(mixAlt, { id: mixAlt.id, translation: '—' }).translation.status).toBe('missing');
  });

  it('clasifica definición: compatible, contradicha, paráfrasis pendiente, insuficiente y no evaluable', () => {
    const c = makeCase({
      id: 'def', expectedDefinitionConcepts: ['mention', 'raise a point'],
      incompatibleDefinitionConcepts: ['child', 'children', 'rear'],
    });
    expect(evaluateCaseV4(c, { id: c.id, definition: 'To mention something.' }).definition.status).toBe('compatible');
    expect(evaluateCaseV4(c, { id: c.id, definition: 'To raise children.' }).definition.status).toBe('contradicted');
    expect(evaluateCaseV4(c, { id: c.id, definition: 'To discuss something.' }).definition.status).toBe('paraphrase_pending_review');
    expect(evaluateCaseV4(c, { id: c.id, definition: '' }).definition.status).toBe('insufficient');
    expect(evaluateCaseV4(c, { id: c.id, definition: '   ...' }).definition.status).toBe('insufficient');
    const spa = makeCase({ id: 'spa', acceptableTranslations: ['apagar'], expectedDefinitionConcepts: ['apagar'], incompatibleDefinitionConcepts: [] });
    expect(evaluateCaseV4(spa, { id: spa.id, definition: 'To switch off a device.' }).definition.status).toBe('non_evaluable');
    const covered = makeCase({
      id: 'kind', expectedDefinitionConcepts: ['kind of'], incompatibleDefinitionConcepts: ['kind'],
    });
    expect(evaluateCaseV4(covered, { id: covered.id, definition: 'A kind of thing.' }).definition.status).toBe('compatible');
  });

  it('aplica el overlay v4 de anotaciones sin mutar el corpus original', () => {
    const v1 = loadCorpus('subtitles-corpus.json');
    const overlay = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../tests/golden/r4a-v4-annotations.json'), 'utf8')) as V4Overlay;
    const patched = applyV4Overlay(v1, overlay);
    expect(v1.find((c) => c.id === 'phrasal-12-break-down')!.incompatibleDefinitionConcepts).toEqual([]);
    const byId = new Map(patched.map((c) => [c.id, c]));
    const bd = byId.get('phrasal-12-break-down')!;
    expect(evaluateCaseV4(bd, { id: bd.id, definition: 'To demolish a building.' }).definition.status).toBe('contradicted');
    expect(evaluateCaseV4(bd, { id: bd.id, definition: 'To stop working.' }).definition.status).toBe('compatible');
    const bu = byId.get('phrasal-13-bring-up')!;
    expect(evaluateCaseV4(bu, { id: bu.id, definition: 'To raise children.' }).definition.status).toBe('contradicted');
    expect(evaluateCaseV4(bu, { id: bu.id, definition: 'To mention an interesting point.' }).definition.status).toBe('compatible');
    const co = byId.get('phrasal-15-check-out')!;
    expect(evaluateCaseV4(co, { id: co.id, definition: 'To leave a hotel.' }).definition.status).toBe('contradicted');
    expect(evaluateCaseV4(co, { id: co.id, definition: 'To examine or try a restaurant.' }).definition.status).toBe('compatible');
    const se = byId.get('separable-19-bring-up')!;
    expect(evaluateCaseV4(se, { id: se.id, definition: 'To raise children.' }).definition.status).toBe('contradicted');
    expect(evaluateCaseV4(se, { id: se.id, definition: 'To mention something at a meeting.' }).definition.status).toBe('compatible');
  });

  it('MWE real: TP/FP/FN/precisión/recall/F1 con negativos; resumen separa categorías', () => {
    const mwePos = makeCase({ id: 'm1', expressionType: 'phrasal', resolvedPhrase: 'hi', acceptableTranslations: ['buscar'], expectedDefinitionConcepts: ['search'], incompatibleDefinitionConcepts: [] });
    const mweNeg = makeCase({ id: 'm2', expressionType: 'word', acceptableTranslations: ['hola'], expectedDefinitionConcepts: ['greeting'], incompatibleDefinitionConcepts: [] });
    const obs: V4Observation[] = [
      { id: 'm1', mweDetected: true, lexicalUnit: 'hi', lookupKey: 'hi', translation: 'buscar', definition: 'To search for something.', lemma: 'hi', startOffset: 9, endOffset: 11, surface: 'hi' },
      { id: 'm1b', mweDetected: false, lexicalUnit: 'hi', lookupKey: 'hi', translation: 'buscar', definition: 'To search.', lemma: 'hi', startOffset: 9, endOffset: 11, surface: 'hi' },
      { id: 'm2', mweDetected: true, lexicalUnit: 'hi', lookupKey: 'hi', translation: 'hola', definition: 'A greeting.', lemma: 'hi', startOffset: 9, endOffset: 11, surface: 'hi' },
      { id: 'm2b', mweDetected: false, lexicalUnit: 'hi', lookupKey: 'hi', translation: 'hola', definition: 'A greeting.', lemma: 'hi', startOffset: 9, endOffset: 11, surface: 'hi' },
    ];
    const cases = [
      mwePos, makeCase({ ...mwePos, id: 'm1b' }), mweNeg, makeCase({ ...mweNeg, id: 'm2b' }),
    ];
    const results = cases.map((c, i) => evaluateCaseV4(c, obs[i]!));
    const sum = summarizeV4(results);
    expect(sum.mwe).toEqual({ tp: 1, fp: 1, fn: 1, tn: 1, precision: 0.5, recall: 0.5, f1: 0.5, evaluated: 4 });
    expect(sum.translation.available).toBe(4);
    expect(sum.translation.correct).toBe(4);
    expect(sum.jointCorrect).toBe(4);
    expect(sum.pendingReview).toBeGreaterThanOrEqual(0);
  });

  it('v4.1: MWE exacto por lexicalUnit/lookupKey, strictJoint, glossLeak y clozeExact separado', () => {
    const item = makeCase({
      id: 'strict', currentCue: 'Can you turn it off?', token: 'turn off', surface: 'turn',
      offsets: { start: 8, end: 12 }, expectedLemma: 'turn off', resolvedPhrase: 'turn off',
      expectedPos: 'verb', expressionType: 'separable-phrasal',
      acceptableTranslations: ['apagar'], incompatibleTranslations: ['convertir'],
      expectedDefinitionConcepts: ['switch off'], incompatibleDefinitionConcepts: ['axis'],
      expectedCloze: 'Can you <b>turn</b> it <b>off</b>?',
    });
    const good: V4Observation = {
      id: 'strict', surface: 'turn', startOffset: 8, endOffset: 12, occurrenceIndex: 1,
      lemma: 'turn off', lexicalUnit: 'turn off', lookupKey: 'turn off', pos: 'verb',
      polarity: 'affirmative', translation: 'apagar', definition: 'To switch off a device.',
      mainGloss: 'apagar', alternativeTranslations: [], mweDetected: true,
      clozeSpans: [{ start: 8, end: 12 }, { start: 16, end: 19 }],
      clozeHtml: 'Can you <b>turn</b> it <b>off</b>?',
    };
    const rGood = evaluateCaseV4(item, good);
    expect(rGood.mwe).toMatchObject({ expected: true, detected: true, unitMatch: true, outcome: 'tp' });
    expect(rGood.strictJoint).toBe(true);
    expect(rGood.cloze.status).toBe('pass');
    expect(rGood.clozeExact).toBe('pass');
    expect(rGood.glossLeak).toBe(false);

    // Detected MWE but wrong lexical unit is NOT tp.
    const wrongUnit = evaluateCaseV4(item, { ...good, lexicalUnit: 'turn', lookupKey: 'turn' });
    expect(wrongUnit.mwe.unitMatch).toBe(false);
    expect(wrongUnit.mwe.outcome).not.toBe('tp');

    // Gloss leak voids strictJoint even if translation/definition pass.
    const leaky = evaluateCaseV4(item, { ...good, mainGloss: 'apagar · convertir', alternativeTranslations: ['convertir'] });
    expect(leaky.glossLeak).toBe(true);
    expect(leaky.strictJoint).toBe(false);
    const sum = summarizeV4([rGood, leaky, wrongUnit]);
    expect(sum.strictJoint).toBe(1);
    expect(sum.glossLeak).toBe(1);
    expect(sum.coverage).toEqual({ available: 3, total: 3, ratio: 1 });
    expect(sum.clozeExact).toMatchObject({ evaluable: 3, exact: 3 });
  });
});
