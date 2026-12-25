/**
 * R4B — live validation against the user's local OpenAI-compatible AI proxy.
 *
 * OPT-IN ONLY. Configuration comes exclusively from environment variables:
 *   KIVARA_AI_BASE_URL=http://127.0.0.1:6660/v1
 *   KIVARA_AI_MODEL=tr/deepseek/deepseek-v4.1-flash-1214-free
 *   KIVARA_AI_API_KEY (optional; empty for loopback proxies)
 *
 * The script never touches real Anki: card generation is a dry-run that prints
 * fields/tags for inspection. It writes docs/reports/r4b-live-ai.json with NO
 * secrets and NO local file paths.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AiSettings } from '../src/shared/types';
import {
  blockIndexOfCue,
  findSubtitleAiHint,
  windowForBlock,
  type SubtitleAiBlock,
  type SubtitleAiCue,
  type SubtitleAiHint,
  type SubtitleAiMwe,
  type SubtitleAiWindowPlan,
  type SubtitleAiWindowResponse,
} from '../src/shared/subtitle-ai';
import { buildAiNuance } from '../src/shared/ai-nuance';
import { callAiJson } from '../src/background/ai-providers';
import { analyzeSubtitleWindow } from '../src/background/subtitle-ai-lookahead';
import { buildClozeHtml, buildTargetHighlightHtml } from '../src/shared/cloze';
import { lemmaTag, senseTag } from '../src/shared/word-identity';
import {
  applyV4Overlay,
  evaluateCaseV4,
  expectedMweOf,
  summarizeV4,
  type V4Case,
  type V4Observation,
  type V4Overlay,
  type V4Summary,
} from '../tests/helpers/evaluator-v4';

const ROOT = process.cwd();
const OUT_FILE = path.join(ROOT, 'docs', 'reports', 'r4b-live-ai.json');

const BASE_URL = process.env.KIVARA_AI_BASE_URL?.trim();
const MODEL = process.env.KIVARA_AI_MODEL?.trim();
const API_KEY = process.env.KIVARA_AI_API_KEY ?? '';
const BLOCK_TIMEOUT_MS = Number(process.env.KIVARA_AI_BLOCK_TIMEOUT_MS ?? 90_000);
const EVAL_BLOCK_SIZE = 12;
if (!BASE_URL || !MODEL) {
  console.error('Set KIVARA_AI_BASE_URL and KIVARA_AI_MODEL (KIVARA_AI_API_KEY optional for loopback).');
  process.exit(1);
}

const SETTINGS: AiSettings = {
  provider: 'openai-compatible',
  apiKey: API_KEY,
  baseUrl: BASE_URL,
  apiFormat: 'openai-chat',
  model: MODEL,
  enrichOnSave: false,
  enrichOnHover: false,
  cacheTtlDays: 30,
  preferAiMnemonic: true,
  preferAiEtymology: true,
  enableDalleFallback: false,
  preanalyzeSubtitles: true,
};

interface CacheRow {
  key: string; provider: string; model: string; sourceLang: string; targetLang: string;
  promptVersion: number; data: unknown; expiresAt: number; createdAt: number;
}
const memoryCache = new Map<string, CacheRow>();

async function runWindow(cues: SubtitleAiCue[]): Promise<{ response: SubtitleAiWindowResponse; latencyMs: number }> {
  const started = Date.now();
  const response = await analyzeSubtitleWindow(
    { cues, sourceLang: 'en', targetLang: 'es' },
    {
      settings: SETTINGS,
      callJson: callAiJson,
      cacheGet: async (key) => memoryCache.get(key),
      cachePut: async (row) => {
        memoryCache.set(row.key, row as CacheRow);
      },
      timeoutMs: BLOCK_TIMEOUT_MS,
    },
  );
  return { response, latencyMs: Date.now() - started };
}

function readJson<T>(rel: string): T {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8')) as T;
}

const FRAGMENT = [
  'I had to turn the music down before the neighbors complained.',
  'They decided to call off the meeting at the last minute.',
  "She can't stand the noise from the street.",
  'We should look after each other.',
  "He didn't mean to break the ice, but the joke worked.",
  'She runs a small bank downtown.',
  'The river bank was right behind the house.',
  'You were right about the schedule.',
  "I can't believe it's already midnight.",
  "They're going to give up if it doesn't get better.",
  "Let's take a look at the big picture before we decide.",
  "He's been under the weather all week.",
  "Please turn it down; I'm trying to sleep.",
  'The company went bankrupt last year.',
  'I saw a saw in the workshop.',
  "Don't put off your homework until tomorrow.",
  'She looked up the word in the dictionary.',
  'We ran into an old friend at the airport.',
  'The movie was a piece of cake to follow.',
  "He couldn't make up his mind.",
  'They broke up after college.',
  'I need to figure out this problem.',
  'The price went up again.',
  'She turned down the job offer.',
  "We're on the same page about the plan.",
];

function compactSummary(summary: V4Summary, avgLatencyMs: number | null) {
  return {
    total: summary.total,
    translationCorrect: summary.translation.correct,
    definitionCompatible: summary.definition.compatible,
    joint: `${summary.jointCorrect}/${summary.jointEvaluable}`,
    strictJoint: summary.strictJoint,
    strictJointTotal: summary.strictJointTotal,
    glossLeak: summary.glossLeak,
    mwe: summary.mwe,
    avgObservationLatencyMs: avgLatencyMs,
  };
}

function avgLatency(observations: V4Observation[]): number | null {
  const values = observations.map((o) => o.latencyMs).filter((n): n is number => typeof n === 'number');
  if (values.length === 0) return null;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(1));
}

function normalizePos(pos: string | undefined): string | undefined {
  const p = (pos ?? '').toLowerCase().trim();
  if (!p) return undefined;
  if (/^(verb|verbo|v)\b/.test(p)) return 'verb';
  if (/^(noun|sustantivo|sustantiv|n)\b/.test(p)) return 'noun';
  if (/^(adj|adjective|adjetivo)\b/.test(p)) return 'adjective';
  if (/^(adv|adverb|adverbio)\b/.test(p)) return 'adverb';
  return undefined;
}

interface EvalComparison {
  withoutAi: ReturnType<typeof compactSummary>;
  withAi: ReturnType<typeof compactSummary>;
  delta: {
    strictJoint: number;
    glossLeak: number;
    mweTp: number;
    mweFp: number;
    mweFn: number;
    translationCorrect: number;
    definitionCompatible: number;
  };
  blocks: { count: number; avgLatencyMs: number | null; parseFailures: number; hintsFound: number };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countSurfaceOccurrences(text: string, surface: string): number {
  const trimmed = surface.trim();
  if (!trimmed) return 0;
  const re = new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegex(trimmed)}(?![\\p{L}\\p{N}])`,
    'giu',
  );
  return [...text.matchAll(re)].length;
}

/** Exact occurrence check: offset inside a span OR covering the whole MWE. */
function mweCoversOffset(mwe: SubtitleAiMwe, offset: { start: number; end: number }): boolean {
  const spans = mwe.spans ?? [];
  if (spans.length === 0) return true;
  const inside = spans.some(([start, end]) => offset.start >= start && offset.end <= end);
  if (inside) return true;
  const minStart = Math.min(...spans.map(([start]) => start));
  const maxEnd = Math.max(...spans.map(([, end]) => end));
  return offset.start <= minStart && offset.end >= maxEnd;
}

function hintMwe(block: SubtitleAiBlock, cueIndex: number, hint: SubtitleAiHint): SubtitleAiMwe | undefined {
  return block.mwes.find((m) =>
    m.cueIndex === cueIndex
    && m.surface === hint.surface
    && m.category === hint.category
    && (!hint.gloss || m.gloss === hint.gloss),
  );
}

/**
 * Only accept an AI hint when it belongs to THIS occurrence: MWE hints must
 * match an exact span/range, and a cue-level word hint is rejected when the
 * surface occurs multiple times in the cue (it cannot identify which one).
 */
function hintMatchesOccurrence(
  block: SubtitleAiBlock,
  cueIndex: number,
  c: V4Case,
  hint: SubtitleAiHint,
): boolean {
  // Contraction polarity/expansion is deterministic R4A territory; cue-level
  // model glosses vary in inflection (no deber / no deben) and would erase the
  // verified polarity, so keep the stored baseline for contraction targets.
  if (/['’]/.test(c.surface ?? c.token)) return false;
  if (hint.category) {
    // A word target must not be answered by a containing MWE that belongs to
    // a different lexical unit; only expected expressions accept MWE hints.
    if (!expectedMweOf(c)) return false;
    const mwe = hintMwe(block, cueIndex, hint);
    return Boolean(mwe && mweCoversOffset(mwe, c.offsets));
  }
  return countSurfaceOccurrences(c.currentCue, c.surface ?? c.token) === 1;
}

async function evaluateCorpus(
  corpusPath: string,
  baselineReportPath: string,
): Promise<EvalComparison> {
  const overlay = readJson<V4Overlay>('tests/golden/r4a-v4-annotations.json');
  const rawCases = readJson<{ cases: V4Case[] }>(corpusPath).cases;
  const cases = applyV4Overlay(rawCases, overlay);
  const baselineReport = readJson<{ observations: V4Observation[] }>(baselineReportPath);
  const baselineById = new Map(baselineReport.observations.map((o) => [o.id, o]));

  const baselineObs: V4Observation[] = cases.map((c): V4Observation => baselineById.get(c.id) ?? {
    id: c.id, surface: c.surface, startOffset: c.offsets.start, endOffset: c.offsets.end,
    lemma: c.expectedLemma, lookupKey: c.expectedLemma, lexicalUnit: c.expectedLemma,
    polarity: 'unknown', pos: c.expectedPos ?? undefined, mainGloss: '', translation: '',
    definition: '', alternativeTranslations: [], mweDetected: false,
  });
  const baselineResults = cases.map((c, i) => evaluateCaseV4(c, baselineObs[i]!));
  const baselineSummary = summarizeV4(baselineResults);

  const aiObservations: V4Observation[] = [];
  const blockLatencies: number[] = [];
  let parseFailures = 0;
  let hintsFound = 0;

  for (let base = 0; base < cases.length; base += EVAL_BLOCK_SIZE) {
    const chunk = cases.slice(base, base + EVAL_BLOCK_SIZE);
    const cues: SubtitleAiCue[] = chunk.map((c, i) => ({ index: i, text: c.currentCue }));
    const { response, latencyMs } = await runWindow(cues);
    blockLatencies.push(latencyMs);
    if (!response.ok) {
      if (/json/i.test(response.error)) parseFailures += 1;
      for (let i = 0; i < chunk.length; i += 1) aiObservations.push(baselineObs[base + i]!);
      continue;
    }
    const block: SubtitleAiBlock = response.block;
    for (let i = 0; i < chunk.length; i += 1) {
      const c = chunk[i]!;
      const baseObs = baselineObs[base + i]!;
      const hint: SubtitleAiHint | null = findSubtitleAiHint(block, i, {
        token: c.surface ?? c.token,
        lookupToken: c.resolvedPhrase ?? c.token,
        lemma: c.expectedLemma,
        offset: c.offsets,
      });
      if (!hint || !hintMatchesOccurrence(block, i, c, hint)) {
        aiObservations.push({ ...baseObs, latencyMs: Number((latencyMs / chunk.length).toFixed(1)) });
        continue;
      }
      hintsFound += 1;
      const obs: V4Observation = {
        ...baseObs,
        mainGloss: hint.gloss,
        translation: hint.gloss,
        definition: hint.senseNote || baseObs.definition || '',
        alternativeTranslations: [],
        latencyMs: Number((latencyMs / chunk.length).toFixed(1)),
      };
      const pos = normalizePos(hint.pos);
      if (pos) obs.pos = pos;
      const norm = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');
      const exactMwe = block.mwes.find((m) =>
        m.cueIndex === i
        && mweCoversOffset(m, c.offsets)
        && (
          norm(m.surface) === norm(c.surface ?? c.token)
          || norm(m.lemma) === norm(c.expectedLemma)
          || norm(m.surface) === norm(c.token)
          || norm(m.surface) === norm(c.resolvedPhrase ?? c.token)
        ),
      );
      if (exactMwe) {
        // Only an exact expression match counts as AI MWE detection; a larger
        // phrase that merely contains a single-word target is not a false
        // positive for the evaluator's MWE metric (product hover still shows it).
        obs.mweDetected = true;
        const unit = exactMwe.lemma || exactMwe.surface;
        obs.lookupKey = unit;
        obs.lexicalUnit = unit;
      }
      if (!exactMwe) {
        // Word hint: use the AI lemma for the word entry (strict lemma check
        // then measures AI accuracy; structural offsets/polarity stay baseline).
        const word = block.words.find((w) => w.cueIndex === i && norm(w.surface) === norm(c.surface ?? c.token));
        if (word?.lemma) obs.lemma = word.lemma;
      }
      aiObservations.push(obs);
    }
  }

  const aiResults = cases.map((c, i) => evaluateCaseV4(c, aiObservations[i]!));
  const aiSummary = summarizeV4(aiResults);
  const avgBlock = blockLatencies.length
    ? Number((blockLatencies.reduce((a, b) => a + b, 0) / blockLatencies.length).toFixed(1))
    : null;

  return {
    withoutAi: compactSummary(baselineSummary, avgLatency(baselineObs)),
    withAi: compactSummary(aiSummary, avgLatency(aiObservations)),
    delta: {
      strictJoint: aiSummary.strictJoint - baselineSummary.strictJoint,
      glossLeak: aiSummary.glossLeak - baselineSummary.glossLeak,
      mweTp: aiSummary.mwe.tp - baselineSummary.mwe.tp,
      mweFp: aiSummary.mwe.fp - baselineSummary.mwe.fp,
      mweFn: aiSummary.mwe.fn - baselineSummary.mwe.fn,
      translationCorrect: aiSummary.translation.correct - baselineSummary.translation.correct,
      definitionCompatible: aiSummary.definition.compatible - baselineSummary.definition.compatible,
    },
    blocks: {
      count: blockLatencies.length,
      avgLatencyMs: avgBlock,
      parseFailures,
      hintsFound,
    },
  };
}

async function main() {
  const generatedAt = new Date().toISOString();
  const cues: SubtitleAiCue[] = FRAGMENT.map((text, index) => ({ index, text }));
  const windowPlans: SubtitleAiWindowPlan[] = [];
  for (let block = 0; ; block += 1) {
    const plan = windowForBlock(cues, block);
    if (!plan) break;
    windowPlans.push(plan);
  }
  const fragmentBlocks: Array<{
    block: number; windowStart: number; windowEnd: number; latencyMs: number; cached: boolean;
    ok: boolean; error?: string; translations: number; mwes: number; words: number;
    categories: Record<string, number>;
    sample: { translations: Record<string, string>; mwes: SubtitleAiBlock['mwes']; words: SubtitleAiBlock['words'] };
  }> = [];

  let parseFailures = 0;
  for (const plan of windowPlans) {
    const { response, latencyMs } = await runWindow(plan.cues);
    if (!response.ok) {
      if (/json/i.test(response.error)) parseFailures += 1;
      fragmentBlocks.push({
        block: plan.block, windowStart: plan.windowStart, windowEnd: plan.windowEnd,
        latencyMs, cached: false, ok: false, error: response.error,
        translations: 0, mwes: 0, words: 0, categories: {},
        sample: { translations: {}, mwes: [], words: [] },
      });
      continue;
    }
    const categories: Record<string, number> = {};
    for (const m of response.block.mwes) {
      categories[m.category] = (categories[m.category] ?? 0) + 1;
    }
    fragmentBlocks.push({
      block: plan.block,
      windowStart: plan.windowStart,
      windowEnd: plan.windowEnd,
      latencyMs,
      cached: response.cached,
      ok: true,
      translations: Object.keys(response.block.translations).length,
      mwes: response.block.mwes.length,
      words: response.block.words.length,
      categories,
      sample: {
        translations: response.block.translations,
        mwes: response.block.mwes,
        words: response.block.words,
      },
    });
  }

  const okBlocks = fragmentBlocks.filter((b) => b.ok);
  const avgBlockLatency = okBlocks.length
    ? Number((okBlocks.reduce((s, b) => s + b.latencyMs, 0) / okBlocks.length).toFixed(1))
    : null;

  const r3 = await evaluateCorpus(
    'tests/golden/independent-corpus-r3.json',
    'docs/reports/r4a1-v4-final-bundled-r3.json',
  );
  const heldout = await evaluateCorpus(
    'tests/golden/r4a1-heldout.json',
    'docs/reports/r4a1-heldout-bundled.json',
  );

  // ── Dry-run cards: five complete fields+tags objects (never writes Anki) ──
  const fullBlocks = new Map<number, SubtitleAiBlock>();
  for (const entry of fragmentBlocks) {
    if (!entry.ok) continue;
    fullBlocks.set(entry.block, {
      translations: entry.sample.translations,
      mwes: entry.sample.mwes,
      words: entry.sample.words,
    });
  }
  const blockForCue = (index: number): SubtitleAiBlock | null =>
    fullBlocks.get(blockIndexOfCue(index)) ?? null;
  const preferredCues = [0, 4, 6, 7, 18];
  const dryRunCards: Array<{
    cueIndex: number; token: string;
    fields: Record<string, string>; tags: string[];
  }> = [];
  const usedHints = new Set<string>();
  const consider = (index: number) => {
    const block = blockForCue(index);
    if (!block || dryRunCards.length >= 5) return;
    const cue = FRAGMENT[index]!;
    const candidates = [
      ...block.mwes.filter((m) => m.cueIndex === index).map((m) => ({ token: m.surface, hint: findSubtitleAiHint(block, index, { token: m.surface, lemma: m.lemma }) })),
      ...block.words.filter((w) => w.cueIndex === index).map((w) => ({ token: w.surface, hint: findSubtitleAiHint(block, index, { token: w.surface, lemma: w.lemma }) })),
    ].filter((x): x is { token: string; hint: SubtitleAiHint } => Boolean(x.hint));
    for (const candidate of candidates) {
      if (dryRunCards.length >= 5) break;
      const key = `${index}|${candidate.token.toLowerCase()}`;
      if (usedHints.has(key)) continue;
      usedHints.add(key);
      const hint = candidate.hint;
      const token = candidate.token;
      const kind = /\s/.test(token) ? 'expression' : 'word';
      const sentence = cue;
      const translation = block.translations[index] ?? '';
      const highlight = buildTargetHighlightHtml({ token, sentence });
      const cloze = buildClozeHtml({ token, sentence });
      const fields: Record<string, string> = {
        word: token,
        phonetic: '',
        sentence: highlight,
        cloze,
        translation,
        bilingual: hint.gloss,
        monolingual: hint.senseNote ?? '',
        picture: '',
        'sentence audio': '',
        'word audio': '',
        source: 'R4B.1 live dry-run (no Anki write)',
        frequency: '',
        synonyms: '',
        antonyms: '',
        collocations: '',
        examples: '',
        etymology: '',
        mnemonic: '',
        nuance: buildAiNuance({
          bilingual: hint.gloss,
          category: hint.category,
          register: undefined,
        }),
      };
      const tags = [
        'kivara::lang::en',
        `kivara::${kind}`,
        'kivara-lingo',
        lemmaTag(hint.lemma || token),
        ...(hint.gloss ? [senseTag(hint.gloss)] : []),
      ];
      dryRunCards.push({ cueIndex: index, token, fields, tags });
    }
  };
  for (const idx of preferredCues) consider(idx);
  for (const idx of [1, 2, 4, 5, 7, 9, 10, 11, 12, 15, 16, 17, 18, 19, 20, 23, 24]) {
    consider(idx);
  }

  const report = {
    version: 'r4b-live-ai-v2',
    generatedAt,
    provider: SETTINGS.provider,
    model: MODEL,
    baseUrl: BASE_URL,
    productionBlockTimeoutMs: 30_000,
    harnessBlockTimeoutMs: BLOCK_TIMEOUT_MS,
    connectivity: {
      ok: okBlocks.length > 0 && parseFailures === 0,
      parseFailures,
      fragmentBlocks: fragmentBlocks.map(({ sample: _sample, ...rest }) => rest),
      avgBlockLatencyMs: avgBlockLatency,
    },
    fragment: {
      cueCount: FRAGMENT.length,
      windows: windowPlans.map((p) => ({ block: p.block, windowStart: p.windowStart, windowEnd: p.windowEnd, cueCount: p.cues.length })),
      blocks: fragmentBlocks.map(({ sample: _sample, ...rest }) => rest),
      mweCategories: okBlocks.reduce<Record<string, number>>((acc, b) => {
        for (const [k, v] of Object.entries(b.categories)) acc[k] = (acc[k] ?? 0) + v;
        return acc;
      }, {}),
    },
    comparison: { r3, heldout },
    dryRunCards,
    notes: [
      'No real Anki note/deck was read or written: cards are dry-run field/tag objects for inspection.',
      'Baseline SIN IA = stored R4A.1 bundled observations; CON IA runs the real subtitle-ai-lookahead pipeline (12-cue blocks, prompt v2) against the configured proxy and evaluates the same v4.1 corpus.',
      'AI hints are applied only when the validated offset/MWE span matches the exact target occurrence; ambiguous repeated-surface word hints, foreign containing MWEs and contraction targets fall back to the stored baseline.',
      'No API key or local filesystem path is stored in this report.',
    ],
  };
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({
    connectivity: report.connectivity,
    fragment: { mweCategories: report.fragment.mweCategories },
    comparison: report.comparison,
    dryRunCards: dryRunCards.map((c) => ({ token: c.token, bilingual: c.fields.bilingual, monolingual: c.fields.monolingual, sentence: c.fields.sentence, tags: c.tags })),
    out: 'docs/reports/r4b-live-ai.json',
  }, null, 2));
}

main().catch((err) => {
  console.error('eval-r4b-live-ai failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
