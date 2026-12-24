/**
 * R4A.3: sense-level decision operations live in the background enrichment
 * layer (they need concept-domain cues and context conflict checks). The
 * shared `context-decision.ts` stays pure so content scripts never pull
 * `background/enrichment/sense` into their bundle.
 */
import { conflictsWithContext, detectDomains } from './sense';
import { isStrongDecision } from '../../shared/context-decision';
import type { ContextDecision, ResolvedSense } from '../../shared/types';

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
