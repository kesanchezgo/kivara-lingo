/**
 * R4A Bloque 5 — contrato mínimo de decisión contextual compartida hover → Anki.
 *
 * No transporta el payload completo de proveedores: solo identidad de la
 * ocurrencia, unidad léxica, sentido, POS, glosa principal, compatibilidades,
 * confianza, procedencia relevante y pista nativa humana (con su procedencia).
 * Distingue preservar la decisión semántica de reutilizar toda la caché.
 */
import { conflictsWithContext, detectDomains } from '../background/enrichment/sense';
import { remapTargetToSentence } from '../content/nlp/lexical-target';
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

/**
 * Semantic domains a decision commits to: senseId suffix, provenance domain
 * signals, native-track hint and the decision glosses themselves. Used to
 * re-evaluate definitions/bilingual candidates when a strong decision wins.
 */
export function decisionDomains(decision: ContextDecision): Set<string> {
  const domains = new Set<string>();
  if (decision.senseId) {
    const suffix = decision.senseId.split('::')[1] ?? '';
    for (const id of suffix.split('+')) if (id) domains.add(id);
  }
  for (const item of decision.provenance ?? []) {
    if (item.detail?.startsWith('domain:')) domains.add(item.detail.slice('domain:'.length));
  }
  if (decision.nativeHint?.kind === 'native-track') {
    for (const id of detectDomains(decision.nativeHint.text, 'es')) domains.add(id);
    for (const id of detectDomains(decision.nativeHint.text, 'en')) domains.add(id);
  }
  for (const gloss of [decision.mainGloss, ...(decision.compatibleTranslations ?? [])]) {
    if (!gloss) continue;
    for (const id of detectDomains(gloss, 'es')) domains.add(id);
    for (const id of detectDomains(gloss, 'en')) domains.add(id);
  }
  return domains;
}

function conflictsWithDecisionDomains(text: string, lang: 'en' | 'es', domains: Set<string>): boolean {
  return domains.size > 0 && conflictsWithContext(text, lang, domains);
}

/**
 * El guardado puede enriquecer con fuentes nuevas, pero si la decisión del
 * hover es fuerte (alta confianza o elección explícita del usuario) no puede
 * sustituir silenciosamente la acepción por otra incompatible. Las glosas
 * nuevas que no contradicen la decisión se añaden como compatibles.
 */
export function applyDecisionToSense(sense: ResolvedSense, decision: ContextDecision): ResolvedSense {
  if (!isStrongDecision(decision)) return sense;
  const domains = decisionDomains(decision);
  const decisionCompat = uniqueGlosses([
    decision.mainGloss,
    ...(decision.compatibleTranslations ?? []),
  ]);
  const decisionAlt = uniqueGlosses(decision.alternativeTranslations ?? [])
    .filter((g) => !decisionCompat.some((c) => sameGloss(c, g)));
  const freshCompatCandidates = uniqueGlosses(sense.compatibleTranslations ?? []);
  const freshCompat = freshCompatCandidates
    .filter((g) => !decisionAlt.some((a) => sameGloss(a, g)))
    .filter((g) => !decisionCompat.some((c) => sameGloss(c, g)))
    // Zero leaks from another semantic domain into the published main glosses.
    .filter((g) => !conflictsWithDecisionDomains(g, 'es', domains)
      && !conflictsWithDecisionDomains(g, 'en', domains));
  const freshAltRaw = uniqueGlosses(sense.alternativeTranslations ?? []);
  const incompatibleFresh = freshCompatCandidates.filter((g) => !freshCompat.includes(g));
  const freshAlt = uniqueGlosses([...freshAltRaw, ...incompatibleFresh]);
  const compatible = uniqueGlosses([...decisionCompat, ...freshCompat]);
  const alternatives = uniqueGlosses([...decisionAlt, ...freshAlt])
    .filter((g) => !compatible.some((c) => sameGloss(c, g)));
  const main = decision.mainGloss ?? compatible[0] ?? sense.contextualGloss;
  const pos = decision.pos && ['noun', 'verb', 'adjective', 'adverb'].includes(decision.pos)
    ? decision.pos as ResolvedSense['pos']
    : undefined;
  const currentDefinition = sense.contextualDefinition;
  const definitionAllowed = Boolean(currentDefinition)
    && !conflictsWithDecisionDomains(currentDefinition!, 'en', domains);
  return {
    ...sense,
    ...(decision.senseId ? { senseId: decision.senseId } : {}),
    ...(pos ? { pos } : {}),
    ...(main ? { contextualGloss: main } : {}),
    compatibleTranslations: compatible.length > 0 ? compatible : sense.compatibleTranslations,
    alternativeTranslations: alternatives,
    ...(definitionAllowed
      ? { contextualDefinition: currentDefinition }
      : { contextualDefinition: undefined }),
    confidence: decision.confidence ?? sense.confidence,
  };
}
