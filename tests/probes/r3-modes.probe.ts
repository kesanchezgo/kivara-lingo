/**
 * Ronda 3 — comparación controlada de modos + evaluación revisada.
 *
 * Conserva intacto `golden-benchmark.probe.ts` (metodología original). Este
 * probe corre el pipeline real de producción con el MISMO resolvedToken que
 * usa el hover (`WordPopover` pasa `lookupToken={tok.key}`), y emite a la vez:
 *  - las fórmulas ORIGINALES (para comparar con los informes previos), y
 *  - las fórmulas REVISADAS (límites de palabra, conceptos de definición en
 *    inglés evaluables, definición ausente separada de definición errónea,
 *    sin llamar "false positive" a una comprobación de lista negra).
 *
 * Modos (`KIVARA_R3_MODE`):
 *   local | bundled | bundled-wordnet | bundled-yomitan |
 *   standard | vip | standard-hint
 *
 * Variables: KIVARA_R3_CORPUS (ruta JSON; por defecto corpus v1),
 * KIVARA_R3_SPLIT=all|dev|eval, KIVARA_R3_OUT (nombre de archivo en
 * docs/reports, sin .json).
 */
// @vitest-environment node
import { describe, it } from 'vitest';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { tokenizeSentence } from '../../src/content/nlp/tokenize';
import { lookupDictionary } from '../../src/content/nlp/dictionary';
import { sentencePosHint } from '../../src/shared/pos-hint';
import { buildClozeHtml } from '../../src/shared/cloze';
import { DEFAULT_VIP } from '../../src/shared/store';

interface GoldenCase {
  id: string;
  split: 'dev' | 'eval';
  type: string;
  provenance?: string;
  prevCue?: string;
  currentCue: string;
  nextCue?: string;
  token: string;
  surface: string;
  offsets?: { start: number; end: number };
  expectedLemma: string;
  expectedPos?: 'noun' | 'verb' | 'adjective' | 'adverb';
  expressionType: string;
  resolvedPhrase?: string;
  acceptableTranslations: string[];
  incompatibleTranslations: string[];
  expectedDefinitionConcepts: string[];
  incompatibleDefinitionConcepts: string[];
  definitionExpectation?: { acceptable: string; incompatible: string };
  nativeHint?: string;
  expectedCloze: string;
  ambiguity?: string;
  missingEvidenceBehavior?: string;
}

const MODE = process.env.KIVARA_R3_MODE ?? 'bundled';
const SPLIT = process.env.KIVARA_R3_SPLIT ?? 'all';
const CORPUS_PATH = process.env.KIVARA_R3_CORPUS ?? 'tests/golden/subtitles-corpus.json';
const OUT_NAME = process.env.KIVARA_R3_OUT ?? `r3-mode-${MODE}-${SPLIT}`;
const ROOT = process.cwd();

const ALL_SOURCE_KEYS = [
  'freeDictionary', 'datamuse', 'wiktionary', 'wiktionaryHtml', 'wiktionaryApi',
  'wiktApi', 'mobyThesaurus', 'thesaurusCom', 'wordHippo', 'theIdioms', 'bundled',
  'wordnet', 'yomitanPacks', 'britannicaDictionary', 'cambridge', 'oxfordLearners',
  'longman', 'collins', 'merriamWebster', 'merriamWebsterThesaurus', 'oxfordCollocations',
  'ozdic', 'pons', 'babla', 'dictCc', 'reverso', 'linguee', 'promtContext',
  'wordReference', 'spanishDict', 'tatoeba', 'cambridgeAudio', 'oxfordAudio',
  'forvo', 'linguaLibre', 'googleTtsFallback', 'unsplash', 'pixabay', 'bingImages',
  'openverse', 'wikimediaCommons', 'duckduckgoImages', 'youglish', 'etymonline',
] as const;

function modeSettings(): { vip: Record<string, unknown>; online: boolean; hint: boolean } {
  const off = Object.fromEntries(ALL_SOURCE_KEYS.map((k) => [k, false]));
  const base = { ...DEFAULT_VIP, enabled: false, ...off } as Record<string, unknown>;
  switch (MODE) {
    case 'bundled':
      return { vip: { ...base, bundled: true }, online: false, hint: false };
    case 'bundled-wordnet':
      return { vip: { ...base, bundled: true, wordnet: true }, online: false, hint: false };
    case 'bundled-yomitan':
      return { vip: { ...base, bundled: true, yomitanPacks: true }, online: false, hint: false };
    case 'standard':
      return { vip: { ...DEFAULT_VIP, enabled: false }, online: true, hint: false };
    case 'standard-hint':
      return { vip: { ...DEFAULT_VIP, enabled: false }, online: true, hint: true };
    case 'vip':
      return { vip: { ...DEFAULT_VIP, enabled: true }, online: true, hint: false };
    case 'full':
      return { vip: { ...DEFAULT_VIP, enabled: true, yomitanPacks: true }, online: true, hint: true };
    case 'local':
      return { vip: base, online: false, hint: false };
    default:
      throw new Error(`unknown KIVARA_R3_MODE=${MODE}`);
  }
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesAnyOriginal(text: string, needles: string[]): boolean {
  const haystack = normalize(text);
  return needles.some((needle) => {
    const n = normalize(needle);
    return n.length > 0 && haystack.includes(n);
  });
}

/** Word-boundary concept match: "see" no longer matches "seem", "near" no
 * longer matches "nearer", "no" no longer matches "nonstandard". */
function matchesAnyWords(text: string, needles: string[]): boolean {
  const hay = ` ${normalize(text)} `;
  if (hay.trim().length === 0) return false;
  return needles.some((needle) => {
    const n = normalize(needle);
    return n.length > 0 && hay.includes(` ${n} `);
  });
}

function findToken(sentence: string, item: GoldenCase) {
  const tokens = tokenizeSentence(sentence);
  const lowerSurface = item.surface.toLowerCase();
  const exact = tokens.find((t) => t.kind !== 'punct' && t.text.toLowerCase() === lowerSurface);
  if (exact) return exact;
  const firstWord = lowerSurface.split(/\s+/)[0]!;
  return tokens.find((t) => t.kind !== 'punct' && t.text.toLowerCase().startsWith(firstWord));
}

const DEFINITION_DONATION_BY_TYPE = new Set([
  'polysemy', 'phrasal', 'separable-phrasal',
]);

describe('r3 controlled modes', () => {
  it('runs one mode over the corpus', async () => {
    const corpus = JSON.parse(readFileSync(resolve(ROOT, CORPUS_PATH), 'utf8')) as {
      _meta: Record<string, unknown>;
      cases: GoldenCase[];
    };
    let cases = corpus.cases.filter((c) => SPLIT === 'all' || c.split === SPLIT);
    const settings = modeSettings();
    if (settings.hint) cases = cases.filter((c) => c.nativeHint);

    let runEnrichment: ((token: string, opts: Record<string, unknown>) => Promise<any>) | null = null;
    if (MODE !== 'local') {
      const orchestrator = await import('../../src/background/enrichment/orchestrator');
      runEnrichment = orchestrator.runEnrichment as unknown as (token: string, opts: Record<string, unknown>) => Promise<any>;
    }

    const orig: Record<string, { n: number; pass: number }> = {};
    const rev: Record<string, { n: number; pass: number }> = {};
    const bump = (b: Record<string, { n: number; pass: number }>, k: string, ok: boolean | null) => {
      if (ok === null) return;
      (b[k] ??= { n: 0, pass: 0 }).n += 1;
      if (ok) b[k].pass += 1;
    };
    const latencies: number[] = [];
    const rows: any[] = [];

    for (const item of cases) {
      const sentence = item.currentCue;
      const token = findToken(sentence, item);
      const resolvedToken = token?.key || item.token;
      const tokenKey = (token?.key ?? '').toLowerCase();
      const tokenLemma = (token?.lemma ?? '').toLowerCase();
      const lemmaTarget = item.expectedLemma.toLowerCase();
      const surfaceLower = item.surface.toLowerCase();
      const gotPos = item.expectedPos ? sentencePosHint(token?.key ?? item.token, sentence) : null;
      const cloze = buildClozeHtml({ token: item.token, sentence, surface: item.surface });
      const localEntryForToken = lookupDictionary(token?.key ?? item.token);

      const lemmaOk = tokenKey === lemmaTarget || tokenLemma === lemmaTarget ||
        surfaceLower === lemmaTarget ||
        (item.type === 'contractions-and-elisions' && (tokenLemma.includes(lemmaTarget) || lemmaTarget.includes(tokenLemma))) ||
        (['phrasal', 'separable-phrasal', 'idiom'].includes(item.expressionType) && (
          tokenKey === (item.resolvedPhrase ?? '').toLowerCase() ||
          tokenKey.split(' ')[0] === lemmaTarget.split(' ')[0]
        ));
      const offsetOk = Boolean(token) && (
        item.surface.includes(' ') || item.expressionType === 'separable-phrasal' ||
        item.surface === token!.text ||
        item.surface.toLowerCase().includes(token!.text.toLowerCase()) ||
        (item.offsets ? sentence.toLowerCase().indexOf(token!.text.toLowerCase()) === item.offsets.start : false)
      );
      const mweOk = ['phrasal', 'separable-phrasal', 'idiom'].includes(item.expressionType)
        ? (token?.kind === 'mwe' || Boolean(token?.key && token.key.includes(' ')) ||
          (item.expressionType === 'separable-phrasal' && (token as any)?.mweKind === 'phrasal'))
        : null;
      const sepOk = item.expressionType === 'separable-phrasal'
        ? ((token as any)?.mweKind === 'phrasal' && tokenKey === (item.resolvedPhrase ?? '').toLowerCase())
        : null;
      const posOk = item.expectedPos ? gotPos === item.expectedPos : null;
      const clozeOk = cloze === item.expectedCloze;
      const hoverOk = Boolean(localEntryForToken) || ['proper-noun', 'abbreviation'].includes(item.expressionType);

      bump(orig, 'tokenization', Boolean(token));
      bump(orig, 'offsets', offsetOk);
      bump(orig, 'lemmatization', lemmaOk);
      bump(orig, 'pos', posOk);
      bump(orig, 'mwe', mweOk);
      bump(orig, 'separablePhrasal', sepOk);
      bump(orig, 'cloze', clozeOk);
      bump(orig, 'hoverConsistency', hoverOk);

      const row: any = {
        id: item.id, split: item.split, type: item.type, expressionType: item.expressionType,
        currentCue: sentence, prevCue: item.prevCue ?? '', nextCue: item.nextCue ?? '',
        token: item.token, surface: item.surface, resolvedToken,
        lexical: {
          found: Boolean(token), text: token?.text ?? null, key: token?.key ?? null,
          lemma: token?.lemma ?? null, kind: token?.kind ?? null,
          mweKind: (token as any)?.mweKind ?? null, gotPos, localEntry: Boolean(localEntryForToken),
        },
        checks: {
          tokenization: Boolean(token), offsets: offsetOk, lemmatization: lemmaOk,
          pos: posOk, mwe: mweOk, separablePhrasal: sepOk, cloze: clozeOk, hoverConsistency: hoverOk,
        },
        expected: {
          acceptableTranslations: item.acceptableTranslations,
          incompatibleTranslations: item.incompatibleTranslations,
          expectedDefinitionConcepts: item.expectedDefinitionConcepts,
          incompatibleDefinitionConcepts: item.incompatibleDefinitionConcepts,
          definitionExpectation: item.definitionExpectation ?? null,
          expectedLemma: item.expectedLemma, expectedPos: item.expectedPos ?? null,
          nativeHint: item.nativeHint ?? null,
        },
        enrichment: null,
        latencyMs: null,
      };

      let translation = '';
      let bilingual = '';
      let monolingual = '';
      let sense: any = null;

      if (MODE === 'local') {
        const started = performance.now();
        const local = lookupDictionary(resolvedToken);
        row.latencyMs = Math.round((performance.now() - started) * 1000) / 1000;
        latencies.push(performance.now() - started);
        translation = local?.translation ?? '';
        bilingual = local?.bilingual ?? '';
        monolingual = local?.monolingual ?? '';
        row.enrichment = {
          translation, bilingual, monolingual,
          synonyms: local?.synonyms ?? [], examples: local?.examples ?? [],
          vip: null, timings: null,
        };
      } else if (runEnrichment) {
        const started = performance.now();
        let enriched: any;
        try {
          enriched = await Promise.race([
            runEnrichment(resolvedToken, {
              sourceLang: 'en', targetLang: 'es', sentence,
              nativeHint: settings.hint ? item.nativeHint : undefined,
              nativeHintKind: 'native-track',
              vip: settings.vip, purpose: 'card', bypassCache: true,
              skipExampleBackfill: !settings.online,
            }),
            new Promise((r) => setTimeout(() => r({ entry: null, __timedOut: true }), 30_000)),
          ]);
        } catch (err) {
          enriched = { entry: null, __error: err instanceof Error ? err.message : String(err) };
        }
        const elapsed = performance.now() - started;
        row.latencyMs = Math.round(elapsed);
        latencies.push(elapsed);
        const entry = enriched.entry;
        translation = entry?.translation ?? '';
        bilingual = entry?.bilingual ?? '';
        monolingual = entry?.monolingual ?? '';
        sense = enriched.vip?.sense ?? null;
        row.enrichment = {
          translation, bilingual, monolingual,
          synonyms: entry?.synonyms ?? [], antonyms: entry?.antonyms ?? [],
          collocations: entry?.collocations ?? [], examples: entry?.examples ?? [],
          vip: enriched.vip ? {
            sense: sense ? {
              lexicalUnit: sense.lexicalUnit ?? null, lemma: sense.lemma, surface: sense.surface,
              pos: sense.pos ?? null, senseId: sense.senseId ?? null,
              contextualGloss: sense.contextualGloss ?? null,
              contextualDefinition: sense.contextualDefinition ?? null,
              compatibleTranslations: sense.compatibleTranslations,
              alternativeTranslations: sense.alternativeTranslations,
              confidence: sense.confidence, evidence: sense.evidence,
            } : null,
            imageUrl: enriched.vip.imageUrl ?? null,
            etymology: enriched.vip.etymology ?? null,
            definitions: enriched.vip.definitions ?? [],
            translations: enriched.vip.translations ?? [],
            provenance: enriched.vip.provenance ?? [],
          } : null,
          successfulSources: enriched.successfulSources ?? [],
          failedSources: enriched.failedSources ?? [],
          timings: enriched.timings ?? null,
          timedOut: Boolean(enriched.__timedOut),
          error: enriched.__error ?? null,
        };
      }

      const hasTranslation = Boolean(translation) && translation !== '—';
      // Original formulas
      bump(orig, 'translationCoverage', hasTranslation);
      const origTop1 = hasTranslation && matchesAnyOriginal(translation, item.acceptableTranslations) &&
        !matchesAnyOriginal(translation, item.incompatibleTranslations);
      bump(orig, 'translationTop1', origTop1);
      const defEvaluable = Boolean(item.definitionExpectation || item.expectedDefinitionConcepts.length > 0);
      let origDef: boolean | null = null;
      if (defEvaluable) {
        origDef = (item.expectedDefinitionConcepts.length === 0 || matchesAnyOriginal(monolingual, item.expectedDefinitionConcepts)) &&
          !matchesAnyOriginal(monolingual, item.incompatibleDefinitionConcepts) &&
          (!item.definitionExpectation || !matchesAnyOriginal(monolingual, [item.definitionExpectation.incompatible]));
        bump(orig, 'definitionCoherence', origDef);
      }
      if (item.incompatibleTranslations.length > 0) {
        bump(orig, 'falsePositives', !matchesAnyOriginal(translation, item.incompatibleTranslations));
      }

      // Revised formulas
      bump(rev, 'tokenization', Boolean(token));
      bump(rev, 'offsets', offsetOk);
      bump(rev, 'lemmatization', lemmaOk);
      bump(rev, 'pos', posOk);
      bump(rev, 'mwe', mweOk);
      bump(rev, 'separablePhrasal', sepOk);
      bump(rev, 'cloze', clozeOk);
      bump(rev, 'hoverConsistency', hoverOk);
      bump(rev, 'translationCoverage', hasTranslation);
      const forbiddenHit = matchesAnyWords(translation, item.incompatibleTranslations);
      const acceptableHit = matchesAnyWords(translation, item.acceptableTranslations);
      const revTop1 = hasTranslation && acceptableHit && !forbiddenHit;
      bump(rev, 'translationTop1', revTop1);
      // Classification counts (no fake F1): accepted / wrong-sense / other / missing
      const cls = !hasTranslation ? 'missing' : forbiddenHit ? 'wrong_sense' : acceptableHit ? 'accepted' : 'other_translation';

      // Revised definition evaluation: only when English concepts are usable.
      // Corpus v1 has Spanish concepts for 135 rows (type not in the three
      // English-concept families unless they carry definitionExpectation);
      // those are reported as non-evaluable instead of scored wrong.
      const isR3Corpus = (item.provenance ?? '').startsWith('synthetic-constructed-r3');
      const englishConcepts = isR3Corpus
        ? item.expectedDefinitionConcepts.length > 0
        : (DEFINITION_DONATION_BY_TYPE.has(item.type) || Boolean(item.definitionExpectation));
      let revDef: boolean | null = null;
      let defClass = 'non_evaluable';
      if (defEvaluable && englishConcepts) {
        if (!monolingual) {
          revDef = false;
          defClass = 'missing';
        } else {
          const neg = [
            ...item.incompatibleDefinitionConcepts,
            ...(item.definitionExpectation ? [item.definitionExpectation.incompatible] : []),
          ];
          const pos = item.expectedDefinitionConcepts;
          const posOk = pos.length === 0 ? true : matchesAnyWords(monolingual, pos);
          const negOk = !matchesAnyWords(monolingual, neg);
          revDef = posOk && negOk;
          defClass = revDef ? 'coherent' : negOk ? 'wrong_or_unmatched' : 'wrong_sense';
        }
        bump(rev, 'definitionCoherence', revDef);
      }

      row.evaluation = {
        hasTranslation, cls,
        original: { translationTop1: origTop1, definitionCoherence: origDef },
        revised: {
          translationAccepted: revTop1, forbiddenHit, acceptableHit,
          definitionEvaluable: defEvaluable && englishConcepts,
          definitionCoherence: revDef, definitionClass: defClass,
        },
      };
      rows.push(row);
    }

    const summarize = (b: Record<string, { n: number; pass: number }>) =>
      Object.fromEntries(Object.entries(b).map(([k, v]) => [k, {
        passed: v.pass, evaluable: v.n, percent: v.n ? Math.round((v.pass / v.n) * 1000) / 10 : null,
      }]));
    const sorted = [...latencies].sort((a, b) => a - b);
    const pct = (p: number) => sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!) : null;
    const report = {
      generatedAt: new Date().toISOString(),
      mode: MODE,
      split: SPLIT,
      corpusPath: CORPUS_PATH,
      evaluated: cases.length,
      settings: { online: settings.online, hint: settings.hint, vipEnabled: Boolean(settings.vip.enabled) },
      originalMethodology: summarize(orig),
      revisedMethodology: summarize(rev),
      latencyMs: {
        samples: latencies.length,
        p50: pct(50), p95: pct(95),
        mean: latencies.length ? Math.round((latencies.reduce((a, b) => a + b, 0) / latencies.length) * 100) / 100 : null,
      },
      classification: rows.reduce((acc: Record<string, number>, row: any) => {
        acc[row.evaluation.cls] = (acc[row.evaluation.cls] ?? 0) + 1;
        return acc;
      }, {}),
      rows,
    };
    const outDir = resolve(ROOT, 'docs/reports');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(resolve(outDir, `${OUT_NAME}.json`), JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log('R3_MODE', MODE, SPLIT, 'n=', cases.length, 'latency=', JSON.stringify(report.latencyMs));
    console.log('ORIG', JSON.stringify(report.originalMethodology));
    console.log('REV', JSON.stringify(report.revisedMethodology));
    console.log('CLASS', JSON.stringify(report.classification));
  }, 3_600_000);
});
