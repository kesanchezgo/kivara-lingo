/**
 * Ronda 3 — auditoría de fallos caso por caso.
 *
 * No sustituye al benchmark oficial (`golden-benchmark.probe.ts`): reproduce
 * EXACTAMENTE sus fórmulas de evaluación (mismas funciones, mismos umbrales,
 * mismos timeouts) y añade el detalle por caso que el informe oficial no
 * guarda (solo conservaba 40 fallos por métrica). Escribe un JSON aparte;
 * nunca pisa los informes originales.
 *
 * Uso:
 *   KIVARA_GOLDEN_ONLINE=1 KIVARA_GOLDEN_VIP=1 KIVARA_GOLDEN_OUT=golden-per-case-full-baseline \
 *     pnpm exec vitest run tests/probes/golden-per-case.probe.ts --config vitest.probe.config.ts --maxWorkers=1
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

interface GoldenCase {
  id: string;
  split: 'dev' | 'eval';
  type: string;
  prevCue: string;
  currentCue: string;
  nextCue: string;
  token: string;
  surface: string;
  offsets: { start: number; end: number };
  expectedLemma: string;
  expectedPos?: 'noun' | 'verb' | 'adjective' | 'adverb';
  expressionType: string;
  resolvedPhrase?: string;
  sense?: string;
  acceptableTranslations: string[];
  incompatibleTranslations: string[];
  expectedDefinitionConcepts: string[];
  incompatibleDefinitionConcepts: string[];
  definitionExpectation?: { acceptable: string; incompatible: string };
  nativeHint?: string;
  expectedCloze: string;
  ambiguity: string;
  missingEvidenceBehavior: string;
}

const SPLIT = process.env.KIVARA_GOLDEN_SPLIT ?? 'all';
const ONLINE = process.env.KIVARA_GOLDEN_ONLINE === '1';
const VIP = ONLINE && process.env.KIVARA_GOLDEN_VIP === '1';
const OUT_NAME = process.env.KIVARA_GOLDEN_OUT ?? `golden-per-case-${ONLINE ? (VIP ? 'full' : 'bundled') : 'offline'}-${SPLIT}`;
const ROOT = process.cwd();

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesAny(text: string, needles: string[]): boolean {
  const haystack = normalize(text);
  return needles.some((needle) => {
    const n = normalize(needle);
    return n.length > 0 && haystack.includes(n);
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

describe('golden per-case audit', () => {
  it('evaluates the corpus and writes every case', async () => {
    const corpus = JSON.parse(
      readFileSync(resolve(ROOT, 'tests/golden/subtitles-corpus.json'), 'utf8'),
    ) as { _meta: Record<string, unknown>; cases: GoldenCase[] };
    const cases = corpus.cases.filter((c) => SPLIT === 'all' || c.split === SPLIT);

    let runEnrichment: ((token: string, opts: Record<string, unknown>) => Promise<any>) | null = null;
    let defaultVip: Record<string, unknown> | null = null;
    if (ONLINE) {
      const orchestrator = await import('../../src/background/enrichment/orchestrator');
      const store = await import('../../src/shared/store');
      runEnrichment = orchestrator.runEnrichment as unknown as (token: string, opts: Record<string, unknown>) => Promise<any>;
      defaultVip = VIP
        ? (store.DEFAULT_VIP as unknown as Record<string, unknown>)
        : {
            ...(store.DEFAULT_VIP as unknown as Record<string, unknown>),
            enabled: false,
            freeDictionary: false,
            datamuse: false,
            wiktionary: false,
            wiktionaryHtml: false,
            wiktionaryApi: false,
            wiktApi: false,
            mobyThesaurus: false,
            thesaurusCom: false,
            wordHippo: false,
            theIdioms: false,
            wordnet: false,
            yomitanPacks: false,
            bundled: true,
          };
    }

    const buckets: Record<string, { n: number; pass: number }> = {
      tokenization: { n: 0, pass: 0 },
      offsets: { n: 0, pass: 0 },
      lemmatization: { n: 0, pass: 0 },
      pos: { n: 0, pass: 0 },
      mwe: { n: 0, pass: 0 },
      separablePhrasal: { n: 0, pass: 0 },
      translationTop1: { n: 0, pass: 0 },
      translationCoverage: { n: 0, pass: 0 },
      definitionCoherence: { n: 0, pass: 0 },
      synonymsCoherence: { n: 0, pass: 0 },
      examplesCoherence: { n: 0, pass: 0 },
      cloze: { n: 0, pass: 0 },
      hoverConsistency: { n: 0, pass: 0 },
      abstention: { n: 0, pass: 0 },
      falsePositives: { n: 0, pass: 0 },
    };
    const record = (bucket: string, ok: boolean) => {
      buckets[bucket]!.n += 1;
      if (ok) buckets[bucket]!.pass += 1;
    };
    const latencies: number[] = [];
    const cache = new Map<string, any>();
    const rows: any[] = [];

    for (const item of cases) {
      const sentence = item.currentCue;
      const token = findToken(sentence, item);
      const checks: Record<string, boolean | null> = {};

      record('tokenization', Boolean(token));
      checks.tokenization = Boolean(token);
      const offsetOk = Boolean(token) && (
        item.surface.includes(' ') ||
        item.expressionType === 'separable-phrasal' ||
        item.surface === token!.text ||
        item.surface.toLowerCase().includes(token!.text.toLowerCase()) ||
        sentence.toLowerCase().indexOf(token!.text.toLowerCase()) === item.offsets.start
      );
      record('offsets', offsetOk);
      checks.offsets = offsetOk;

      const tokenKey = (token?.key ?? '').toLowerCase();
      const tokenLemma = (token?.lemma ?? '').toLowerCase();
      const surfaceLower = item.surface.toLowerCase();
      const lemmaTarget = item.expectedLemma.toLowerCase();
      const lemmaOk = tokenKey === lemmaTarget || tokenLemma === lemmaTarget ||
        surfaceLower === lemmaTarget ||
        (item.type === 'contractions-and-elisions' && (tokenLemma.includes(lemmaTarget) || lemmaTarget.includes(tokenLemma))) ||
        (['phrasal', 'separable-phrasal', 'idiom'].includes(item.expressionType) && (
          tokenKey === (item.resolvedPhrase ?? '').toLowerCase() ||
          tokenKey.split(' ')[0] === lemmaTarget.split(' ')[0]
        ));
      record('lemmatization', lemmaOk);
      checks.lemmatization = lemmaOk;

      let gotPos: string | undefined;
      if (item.expectedPos) {
        gotPos = sentencePosHint(token?.key ?? item.token, sentence);
        record('pos', gotPos === item.expectedPos);
        checks.pos = gotPos === item.expectedPos;
      }
      if (['phrasal', 'separable-phrasal', 'idiom'].includes(item.expressionType)) {
        const ok = token?.kind === 'mwe' || Boolean(token?.key && token.key.includes(' ')) ||
          (item.expressionType === 'separable-phrasal' && token?.mweKind === 'phrasal');
        record('mwe', ok);
        checks.mwe = ok;
      }
      if (item.expressionType === 'separable-phrasal') {
        const ok = token?.mweKind === 'phrasal' && tokenKey === (item.resolvedPhrase ?? '').toLowerCase();
        record('separablePhrasal', ok);
        checks.separablePhrasal = ok;
      }

      const cloze = buildClozeHtml({ token: item.token, sentence, surface: item.surface });
      record('cloze', cloze === item.expectedCloze);
      checks.cloze = cloze === item.expectedCloze;

      const localEntry = lookupDictionary(token?.key ?? item.token);
      const hoverOk = Boolean(localEntry) || ['proper-noun', 'abbreviation'].includes(item.expressionType);
      record('hoverConsistency', hoverOk);
      checks.hoverConsistency = hoverOk;

      const row: any = {
        id: item.id,
        split: item.split,
        type: item.type,
        expressionType: item.expressionType,
        sense: item.sense,
        prevCue: item.prevCue,
        currentCue: item.currentCue,
        nextCue: item.nextCue,
        token: item.token,
        surface: item.surface,
        offsets: item.offsets,
        expected: {
          lemma: item.expectedLemma,
          pos: item.expectedPos ?? null,
          resolvedPhrase: item.resolvedPhrase ?? null,
          acceptableTranslations: item.acceptableTranslations,
          incompatibleTranslations: item.incompatibleTranslations,
          expectedDefinitionConcepts: item.expectedDefinitionConcepts,
          incompatibleDefinitionConcepts: item.incompatibleDefinitionConcepts,
          definitionExpectation: item.definitionExpectation ?? null,
          nativeHint: item.nativeHint ?? null,
          expectedCloze: item.expectedCloze,
          ambiguity: item.ambiguity,
          missingEvidenceBehavior: item.missingEvidenceBehavior,
        },
        lexical: {
          found: Boolean(token),
          text: token?.text ?? null,
          kind: token?.kind ?? null,
          key: token?.key ?? null,
          lemma: token?.lemma ?? null,
          mweKind: (token as any)?.mweKind ?? null,
          gotPos: gotPos ?? null,
          gotCloze: cloze,
          localEntry: Boolean(localEntry),
        },
        checks,
        enrichment: null,
        latencyMs: null,
        timedOut: false,
      };

      if (runEnrichment && defaultVip) {
        const resolvedToken = token?.key?.includes(' ') ? token.key : item.token;
        const cacheKey = `${resolvedToken}|${sentence}|${item.nativeHint ?? ''}`;
        const cached = cache.get(cacheKey);
        let enriched: any;
        if (cached) {
          enriched = cached;
        } else {
          const started = performance.now();
          try {
            enriched = await Promise.race([
              runEnrichment(resolvedToken, {
                sourceLang: 'en', targetLang: 'es', sentence, nativeHint: item.nativeHint,
                vip: defaultVip, purpose: 'card', bypassCache: true,
              }),
              new Promise((resolveTimeout) => setTimeout(
                () => resolveTimeout({ entry: null, __timedOut: true }),
                VIP ? 30_000 : 15_000,
              )),
            ]);
          } catch (err) {
            enriched = { entry: null, __error: err instanceof Error ? err.message : String(err) };
          }
          row.latencyMs = Math.round(performance.now() - started);
          row.timedOut = Boolean(enriched?.__timedOut);
          latencies.push(performance.now() - started);
          cache.set(cacheKey, enriched);
        }
        const entry = enriched.entry;
        const vip = enriched.vip;
        const translation = entry?.translation ?? '';
        const hasTranslation = Boolean(translation) && translation !== '—';
        record('translationCoverage', hasTranslation);
        checks.translationCoverage = hasTranslation;

        const top1Ok = hasTranslation && matchesAny(translation, item.acceptableTranslations) && !matchesAny(translation, item.incompatibleTranslations);
        record('translationTop1', top1Ok);
        checks.translationTop1 = top1Ok;

        const definition = entry?.monolingual ?? '';
        if (item.definitionExpectation || item.expectedDefinitionConcepts.length > 0) {
          const defOk = (item.expectedDefinitionConcepts.length === 0 || matchesAny(definition, item.expectedDefinitionConcepts)) &&
            !matchesAny(definition, item.incompatibleDefinitionConcepts) &&
            (!item.definitionExpectation || !matchesAny(definition, [item.definitionExpectation.incompatible]));
          record('definitionCoherence', defOk);
          checks.definitionCoherence = defOk;
        }
        if (item.expectedDefinitionConcepts.length > 0 && entry?.synonyms) {
          const ok = !(entry.synonyms ?? []).some((s: string) => matchesAny(s, item.incompatibleTranslations));
          record('synonymsCoherence', ok);
          checks.synonymsCoherence = ok;
        }
        if (item.expectedDefinitionConcepts.length > 0 && entry?.examples) {
          const ok = !(entry.examples ?? []).some((ex: string) => matchesAny(ex, item.incompatibleDefinitionConcepts));
          record('examplesCoherence', ok);
          checks.examplesCoherence = ok;
        }
        if (item.missingEvidenceBehavior === 'abstain' && item.incompatibleDefinitionConcepts.length > 0) {
          const ok = !definition || !matchesAny(definition, item.incompatibleDefinitionConcepts);
          record('abstention', ok);
          checks.abstention = ok;
        }
        if (item.incompatibleTranslations.length > 0) {
          const ok = !matchesAny(translation, item.incompatibleTranslations);
          record('falsePositives', ok);
          checks.falsePositives = ok;
        }
        const sense = vip?.sense;
        row.enrichment = {
          translation,
          bilingual: entry?.bilingual ?? null,
          monolingual: entry?.monolingual ?? null,
          synonyms: entry?.synonyms ?? [],
          antonyms: entry?.antonyms ?? [],
          collocations: entry?.collocations ?? [],
          examples: entry?.examples ?? [],
          audioCount: entry?.audio?.length ?? 0,
          vip: vip ? {
            imageUrl: vip.imageUrl ?? null,
            etymology: vip.etymology ?? null,
            sense: sense ? {
              lemma: sense.lemma,
              surface: sense.surface,
              pos: sense.pos ?? null,
              senseId: sense.senseId ?? null,
              contextualGloss: sense.contextualGloss ?? null,
              contextualDefinition: sense.contextualDefinition ?? null,
              compatibleTranslations: sense.compatibleTranslations,
              alternativeTranslations: sense.alternativeTranslations,
              confidence: sense.confidence,
              evidence: sense.evidence,
            } : null,
            definitions: vip.definitions ?? [],
            translations: vip.translations ?? [],
            examples: vip.examples ?? [],
            provenance: vip.provenance ?? [],
          } : null,
          successfulSources: enriched.successfulSources ?? [],
          failedSources: enriched.failedSources ?? [],
          timings: enriched.timings ?? null,
          timedOut: Boolean(enriched?.__timedOut),
          error: enriched?.__error ?? null,
        };
      }
      rows.push(row);
    }

    const pct = (bucket: { n: number; pass: number }) => (bucket.n === 0 ? null : Math.round((bucket.pass / bucket.n) * 1000) / 10);
    const sorted = [...latencies].sort((a, b) => a - b);
    const percentile = (p: number) => (sorted.length === 0 ? null : Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!));
    const report = {
      generatedAt: new Date().toISOString(),
      mode: ONLINE ? (VIP ? 'full' : 'bundled') : 'offline',
      split: SPLIT,
      corpus: { total: corpus._meta.total, evaluated: cases.length, dev: corpus._meta.dev, eval: corpus._meta.eval },
      metrics: Object.fromEntries(Object.entries(buckets).map(([name, bucket]) => [name, {
        passed: bucket.pass,
        evaluable: bucket.n,
        percent: pct(bucket),
      }])),
      latencyMs: {
        samples: latencies.length,
        p50: percentile(50),
        p95: percentile(95),
        mean: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null,
      },
      rows,
    };
    const dir = resolve(ROOT, 'docs/reports');
    mkdirSync(dir, { recursive: true });
    const outPath = resolve(dir, `${OUT_NAME}.json`);
    writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log('PER_CASE_REPORT ' + JSON.stringify(report.metrics));
    console.log('PER_CASE_OUT ' + outPath);
  }, 2_400_000);
});
