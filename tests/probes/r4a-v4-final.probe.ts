/**
 * R4A Bloque 1/10 — evaluación v4 FINAL sobre el motor actual.
 *
 * Corre el pipeline real de producción (tokenize → target de ocurrencia →
 * enrich con el MISMO target → cloze compartido) sobre los corpus v1/R3 sin
 * modificar sus ficheros, aplica el overlay v4 separado y emite un JSON en
 * docs/reports. El modo `bundled` es offline/determinista y es el espejo
 * equivalente del baseline `v1-bundled` / `r3-bundled` registrado en R3.
 *
 * Variables: KIVARA_R4A_CORPUS, KIVARA_R4A_MODE (bundled|local|bundled-wordnet),
 * KIVARA_R4A_OUT (nombre en docs/reports sin .json),
 * KIVARA_R4A_OVERLAY (por defecto overlay v4).
 */
// @vitest-environment node
import { describe, it } from 'vitest';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { tokenizeSentence, type Token } from '../../src/content/nlp/tokenize';
import { targetFromToken } from '../../src/content/nlp/lexical-target';
import { lookupDictionary } from '../../src/content/nlp/dictionary';
import { sentencePosHint } from '../../src/shared/pos-hint';
import { buildClozeHtml } from '../../src/shared/cloze';
import { DEFAULT_VIP } from '../../src/shared/store';
import {
  applyV4Overlay, evaluateCaseV4, summarizeV4, validateCorpusV4,
  type V4Case, type V4Observation, type V4Overlay,
} from '../helpers/evaluator-v4';

const MODE = process.env.KIVARA_R4A_MODE ?? 'bundled';
const CORPUS_PATH = process.env.KIVARA_R4A_CORPUS ?? 'tests/golden/subtitles-corpus.json';
const OVERLAY_PATH = process.env.KIVARA_R4A_OVERLAY ?? 'tests/golden/r4a-v4-annotations.json';
const OUT_NAME = process.env.KIVARA_R4A_OUT
  ?? `r4a-v4-final-${MODE}-${CORPUS_PATH.includes('independent') ? 'r3' : 'v1'}`;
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

function vipSettings(): any {
  const off = Object.fromEntries(ALL_SOURCE_KEYS.map((k) => [k, false]));
  const base = { ...DEFAULT_VIP, enabled: false, ...off };
  if (MODE === 'bundled') return { ...base, bundled: true };
  if (MODE === 'bundled-wordnet') return { ...base, bundled: true, wordnet: true };
  if (MODE === 'local') return base;
  throw new Error(`unknown KIVARA_R4A_MODE=${MODE}`);
}

type PositionedToken = Token & { start: number; end: number };
function findTok(sentence: string, item: V4Case): PositionedToken | undefined {
  const tokens = tokenizeSentence(sentence) as PositionedToken[];
  const at = tokens.find((t) => t.start === item.offsets.start && t.end === item.offsets.end
    && t.text === item.surface);
  if (at) return at;
  // El motor puede tokenizar la misma ocurrencia como MWE más largo o como
  // verbo separable con spans: se registra ESA decisión real (sus offsets
  // fallarán contra la anotación antigua, sin ocultar el token).
  const startsAt = tokens.find((t) => t.kind !== 'punct' && t.start === item.offsets.start
    && t.end > t.start);
  if (startsAt) return startsAt;
  const covering = tokens.find((t) => t.kind !== 'punct'
    && t.start <= item.offsets.start && t.end >= item.offsets.end);
  if (covering) return covering;
  return tokens.find((t) => t.kind !== 'punct' && t.text === item.surface);
}

describe('r4a v4 final evaluation', () => {
  it('runs the current engine over the corpus', async () => {
    const rawCorpus = JSON.parse(readFileSync(resolve(ROOT, CORPUS_PATH), 'utf8')) as {
      _meta?: Record<string, unknown>;
      cases: V4Case[];
    };
    const overlay = JSON.parse(readFileSync(resolve(ROOT, OVERLAY_PATH), 'utf8')) as V4Overlay;
    const corpus = applyV4Overlay(rawCorpus.cases, overlay);
    const integrity = validateCorpusV4(rawCorpus.cases);

    const runEnrichment = MODE === 'local'
      ? null
      : (await import('../../src/background/enrichment/orchestrator')).runEnrichment;

    const results: any[] = [];
    const observations: V4Observation[] = [];
    const extra: Array<Record<string, unknown>> = [];
    const latencies: number[] = [];

    for (const item of corpus) {
      const sentence = item.currentCue;
      const started = performance.now();
      const token = findTok(sentence, item);
      const target = token ? targetFromToken(token, sentence) : null;
      let entry: any = null;
      let sense: any = null;
      let enriched: any = null;
      if (MODE === 'local') {
        if (target) entry = lookupDictionary(target.lookupKey);
      } else if (target && runEnrichment) {
        try {
          enriched = await Promise.race([
            runEnrichment(target.lookupKey, {
              sourceLang: 'en', targetLang: 'es', sentence,
              target,
              nativeHintKind: 'unknown',
              vip: vipSettings(), purpose: 'card', bypassCache: true,
              skipExampleBackfill: true,
            }),
            new Promise((r) => setTimeout(() => r({ entry: null, __timedOut: true }), 30_000)),
          ]);
        } catch (err) {
          enriched = { entry: null, __error: err instanceof Error ? err.message : String(err) };
        }
        entry = enriched?.entry ?? null;
        sense = enriched?.vip?.sense ?? null;
      }
      const elapsed = performance.now() - started;
      latencies.push(elapsed);

      const spans = target?.spans ?? (target ? [{ start: target.startOffset, end: target.endOffset }] : []);
      const clozeHtml = target
        ? buildClozeHtml({ sentence, token: target.lookupKey, surface: target.surface, spans })
        : '';
      const obs: V4Observation = {
        id: item.id,
        surface: target?.surface ?? token?.text,
        startOffset: target?.startOffset,
        endOffset: target?.endOffset,
        occurrenceIndex: target?.occurrenceIndex,
        spans: target?.spans,
        lemma: sense?.lemma ?? token?.lemma,
        lookupKey: target?.lookupKey,
        lexicalUnit: sense?.lexicalUnit ?? target?.lexicalUnit,
        polarity: target?.polarity ?? token?.polarity ?? 'unknown',
        pos: sense?.pos ?? (token
          ? sentencePosHint(target?.lookupKey ?? token.key, sentence, target ?? undefined)
          : undefined),
        senseId: sense?.senseId ?? null,
        mainGloss: entry?.bilingual ?? '',
        translation: entry?.translation ?? '',
        definition: entry?.monolingual ?? '',
        alternativeTranslations: sense?.alternativeTranslations ?? [],
        mweDetected: token ? (token.kind === 'mwe' || /\s/.test(target?.lookupKey ?? '')) : false,
        clozeSpans: spans,
        clozeHtml,
        latencyMs: Math.round(elapsed),
        abstained: !entry && !sense,
      };
      observations.push(obs);
      const result = evaluateCaseV4(item, obs);
      results.push(result);
      extra.push({
        id: item.id,
        tokenText: token?.text ?? null,
        tokenStart: token?.start ?? null,
        tokenEnd: token?.end ?? null,
        targetStart: target?.startOffset ?? null,
        targetEnd: target?.endOffset ?? null,
        targetOccurrence: target?.occurrenceIndex ?? null,
        targetSpans: target?.spans ?? null,
        targetPolarity: target?.polarity ?? null,
        targetExpansion: target?.expansion ?? null,
        clozeHtml,
        expectedCloze: item.expectedCloze ?? null,
        clozeExact: item.expectedCloze !== undefined ? clozeHtml === item.expectedCloze : null,
        entryTranslation: entry?.translation ?? null,
        entryBilingual: entry?.bilingual ?? null,
        entryMonolingual: entry?.monolingual ?? null,
        senseId: sense?.senseId ?? null,
        senseGloss: sense?.contextualGloss ?? null,
        confidence: sense?.confidence ?? null,
        evidenceClasses: sense?.evidenceClasses ?? null,
        fieldConfidence: sense?.fieldConfidence ?? null,
        timedOut: Boolean(enriched?.__timedOut),
        error: enriched?.__error ?? null,
        targetValid: Boolean(target),
      });
    }

    const sorted = [...latencies].sort((a, b) => a - b);
    const pct = (p: number) => sorted.length
      ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!)
      : null;
    const summary = summarizeV4(results);
    const clozeEvaluable = extra.filter((x) => x.clozeExact !== null).length;
    const clozeExact = extra.filter((x) => x.clozeExact === true).length;
    const report = {
      version: 'v4.0-r4a-final',
      generator: 'tests/probes/r4a-v4-final.probe.ts',
      generatedAt: new Date().toISOString(),
      evaluatorVersion: summary.version,
      mode: MODE,
      corpusPath: CORPUS_PATH,
      overlayPath: OVERLAY_PATH,
      corpusIntegrity: integrity,
      total: corpus.length,
      summary,
      clozeExact: { evaluated: clozeEvaluable, exact: clozeExact },
      latencyMs: {
        samples: latencies.length,
        p50: pct(50), p95: pct(95),
        mean: latencies.length
          ? Math.round((latencies.reduce((a, b) => a + b, 0) / latencies.length) * 100) / 100
          : null,
      },
      observations,
      extra,
      results,
    };
    const outDir = resolve(ROOT, 'docs/reports');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(resolve(outDir, `${OUT_NAME}.json`), JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log('R4A_V4_FINAL', MODE, CORPUS_PATH, 'n=', corpus.length);
    console.log('SUMMARY', JSON.stringify(summary));
    console.log('CLOZE_EXACT', JSON.stringify(report.clozeExact));
    console.log('LATENCY', JSON.stringify(report.latencyMs));
    console.log('WROTE', resolve('docs/reports', `${OUT_NAME}.json`));
  }, 3_600_000);
});
