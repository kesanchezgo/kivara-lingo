/**
 * Fase 6 — benchmark del golden corpus ejecutado dentro de Vitest (node) para
 * reutilizar la resolución de módulos/JSON de Vite que `tsx` no puede cargar
 * (`en-cefr.json` es un bundle ESM con claves `export`).
 *
 * Uso:
 *   pnpm exec vitest run tests/probes/golden-benchmark.probe.ts --maxWorkers=1
 *   KIVARA_GOLDEN_ONLINE=1 pnpm exec vitest run tests/probes/golden-benchmark.probe.ts --maxWorkers=1
 *   KIVARA_GOLDEN_SPLIT=eval ...
 *
 * Variables: KIVARA_GOLDEN_SPLIT=all|dev|eval (defecto all),
 * KIVARA_GOLDEN_ONLINE=1 activa `runEnrichment` real (red).
 * Escribe `docs/reports/golden-benchmark-<mode>.json`.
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

interface EnrichmentLite {
  entry?: {
    translation?: string;
    bilingual?: string;
    monolingual?: string;
    synonyms?: string[];
    examples?: string[];
  } | null;
  vip?: {
    sense?: { contextualGloss?: string; contextualDefinition?: string; confidence?: string };
  };
}

describe('golden benchmark', () => {
  it('evaluates the corpus against the real pipeline', async () => {
    const corpus = JSON.parse(
      readFileSync(resolve(ROOT, 'tests/golden/subtitles-corpus.json'), 'utf8'),
    ) as { _meta: Record<string, unknown>; cases: GoldenCase[] };
    const cases = corpus.cases.filter((c) => SPLIT === 'all' || c.split === SPLIT);

    let runEnrichment: ((token: string, opts: Record<string, unknown>) => Promise<EnrichmentLite>) | null = null;
    let defaultVip: Record<string, unknown> | null = null;
    if (ONLINE) {
      const orchestrator = await import('../../src/background/enrichment/orchestrator');
      const store = await import('../../src/shared/store');
      runEnrichment = orchestrator.runEnrichment as unknown as (token: string, opts: Record<string, unknown>) => Promise<EnrichmentLite>;
      // The benchmark measures the OFFLINE-FIRST Standard pipeline by default:
      // only the bundled source (plus wordnet/yomitan if enabled) runs, so the
      // 200 cases complete in seconds and are reproducible. KIVARA_GOLDEN_VIP=1
      // enables the full DEFAULT_VIP fan-out (network, slow).
      defaultVip = process.env.KIVARA_GOLDEN_VIP === '1'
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
    const failures: Record<string, string[]> = {};
    const record = (bucket: string, ok: boolean, id: string, detail?: string) => {
      buckets[bucket]!.n += 1;
      if (ok) buckets[bucket]!.pass += 1;
      else (failures[bucket] ??= []).push(detail ? `${id}: ${detail}` : id);
    };
    const latencies: number[] = [];
    const cache = new Map<string, EnrichmentLite>();

    for (const item of cases) {
      const sentence = item.currentCue;
      const token = findToken(sentence, item);

      record('tokenization', Boolean(token), item.id, `no token for ${item.surface}`);
      const offsetOk = Boolean(token) && (
        item.surface.includes(' ') ||
        item.expressionType === 'separable-phrasal' ||
        item.surface === token!.text ||
        item.surface.toLowerCase().includes(token!.text.toLowerCase()) ||
        sentence.toLowerCase().indexOf(token!.text.toLowerCase()) === item.offsets.start
      );
      record('offsets', offsetOk, item.id, `expected ${JSON.stringify(item.offsets)} surface ${item.surface} token ${token?.text}`);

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
      record('lemmatization', lemmaOk, item.id, `key=${tokenKey} lemma=${tokenLemma} want=${lemmaTarget}`);

      if (item.expectedPos) {
        const pos = sentencePosHint(token?.key ?? item.token, sentence);
        record('pos', pos === item.expectedPos, item.id, `got ${pos} want ${item.expectedPos}`);
      }

      if (['phrasal', 'separable-phrasal', 'idiom'].includes(item.expressionType)) {
        const ok = token?.kind === 'mwe' || Boolean(token?.key && token.key.includes(' ')) ||
          (item.expressionType === 'separable-phrasal' && token?.mweKind === 'phrasal');
        record('mwe', ok, item.id, `kind=${token?.kind} key=${tokenKey} mweKind=${token?.mweKind}`);
      }
      if (item.expressionType === 'separable-phrasal') {
        record('separablePhrasal', token?.mweKind === 'phrasal' && tokenKey === (item.resolvedPhrase ?? '').toLowerCase(), item.id,
          `mweKind=${token?.mweKind} key=${tokenKey} want=${item.resolvedPhrase}`);
      }

      const cloze = buildClozeHtml({ token: item.token, sentence, surface: item.surface });
      record('cloze', cloze === item.expectedCloze, item.id, `got ${cloze} want ${item.expectedCloze}`);

      const localEntry = lookupDictionary(token?.key ?? item.token);
      const hoverOk = Boolean(localEntry) || ['proper-noun', 'abbreviation'].includes(item.expressionType);
      record('hoverConsistency', hoverOk, item.id, `no dictionary entry for ${token?.key ?? item.token}`);

      if (runEnrichment && defaultVip) {
        // Hover resolves the token the tokenizer linked (the phrasal key for
        // "turn it off" → "turn off"), not the bare headword. The benchmark
        // must exercise the SAME path: a separable verb sent as "turn" loses
        // the phrasal identity the dictionary already gave it.
        const resolvedToken = token?.key?.includes(' ') ? token.key : item.token;
        const cacheKey = `${resolvedToken}|${sentence}|${item.nativeHint ?? ''}`;
        const cached = cache.get(cacheKey);
        let enriched: EnrichmentLite;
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
              new Promise<EnrichmentLite>((resolveTimeout) => setTimeout(
                () => resolveTimeout({ entry: null }),
                process.env.KIVARA_GOLDEN_VIP === '1' ? 30_000 : 15_000,
              )),
            ]);
          } catch {
            enriched = { entry: null };
          }
          latencies.push(performance.now() - started);
          cache.set(cacheKey, enriched);
        }
        const entry = enriched.entry;
        const translation = entry?.translation ?? '';
        const hasTranslation = Boolean(translation) && translation !== '—';
        record('translationCoverage', hasTranslation, item.id, 'no translation');
        record('translationTop1',
          hasTranslation && matchesAny(translation, item.acceptableTranslations) && !matchesAny(translation, item.incompatibleTranslations),
          item.id, `got "${translation}" want one of ${item.acceptableTranslations.join('/')}`);
        const definition = entry?.monolingual ?? '';
        if (item.definitionExpectation || item.expectedDefinitionConcepts.length > 0) {
          const defOk = (item.expectedDefinitionConcepts.length === 0 || matchesAny(definition, item.expectedDefinitionConcepts)) &&
            !matchesAny(definition, item.incompatibleDefinitionConcepts) &&
            (!item.definitionExpectation || !matchesAny(definition, [item.definitionExpectation.incompatible]));
          record('definitionCoherence', defOk, item.id, `got "${definition.slice(0, 90)}"`);
        }
        if (item.expectedDefinitionConcepts.length > 0 && entry?.synonyms) {
          record('synonymsCoherence', !(entry.synonyms ?? []).some((s) => matchesAny(s, item.incompatibleTranslations)), item.id,
            `syn ${(entry.synonyms ?? []).join(',')}`);
        }
        if (item.expectedDefinitionConcepts.length > 0 && entry?.examples) {
          record('examplesCoherence', !(entry.examples ?? []).some((ex) => matchesAny(ex, item.incompatibleDefinitionConcepts)), item.id,
            `examples ${(entry.examples ?? []).slice(0, 2).join(' | ')}`);
        }
        if (item.missingEvidenceBehavior === 'abstain' && item.incompatibleDefinitionConcepts.length > 0) {
          record('abstention', !definition || !matchesAny(definition, item.incompatibleDefinitionConcepts), item.id,
            `published "${definition.slice(0, 60)}"`);
        }
        if (item.incompatibleTranslations.length > 0) {
          record('falsePositives', !matchesAny(translation, item.incompatibleTranslations), item.id, `top1 "${translation}"`);
        }
      }
    }

    const pct = (bucket: { n: number; pass: number }) => (bucket.n === 0 ? null : Math.round((bucket.pass / bucket.n) * 1000) / 10);
    const sorted = [...latencies].sort((a, b) => a - b);
    const percentile = (p: number) => (sorted.length === 0 ? null : Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!));
    const report = {
      generatedAt: new Date().toISOString(),
      mode: ONLINE ? 'online' : 'offline',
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
      failures: Object.fromEntries(Object.entries(failures).map(([name, list]) => [name, list.slice(0, 40)])),
    };
    const dir = resolve(ROOT, 'docs/reports');
    mkdirSync(dir, { recursive: true });
    const outPath = resolve(dir, `golden-benchmark-${ONLINE ? (process.env.KIVARA_GOLDEN_VIP === '1' ? 'full' : 'bundled') : 'offline'}-${SPLIT}.json`);
    writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log('BENCH_REPORT ' + JSON.stringify(report.metrics));
    console.log('BENCH_LATENCY ' + JSON.stringify(report.latencyMs));
    console.log('BENCH_OUT ' + outPath);
  }, 1_800_000);
});
