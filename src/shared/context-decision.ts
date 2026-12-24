/**
 * R4A Bloque 5 — contrato mínimo de decisión contextual compartida hover → Anki.
 *
 * No transporta el payload completo de proveedores: solo identidad de la
 * ocurrencia, unidad léxica, sentido, POS, glosa principal, compatibilidades,
 * confianza, procedencia relevante y pista nativa humana (con su procedencia).
 * Distingue preservar la decisión semántica de reutilizar toda la caché.
 */
import { remapTargetToSentence } from './lexical-target';
import type {
  ContextDecision, LexicalTarget, NativeHintKind, ResolvedSense,
} from './types';

function normGloss(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function uniqueGlosses(values: readonly (string | undefined | null)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const text = String(value ?? '').trim();
    if (!text || text === '—') continue;
    const key = normGloss(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

function sameGloss(a: string, b: string): boolean {
  return normGloss(a) === normGloss(b) && normGloss(a) !== '';
}

export interface DecisionInput {
  target?: LexicalTarget;
  sense?: Pick<ResolvedSense, 'senseId' | 'lemma' | 'surface' | 'pos' | 'contextualGloss' | 'contextualDefinition' | 'compatibleTranslations' | 'alternativeTranslations' | 'confidence' | 'evidence'> | null;
  pos?: string;
  mainGloss?: string;
  nativeHint?: string;
  nativeHintKind?: NativeHintKind;
  userSelected?: boolean;
}

export function buildContextDecision(input: DecisionInput): ContextDecision | undefined {
  if (!input.target || !input.sense) return undefined;
  const main = String(input.mainGloss ?? input.sense.contextualGloss ?? '').trim();
  const compatible = uniqueGlosses([main, ...(input.sense.compatibleTranslations ?? [])]);
  const alternatives = uniqueGlosses(input.sense.alternativeTranslations ?? [])
    .filter((g) => !compatible.some((c) => sameGloss(c, g)));
  const confidence = input.sense.confidence ?? 'low';
  const hintText = (input.nativeHint ?? '').trim();
  const decision: ContextDecision = {
    version: 1,
    target: {
      ...input.target,
      ...(input.target.spans ? { spans: input.target.spans.map((s) => ({ ...s })) } : {}),
      ...(input.target.sentence !== undefined ? { sentence: input.target.sentence } : {}),
    },
    senseId: input.sense.senseId ?? null,
    pos: input.sense.pos ?? input.pos,
    ...(main ? { mainGloss: main } : {}),
    compatibleTranslations: compatible,
    alternativeTranslations: alternatives,
    confidence,
    provenance: (input.sense.evidence ?? []).map((e) => ({
      source: e.source,
      ...(e.signal ? { detail: e.signal } : {}),
    })),
    ...(hintText ? { nativeHint: { text: hintText, kind: input.nativeHintKind ?? 'unknown' } } : {}),
    provisional: confidence !== 'high' && !input.userSelected,
    ...(input.userSelected ? { userSelected: true } : {}),
  };
  return decision;
}

export function decisionMatchesTarget(
  decision: ContextDecision | undefined,
  target: LexicalTarget | undefined | null,
  sentence?: string,
): boolean {
  if (!decision || !target) return false;
  if (decision.target.sentence && sentence && decision.target.sentence !== sentence) return false;
  if (target.startOffset !== decision.target.startOffset || target.endOffset !== decision.target.endOffset) return false;
  if (decision.target.surface && target.surface !== decision.target.surface) return false;
  if (decision.target.lookupKey && target.lookupKey.toLowerCase() !== decision.target.lookupKey.toLowerCase()) {
    return false;
  }
  const ds = decision.target.spans;
  const ts = target.spans;
  if (ds || ts) {
    if (!ds || !ts || ds.length !== ts.length) return false;
    for (let i = 0; i < ds.length; i += 1) {
      if (ds[i]!.start !== ts[i]!.start || ds[i]!.end !== ts[i]!.end) return false;
    }
  }
  return true;
}

/** Re-map a decision's target together with the card target (E3). */
export function remapDecisionToSentence(
  decision: ContextDecision | undefined,
  fromSentence: string,
  toSentence: string,
): ContextDecision | undefined {
  if (!decision) return undefined;
  if (fromSentence === toSentence) return decision;
  const remapped = remapTargetToSentence(decision.target, fromSentence, toSentence);
  return remapped ? { ...decision, target: remapped } : undefined;
}

export function isStrongDecision(decision: ContextDecision | undefined): boolean {
  return Boolean(decision && (decision.userSelected || decision.confidence === 'high'));
}
