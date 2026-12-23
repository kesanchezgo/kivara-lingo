/**
 * R4A Bloque 1 — metodología de evaluación v4 (versionada aparte).
 *
 * No modifica los corpus originales (v1/R3) ni el evaluador histórico
 * (`r3-modes.probe.ts` sigue intacto). Reglas nuevas:
 *  - offsets/occurrence reales contra la anotación, sin atajos de superficie;
 *  - lema morfológico estricto (sin surface==lemma ni includes parciales);
 *  - lookupKey / lexicalUnit / surface / polarity separados;
 *  - matching por frase con cobertura: un término prohibido contenido dentro de
 *    una frase aceptada no invalida la respuesta ("no puedo" contiene "puedo");
 *  - una traducción con significados incompatibles junto al correcto es
 *    `mixed_incompatible`, no Top-1 correcto;
 *  - definición separada en compatible / contradicha / insuficiente /
 *    paraphrase_pending_review / non_evaluable;
 *  - MWE con negativos: TP/FP/FN/precisión/recall/F1 reales;
 *  - comprobaciones de integridad del corpus (solapamientos, offsets, idioma).
 *
 * NO importa `sense.ts` ni ninguna regla de dominios del resolver: el juicio es
 * independiente del motor evaluado.
 */

export const EVALUATOR_V4_VERSION = 'v4.1-r4a1';

export type Polarity = 'affirmative' | 'negative' | 'unknown';
export type TranslationStatus =
  | 'correct'
  | 'wrong_sense'
  | 'mixed_incompatible'
  | 'missing'
  | 'other_translation';
export type DefinitionStatus =
  | 'compatible'
  | 'contradicted'
  | 'insufficient'
  | 'paraphrase_pending_review'
  | 'non_evaluable';
export type CheckStatus = 'pass' | 'fail' | 'not_evaluable';

export interface V4Case {
  id: string;
  type?: string;
  currentCue: string;
  prevCue?: string;
  nextCue?: string;
  token: string;
  surface: string;
  offsets: { start: number; end: number };
  expectedLemma: string;
  expectedPos?: string | null;
  expressionType?: string;
  resolvedPhrase?: string;
  sense?: string;
  acceptableTranslations: string[];
  incompatibleTranslations: string[];
  expectedDefinitionConcepts: string[];
  incompatibleDefinitionConcepts: string[];
  definitionExpectation?: { acceptable: string; incompatible: string } | null;
  nativeHint?: string;
  expectedCloze?: string;
  ambiguity?: string;
  [key: string]: unknown;
}

export interface V4Span { start: number; end: number }

export interface V4Observation {
  id: string;
  surface?: string;
  startOffset?: number;
  endOffset?: number;
  occurrenceIndex?: number;
  spans?: V4Span[];
  lemma?: string;
  lookupKey?: string;
  lexicalUnit?: string;
  polarity?: Polarity;
  pos?: string;
  senseId?: string | null;
  mainGloss?: string;
  translation?: string;
  definition?: string;
  alternativeTranslations?: string[];
  mweDetected?: boolean;
  clozeSpans?: V4Span[];
  clozeHtml?: string;
  latencyMs?: number;
  abstained?: boolean;
}

export interface V4Overlay {
  version: string;
  cases: Record<string, Partial<V4Case> & { reason?: string }>;
}

export interface V4CaseResult {
  id: string;
  version: string;
  offsets: { status: CheckStatus; expected: V4Span; got?: V4Span; slice?: string };
  occurrence: { status: CheckStatus; expectedIndex: number | null; gotIndex?: number };
  lemma: { status: CheckStatus; expected: string; got?: string };
  identity: {
    expectedLookupKey: string;
    lookupKey?: string;
    lookupKeyStatus: CheckStatus;
    expectedLexicalUnit: string;
    lexicalUnit?: string;
    lexicalUnitStatus: CheckStatus;
    surface?: string;
  };
  pos: { status: CheckStatus; expected: string | null; got?: string };
  polarity: { status: CheckStatus; expected: Polarity; got?: Polarity };
  translation: {
    status: TranslationStatus;
    available: boolean;
    correct: boolean;
    acceptableMatches: number;
    uncoveredIncompatible: number;
    uncoveredAlternatives: number;
  };
  definition: {
    status: DefinitionStatus;
    evaluable: boolean;
    expectedMatches: number;
    uncoveredIncompatible: number;
    text: string;
  };
  jointCorrect: boolean | null;
  strictJoint: boolean;
  glossLeak: boolean;
  mwe: {
    expected: boolean;
    detected: boolean | null;
    unitMatch: boolean | null;
    outcome: 'tp' | 'fp' | 'fn' | 'tn' | null;
  };
  cloze: { status: CheckStatus; spans: V4Span[] };
  clozeExact: CheckStatus;
  abstained: boolean;
  latencyMs: number | null;
}

export interface V4IntegrityIssue {
  id: string;
  detail: string;
  [key: string]: unknown;
}

export interface V4CorpusIntegrity {
  total: number;
  invalidOffsets: V4IntegrityIssue[];
  duplicateIds: string[];
  translationOverlap: Array<{ id: string; acceptable: string; incompatible: string }>;
  definitionConceptOverlap: Array<{ id: string; expected: string; incompatible: string }>;
  nonEnglishDefinitionConceptRows: string[];
  repeatedSurfaceCases: Array<{ id: string; surface: string; count: number; annotatedOccurrenceIndex: number | null }>;
  firstMatchOffsetCases: number;
}

const SPANISH_STOPWORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'a',
  'que', 'para', 'con', 'por', 'sin', 'se', 'su', 'sus', 'lo', 'es', 'son',
  'ser', 'estar', 'persona', 'accion', 'objeto', 'lugar', 'tiempo', 'manera',
  'hacer', 'algo', 'muy', 'no', 'si', 'como', 'cuando', 'donde', 'mas', 'pero',
]);

const NONNEGATIVE_CONTRACTIONS = new Set([
  "let's", "'em", '’em', 'em', 'gonna', 'wanna', 'gotta', 'kinda', 'sorta',
  'outta', "c'mon", 'lemme', 'gimme', "y'all", 'yall', 'coulda', 'shoulda',
  'woulda', "'til", '’til', "'cause", '’cause', "'bout", '’bout', "'round", '’round',
]);

const NEGATIVE_WORDS = new Set([
  'not', 'never', 'no', 'nothing', 'nobody', 'none', 'neither', 'nor', 'cannot',
  'without', 'dunno', "ain't", 'ain’t', "nothin'", 'nothin’', 'hardly', 'barely',
  'scarcely',
]);

function normalize(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeLemma(text: string | undefined | null): string {
  return String(text ?? '')
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function phraseSpans(haystackNorm: string, needle: string): V4Span[] {
  const n = normalize(needle);
  if (!n || !haystackNorm) return [];
  const out: V4Span[] = [];
  let from = 0;
  while (from <= haystackNorm.length - n.length) {
    const at = haystackNorm.indexOf(n, from);
    if (at < 0) break;
    const beforeOk = at === 0 || haystackNorm[at - 1] === ' ';
    const after = at + n.length;
    const afterOk = after === haystackNorm.length || haystackNorm[after] === ' ';
    if (beforeOk && afterOk) out.push({ start: at, end: after });
    from = at + 1;
  }
  return out;
}

function uncovered(spans: V4Span[], allowed: V4Span[]): V4Span[] {
  return spans.filter((s) => !allowed.some((a) => s.start >= a.start && s.end <= a.end));
}

function allSpans(haystack: string, needles: string[]): V4Span[] {
  return needles.flatMap((n) => phraseSpans(haystack, n));
}

function surfaceOccurrences(sentence: string, surface: string): V4Span[] {
  if (!surface) return [];
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(surface)}(?![\\p{L}\\p{N}])`, 'giu');
  const out: V4Span[] = [];
  for (const m of sentence.matchAll(re)) {
    const start = m.index ?? 0;
    out.push({ start, end: start + m[0].length });
  }
  return out;
}

export function annotatedOccurrenceIndex(item: V4Case): number | null {
  const occ = surfaceOccurrences(item.currentCue, item.surface);
  if (!occ.length) return null;
  const idx = occ.findIndex((s) => s.start === item.offsets.start && s.end === item.offsets.end);
  return idx >= 0 ? idx + 1 : null;
}

function offsetAnnotationValid(item: V4Case): boolean {
  const { start, end } = item.offsets ?? { start: -1, end: -1 };
  if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
  if (start < 0 || end <= start || end > item.currentCue.length) return false;
  return item.currentCue.slice(start, end) === item.surface;
}

function looksSpanishConcepts(concepts: string[], acceptables: string[]): boolean {
  const normalizedAcceptables = acceptables.map(normalize).filter(Boolean);
  const accents = /[áéíóúñü¿¡]/i;
  for (const raw of concepts) {
    if (accents.test(raw)) return true;
    const c = normalize(raw);
    if (!c) continue;
    if (c.split(' ').some((w) => SPANISH_STOPWORDS.has(w) && w.length > 1)) return true;
    if (normalizedAcceptables.some((a) => a === c || phraseSpans(a, c).length > 0 || phraseSpans(c, a).length > 0)) {
      return true;
    }
  }
  return false;
}

export function validateCorpusV4(cases: readonly V4Case[]): V4CorpusIntegrity {
  const seen = new Set<string>();
  const duplicateIds: string[] = [];
  const invalidOffsets: V4IntegrityIssue[] = [];
  const translationOverlap: V4CorpusIntegrity['translationOverlap'] = [];
  const definitionConceptOverlap: V4CorpusIntegrity['definitionConceptOverlap'] = [];
  const nonEnglishDefinitionConceptRows: string[] = [];
  const repeatedSurfaceCases: V4CorpusIntegrity['repeatedSurfaceCases'] = [];
  let firstMatchOffsetCases = 0;

  for (const item of cases) {
    if (seen.has(item.id)) duplicateIds.push(item.id);
    seen.add(item.id);
    if (!offsetAnnotationValid(item)) {
      invalidOffsets.push({
        id: item.id,
        detail: `offset ${item.offsets?.start}-${item.offsets?.end} no coincide con surface ${JSON.stringify(item.surface)}`,
      });
    }
    const occ = surfaceOccurrences(item.currentCue, item.surface);
    if (occ.length > 1) {
      repeatedSurfaceCases.push({
        id: item.id,
        surface: item.surface,
        count: occ.length,
        annotatedOccurrenceIndex: annotatedOccurrenceIndex(item),
      });
    }
    if (occ.length > 0 && occ[0]!.start === item.offsets?.start) firstMatchOffsetCases += 1;

    for (const a of item.acceptableTranslations ?? []) {
      for (const n of item.incompatibleTranslations ?? []) {
        const aN = normalize(a);
        const nN = normalize(n);
        if (!aN || !nN) continue;
        if (phraseSpans(aN, nN).length > 0) {
          translationOverlap.push({ id: item.id, acceptable: a, incompatible: n });
        }
      }
    }
    const exp = item.expectedDefinitionConcepts ?? [];
    const inc = item.incompatibleDefinitionConcepts ?? [];
    for (const e of exp) {
      for (const n of inc) {
        const eN = normalize(e);
        const nN = normalize(n);
        if (!eN || !nN) continue;
        if (phraseSpans(eN, nN).length > 0 || phraseSpans(nN, eN).length > 0) {
          definitionConceptOverlap.push({ id: item.id, expected: e, incompatible: n });
        }
      }
    }
    if (exp.length > 0 && looksSpanishConcepts(exp, item.acceptableTranslations ?? [])) {
      nonEnglishDefinitionConceptRows.push(item.id);
    }
  }
  return {
    total: cases.length,
    invalidOffsets,
    duplicateIds: [...new Set(duplicateIds)],
    translationOverlap,
    definitionConceptOverlap,
    nonEnglishDefinitionConceptRows,
    repeatedSurfaceCases,
    firstMatchOffsetCases,
  };
}

export function applyV4Overlay(cases: readonly V4Case[], overlay: V4Overlay): V4Case[] {
  return cases.map((c) => {
    const patch = overlay.cases?.[c.id];
    if (!patch) return { ...c, offsets: { ...c.offsets } };
    const { reason: _reason, ...rest } = patch;
    return {
      ...c,
      ...rest,
      offsets: { ...c.offsets },
      acceptableTranslations: [...(rest.acceptableTranslations ?? c.acceptableTranslations ?? [])],
      incompatibleTranslations: [...(rest.incompatibleTranslations ?? c.incompatibleTranslations ?? [])],
      expectedDefinitionConcepts: [...(rest.expectedDefinitionConcepts ?? c.expectedDefinitionConcepts ?? [])],
      incompatibleDefinitionConcepts: [...(rest.incompatibleDefinitionConcepts ?? c.incompatibleDefinitionConcepts ?? [])],
    };
  });
}

export function expectedPolarityOf(item: Pick<V4Case, 'token'>): Polarity {
  const t = normalizeLemma(item.token);
  if (!t) return 'unknown';
  if (t.includes("n't") || t.includes('n’t')) return 'negative';
  if (NEGATIVE_WORDS.has(t)) return 'negative';
  if (t.split(' ').some((w) => NEGATIVE_WORDS.has(w))) return 'negative';
  if (NONNEGATIVE_CONTRACTIONS.has(t)) return 'affirmative';
  return 'unknown';
}

export function expectedMweOf(item: Pick<V4Case, 'expressionType'>): boolean {
  return ['phrasal', 'separable-phrasal', 'idiom'].includes(String(item.expressionType ?? ''));
}

export function evaluateCaseV4(item: V4Case, obs: V4Observation): V4CaseResult {
  // Offsets
  const annotationOk = offsetAnnotationValid(item);
  const hasOffsets = Number.isInteger(obs.startOffset) && Number.isInteger(obs.endOffset);
  let offsetsStatus: CheckStatus = 'not_evaluable';
  if (annotationOk && hasOffsets) {
    const start = obs.startOffset as number;
    const end = obs.endOffset as number;
    const slice = item.currentCue.slice(start, end);
    const boundOk = start >= 0 && end > start && end <= item.currentCue.length;
    const surfaceOk = !obs.surface || normalize(obs.surface) === normalize(item.surface);
    offsetsStatus = boundOk && start === item.offsets.start && end === item.offsets.end
      && slice === item.surface && surfaceOk ? 'pass' : 'fail';
  }
  const expectedIndex = annotatedOccurrenceIndex(item);
  let occurrenceStatus: CheckStatus = 'not_evaluable';
  if (offsetsStatus === 'pass' && (obs.occurrenceIndex === undefined || obs.occurrenceIndex === expectedIndex)) {
    occurrenceStatus = 'pass';
  } else if (offsetsStatus === 'fail') {
    occurrenceStatus = 'fail';
  } else if (offsetsStatus === 'pass' && obs.occurrenceIndex !== undefined && obs.occurrenceIndex !== expectedIndex) {
    occurrenceStatus = 'fail';
  } else if (offsetsStatus === 'not_evaluable' && obs.occurrenceIndex !== undefined && expectedIndex !== null) {
    occurrenceStatus = obs.occurrenceIndex === expectedIndex ? 'pass' : 'fail';
  }

  // Lemma / identity (estricto: nunca surface==lemma)
  const gotLemmaRaw = obs.lemma;
  let lemmaStatus: CheckStatus = 'not_evaluable';
  if (gotLemmaRaw !== undefined) {
    lemmaStatus = gotLemmaRaw.trim() !== '' &&
      normalizeLemma(gotLemmaRaw) === normalizeLemma(item.expectedLemma) ? 'pass' : 'fail';
  }
  const expectedLookupKey = item.resolvedPhrase ?? item.expectedLemma;
  const expectedLexicalUnit = item.resolvedPhrase ?? item.expectedLemma;
  const lookupStatus: CheckStatus = obs.lookupKey === undefined ? 'not_evaluable'
    : normalizeLemma(obs.lookupKey) === normalizeLemma(expectedLookupKey) ? 'pass' : 'fail';
  const lexicalStatus: CheckStatus = obs.lexicalUnit === undefined ? 'not_evaluable'
    : normalizeLemma(obs.lexicalUnit) === normalizeLemma(expectedLexicalUnit) ? 'pass' : 'fail';

  // POS
  const expectedPos = item.expectedPos ? normalizeLemma(item.expectedPos) : null;
  let posStatus: CheckStatus = 'not_evaluable';
  if (expectedPos !== null && obs.pos !== undefined) {
    posStatus = normalizeLemma(obs.pos) === expectedPos ? 'pass' : 'fail';
  }

  // Polaridad
  const expectedPolarity = expectedPolarityOf(item);
  let polarityStatus: CheckStatus = 'not_evaluable';
  if (expectedPolarity !== 'unknown' && obs.polarity !== undefined) {
    polarityStatus = obs.polarity === expectedPolarity ? 'pass' : 'fail';
  }

  // Translation
  const rawTranslation = String(obs.translation ?? '').trim();
  const available = rawTranslation !== '' && rawTranslation !== '—';
  const tNorm = normalize(rawTranslation);
  const acceptableSpans = allSpans(tNorm, item.acceptableTranslations ?? []);
  const forbiddenSpans = allSpans(tNorm, item.incompatibleTranslations ?? []);
  const uncoveredForbidden = uncovered(forbiddenSpans, acceptableSpans);
  const altSpans = allSpans(tNorm, obs.alternativeTranslations ?? []);
  const uncoveredAlt = uncovered(altSpans, acceptableSpans);
  let tStatus: TranslationStatus;
  if (!available || !tNorm) tStatus = 'missing';
  else if (acceptableSpans.length > 0 && uncoveredForbidden.length === 0 && uncoveredAlt.length === 0) tStatus = 'correct';
  else if (uncoveredForbidden.length > 0 || uncoveredAlt.length > 0) {
    tStatus = acceptableSpans.length > 0 ? 'mixed_incompatible' : 'wrong_sense';
  } else tStatus = 'other_translation';

  // Definición
  const concepts = item.expectedDefinitionConcepts ?? [];
  const negativeConcepts = [
    ...(item.incompatibleDefinitionConcepts ?? []),
    ...(item.definitionExpectation?.incompatible ? [item.definitionExpectation.incompatible] : []),
  ];
  const defEvaluable = concepts.length > 0 && !looksSpanishConcepts(concepts, item.acceptableTranslations ?? []);
  const rawDef = String(obs.definition ?? '').trim();
  const defNorm = normalize(rawDef);
  let dStatus: DefinitionStatus;
  let dExpectedMatches = 0;
  let dUncovered = 0;
  if (!defEvaluable) {
    dStatus = 'non_evaluable';
  } else if (!rawDef || defNorm.length < 2) {
    dStatus = 'insufficient';
  } else {
    const eSpans = allSpans(defNorm, concepts);
    const nSpans = allSpans(defNorm, negativeConcepts);
    const unc = uncovered(nSpans, eSpans);
    dExpectedMatches = eSpans.length;
    dUncovered = unc.length;
    if (unc.length > 0) dStatus = 'contradicted';
    else if (eSpans.length > 0) dStatus = 'compatible';
    else dStatus = 'paraphrase_pending_review';
  }
  const tCorrect = tStatus === 'correct';
  const jointCorrect = defEvaluable ? (tCorrect && dStatus === 'compatible') : null;

  // Gloss leak (published bilingual main field vs alternatives)
  let glossLeak = false;
  if (obs.mainGloss && (obs.alternativeTranslations ?? []).length > 0) {
    const gNorm = normalize(obs.mainGloss);
    const gAccept = allSpans(gNorm, item.acceptableTranslations ?? []);
    glossLeak = uncovered(allSpans(gNorm, obs.alternativeTranslations ?? []), gAccept).length > 0;
  }

  // MWE — v4.1: TP ONLY when the detected lexicalUnit/lookupKey equals the
  // expected unit exactly (resolvedPhrase ?? expectedLemma). A stub phrase
  // whose identity points elsewhere is a miss, never a true positive.
  const expectedMwe = expectedMweOf(item);
  const detected = obs.mweDetected === undefined ? null : Boolean(obs.mweDetected);
  const detectedUnit = obs.lexicalUnit ?? obs.lookupKey;
  const unitMatch = detectedUnit === undefined
    ? null
    : normalizeLemma(detectedUnit) === normalizeLemma(expectedLexicalUnit);
  let outcome: 'tp' | 'fp' | 'fn' | 'tn' | null = null;
  if (detected !== null) {
    if (expectedMwe && detected && unitMatch === true) outcome = 'tp';
    else if (expectedMwe && (!detected || unitMatch !== true)) outcome = 'fn';
    else if (!expectedMwe && detected) outcome = 'fp';
    else outcome = 'tn';
  }

  // Cloze spans (structural) and exact HTML (separate metric)
  let clozeStatus: CheckStatus = 'not_evaluable';
  const clozeSpans = (obs.clozeSpans ?? []).filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end));
  if (clozeSpans.length > 0) {
    const inBounds = clozeSpans.every((s) => s.start >= 0 && s.end > s.start && s.end <= item.currentCue.length);
    const coversTarget = clozeSpans.some((s) => s.start <= item.offsets.start && s.end >= item.offsets.end);
    const separableNeedsTwo = item.expressionType !== 'separable-phrasal' || clozeSpans.length >= 2;
    clozeStatus = inBounds && coversTarget && separableNeedsTwo ? 'pass' : 'fail';
  }
  const clozeExact: CheckStatus = item.expectedCloze !== undefined && obs.clozeHtml !== undefined
    ? (obs.clozeHtml === item.expectedCloze ? 'pass' : 'fail')
    : 'not_evaluable';

  // strictJoint: translation + definition + no gloss leak + strict lemma +
  // lexicalUnit + POS/polarity checks where annotated. Not evaluable checks
  // only block when the annotation exists; missing strict observations fail.
  const strictPosOk = expectedPos === null ? true : posStatus === 'pass';
  const strictPolarityOk = expectedPolarity === 'unknown' ? true : polarityStatus === 'pass';
  const strictJoint = tStatus === 'correct'
    && dStatus === 'compatible'
    && !glossLeak
    && lemmaStatus === 'pass'
    && lexicalStatus === 'pass'
    && strictPosOk
    && strictPolarityOk;

  return {
    id: item.id,
    version: EVALUATOR_V4_VERSION,
    offsets: {
      status: offsetsStatus,
      expected: { ...item.offsets },
      ...(hasOffsets ? { got: { start: obs.startOffset as number, end: obs.endOffset as number } } : {}),
      ...(hasOffsets ? { slice: item.currentCue.slice(obs.startOffset as number, obs.endOffset as number) } : {}),
    },
    occurrence: {
      status: occurrenceStatus,
      expectedIndex,
      ...(obs.occurrenceIndex !== undefined ? { gotIndex: obs.occurrenceIndex } : {}),
    },
    lemma: {
      status: lemmaStatus,
      expected: item.expectedLemma,
      ...(gotLemmaRaw !== undefined ? { got: gotLemmaRaw } : {}),
    },
    identity: {
      expectedLookupKey,
      ...(obs.lookupKey !== undefined ? { lookupKey: obs.lookupKey } : {}),
      lookupKeyStatus: lookupStatus,
      expectedLexicalUnit,
      ...(obs.lexicalUnit !== undefined ? { lexicalUnit: obs.lexicalUnit } : {}),
      lexicalUnitStatus: lexicalStatus,
      ...(obs.surface !== undefined ? { surface: obs.surface } : {}),
    },
    pos: {
      status: posStatus,
      expected: expectedPos,
      ...(obs.pos !== undefined ? { got: obs.pos } : {}),
    },
    polarity: {
      status: polarityStatus,
      expected: expectedPolarity,
      ...(obs.polarity !== undefined ? { got: obs.polarity } : {}),
    },
    translation: {
      status: tStatus,
      available,
      correct: tCorrect,
      acceptableMatches: acceptableSpans.length,
      uncoveredIncompatible: uncoveredForbidden.length,
      uncoveredAlternatives: uncoveredAlt.length,
    },
    definition: {
      status: dStatus,
      evaluable: defEvaluable,
      expectedMatches: dExpectedMatches,
      uncoveredIncompatible: dUncovered,
      text: rawDef,
    },
    jointCorrect,
    strictJoint,
    glossLeak,
    mwe: { expected: expectedMwe, detected, unitMatch, outcome },
    cloze: { status: clozeStatus, spans: clozeSpans },
    clozeExact,
    abstained: Boolean(obs.abstained),
    latencyMs: obs.latencyMs ?? null,
  };
}

export interface V4Summary {
  version: string;
  total: number;
  translation: {
    evaluable: number;
    available: number;
    correct: number;
    missing: number;
    wrongSense: number;
    mixedIncompatible: number;
    otherTranslation: number;
  };
  definition: {
    evaluable: number;
    compatible: number;
    contradicted: number;
    insufficient: number;
    paraphrasePendingReview: number;
    nonEvaluable: number;
  };
  jointCorrect: number;
  jointEvaluable: number;
  strictJoint: number;
  strictJointTotal: number;
  strictJointRate: number;
  glossLeak: number;
  glossLeakEvaluated: number;
  coverage: { available: number; total: number; ratio: number };
  clozeExact: { evaluable: number; exact: number; ratio: number | null };
  informationMissing: number;
  abstention: number;
  semanticContradiction: number;
  pendingReview: number;
  structural: {
    offsetsEvaluable: number; offsetsPass: number;
    occurrenceEvaluable: number; occurrencePass: number;
    lemmaEvaluable: number; lemmaPass: number;
    lookupKeyEvaluable: number; lookupKeyPass: number;
    lexicalUnitEvaluable: number; lexicalUnitPass: number;
    posEvaluable: number; posPass: number;
    polarityEvaluable: number; polarityPass: number;
    clozeEvaluable: number; clozePass: number;
  };
  mwe: {
    evaluated: number; tp: number; fp: number; fn: number; tn: number;
    precision: number | null; recall: number | null; f1: number | null;
  };
}

function ratio3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function summarizeV4(results: readonly V4CaseResult[]): V4Summary {
  const translation = { evaluable: results.length, available: 0, correct: 0, missing: 0, wrongSense: 0, mixedIncompatible: 0, otherTranslation: 0 };
  const definition = { evaluable: 0, compatible: 0, contradicted: 0, insufficient: 0, paraphrasePendingReview: 0, nonEvaluable: 0 };
  const structural = {
    offsetsEvaluable: 0, offsetsPass: 0,
    occurrenceEvaluable: 0, occurrencePass: 0,
    lemmaEvaluable: 0, lemmaPass: 0,
    lookupKeyEvaluable: 0, lookupKeyPass: 0,
    lexicalUnitEvaluable: 0, lexicalUnitPass: 0,
    posEvaluable: 0, posPass: 0,
    polarityEvaluable: 0, polarityPass: 0,
    clozeEvaluable: 0, clozePass: 0,
  };
  let jointCorrect = 0; let jointEvaluable = 0;
  let strictJoint = 0; let glossLeak = 0;
  let clozeExactEvaluable = 0; let clozeExactExact = 0;
  let informationMissing = 0; let abstention = 0; let semanticContradiction = 0; let pendingReview = 0;
  const mwe = { evaluated: 0, tp: 0, fp: 0, fn: 0, tn: 0 };
  const bumpCheck = (key: 'offsets' | 'occurrence' | 'lemma' | 'lookupKey' | 'lexicalUnit' | 'pos' | 'polarity' | 'cloze', status: CheckStatus) => {
    if (status === 'not_evaluable') return;
    (structural as any)[`${key}Evaluable`] += 1;
    if (status === 'pass') (structural as any)[`${key}Pass`] += 1;
  };
  for (const r of results) {
    if (r.translation.available) translation.available += 1;
    else translation.missing += 1;
    if (r.translation.status === 'correct') translation.correct += 1;
    else if (r.translation.status === 'wrong_sense') translation.wrongSense += 1;
    else if (r.translation.status === 'mixed_incompatible') translation.mixedIncompatible += 1;
    else if (r.translation.status === 'other_translation') translation.otherTranslation += 1;

    if (r.definition.evaluable) {
      definition.evaluable += 1;
      if (r.definition.status === 'compatible') definition.compatible += 1;
      else if (r.definition.status === 'contradicted') definition.contradicted += 1;
      else if (r.definition.status === 'insufficient') definition.insufficient += 1;
      else if (r.definition.status === 'paraphrase_pending_review') definition.paraphrasePendingReview += 1;
    } else definition.nonEvaluable += 1;

    if (r.jointCorrect !== null) {
      jointEvaluable += 1;
      if (r.jointCorrect) jointCorrect += 1;
    }
    if (r.strictJoint) strictJoint += 1;
    if (r.glossLeak) glossLeak += 1;
    if (r.clozeExact !== 'not_evaluable') {
      clozeExactEvaluable += 1;
      if (r.clozeExact === 'pass') clozeExactExact += 1;
    }
    if (r.translation.status === 'missing') informationMissing += 1;
    if (r.abstained) abstention += 1;
    if (r.definition.status === 'contradicted' || r.translation.status === 'wrong_sense' || r.translation.status === 'mixed_incompatible') {
      semanticContradiction += 1;
    }
    if (r.definition.status === 'paraphrase_pending_review') pendingReview += 1;

    bumpCheck('offsets', r.offsets.status);
    bumpCheck('occurrence', r.occurrence.status);
    bumpCheck('lemma', r.lemma.status);
    bumpCheck('lookupKey', r.identity.lookupKeyStatus);
    bumpCheck('lexicalUnit', r.identity.lexicalUnitStatus);
    bumpCheck('pos', r.pos.status);
    bumpCheck('polarity', r.polarity.status);
    bumpCheck('cloze', r.cloze.status);

    if (r.mwe.outcome) {
      mwe.evaluated += 1;
      mwe[r.mwe.outcome] += 1;
    }
  }
  const precision = mwe.tp + mwe.fp > 0 ? ratio3(mwe.tp / (mwe.tp + mwe.fp)) : null;
  const recall = mwe.tp + mwe.fn > 0 ? ratio3(mwe.tp / (mwe.tp + mwe.fn)) : null;
  const f1 = precision !== null && recall !== null && precision + recall > 0
    ? ratio3((2 * precision * recall) / (precision + recall)) : null;
  return {
    version: EVALUATOR_V4_VERSION,
    total: results.length,
    translation,
    definition,
    jointCorrect,
    jointEvaluable,
    strictJoint,
    strictJointTotal: results.length,
    strictJointRate: results.length ? ratio3(strictJoint / results.length) : 0,
    glossLeak,
    glossLeakEvaluated: results.length,
    coverage: {
      available: translation.available,
      total: results.length,
      ratio: results.length ? ratio3(translation.available / results.length) : 0,
    },
    clozeExact: {
      evaluable: clozeExactEvaluable,
      exact: clozeExactExact,
      ratio: clozeExactEvaluable > 0 ? ratio3(clozeExactExact / clozeExactEvaluable) : null,
    },
    informationMissing,
    abstention,
    semanticContradiction,
    pendingReview,
    structural,
    mwe: { ...mwe, precision, recall, f1 },
  };
}
