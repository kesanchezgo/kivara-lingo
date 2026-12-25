/**
 * R4B — subtitle AI pre-analysis (lookahead) service.
 *
 * One window (12 new cues + 2 overlap) travels in one `callAiJson` call with
 * the INPUT-as-data contract. Results are strictly validated against the ORIGINAL
 * cue texts and cached for 30 days in IndexedDB `subtitle_ai_cache`, keyed by
 * hash(cues)+langs+provider+model+promptVersion. Concurrent identical windows
 * share one in-flight call; failures degrade silently to `{ ok:false }`.
 */
import { getDB } from '../shared/db';
import { normalizeTtlDays } from '../shared/cache-ttl';
import { extractJsonBlock } from '../shared/ai-json';
import { aiConfigured } from '../shared/ai-configured';
import {
  buildSubtitleAiInput,
  buildSubtitleAiSystemPrompt,
  SUBTITLE_AI_PROMPT_VERSION,
  SUBTITLE_AI_TIMEOUT_MS,
  SUBTITLE_AI_TTL_DAYS,
  subtitleAiCacheKey,
  validateSubtitleAiBlock,
  type SubtitleAiCue,
  type SubtitleAiWindowRequest,
  type SubtitleAiWindowResponse,
} from '../shared/subtitle-ai';
import { callAiJson } from './ai-providers';
import { getAiSettings } from './ai-enrich';

const inflight = new Map<string, Promise<SubtitleAiWindowResponse>>();
const MAX_CUES = 15;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Optional dependency injection for the offline/live benchmark harness. The
 * service worker calls `analyzeSubtitleWindow(req)` with no deps and gets the
 * real settings + IndexedDB cache; Node scripts can provide settings and a
 * memory cache without chrome or IndexedDB.
 */
export interface SubtitleAiLookaheadDeps {
  settings?: import('../shared/types').AiSettings;
  callJson?: typeof callAiJson;
  cacheGet?: (key: string) => Promise<{ data: unknown; expiresAt: number } | undefined>;
  cachePut?: (row: {
    key: string; provider: string; model: string; sourceLang: string; targetLang: string;
    promptVersion: number; data: unknown; expiresAt: number; createdAt: number;
  }) => Promise<void>;
  /** Override the per-block timeout (production default: 30 s). */
  timeoutMs?: number;
}

function normalizeCues(raw: unknown): SubtitleAiCue[] {
  if (!Array.isArray(raw)) return [];
  const out: SubtitleAiCue[] = [];
  const seen = new Set<number>();
  for (const entry of raw.slice(0, MAX_CUES)) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as { index?: unknown; text?: unknown };
    const index = typeof item.index === 'number' ? item.index : Number(item.index);
    const text = typeof item.text === 'string' ? item.text : '';
    if (!Number.isInteger(index) || index < 0 || seen.has(index) || !text.trim()) continue;
    seen.add(index);
    out.push({ index, text });
  }
  return out.sort((a, b) => a.index - b.index);
}

export async function analyzeSubtitleWindow(
  req: SubtitleAiWindowRequest,
  deps: SubtitleAiLookaheadDeps = {},
): Promise<SubtitleAiWindowResponse> {
  const cues = normalizeCues(req?.cues);
  if (cues.length === 0) return { ok: false, error: 'Empty subtitle window' };
  const sourceLang = String(req?.sourceLang ?? 'en');
  const targetLang = String(req?.targetLang ?? 'es');
  if (sourceLang.slice(0, 2) === targetLang.slice(0, 2)) {
    return { ok: false, error: 'same-language' };
  }

  const settings = deps.settings ?? (await getAiSettings());
  if (settings.provider === 'disabled' || !aiConfigured(settings)) {
    return { ok: false, error: 'AI disabled' };
  }
  if (settings.preanalyzeSubtitles === false) {
    return { ok: false, error: 'Subtitle pre-analysis disabled' };
  }
  const model = settings.model.trim();
  if (!model) return { ok: false, error: 'Model id missing' };

  const key = subtitleAiCacheKey({
    cues,
    sourceLang,
    targetLang,
    provider: settings.provider,
    model,
    baseUrl: settings.baseUrl,
    promptVersion: SUBTITLE_AI_PROMPT_VERSION,
  });

  const now = Date.now();
  try {
    const row = deps.cacheGet
      ? await deps.cacheGet(key)
      : await getDB().subtitle_ai_cache.get(key);
    if (row && row.expiresAt > now) {
      const validated = validateSubtitleAiBlock(row.data, cues);
      if (validated.ok) {
        return { ok: true, block: validated.block, cached: true, latencyMs: 0 };
      }
    }
  } catch (err) {
    console.warn('[Kivara Lingo] subtitle_ai_cache read failed', err);
  }

  const existing = inflight.get(key);
  if (existing) return existing;

  const work = (async (): Promise<SubtitleAiWindowResponse> => {
    const started = Date.now();
    const callFn = deps.callJson ?? callAiJson;
    const result = await callFn(
      {
        system: buildSubtitleAiSystemPrompt(sourceLang, targetLang),
        input: buildSubtitleAiInput({ cues, sourceLang, targetLang }),
        temperature: 0.2,
        maxTokens: 2400,
        timeoutMs: deps.timeoutMs ?? SUBTITLE_AI_TIMEOUT_MS,
        // Structured JSON task: skip hidden reasoning on reasoning models so
        // a 12-cue block fits the 30 s budget and max_tokens is spent on JSON.
        reasoningEffort: 'none',
      },
      settings,
    );
    if (!result.ok) return { ok: false, error: result.error };

    let parsed: unknown;
    try {
      parsed = JSON.parse(extractJsonBlock(result.text));
    } catch {
      return { ok: false, error: 'invalid-json' };
    }
    const validated = validateSubtitleAiBlock(parsed, cues);
    if (!validated.ok) return { ok: false, error: validated.error };

    const latencyMs = Date.now() - started;
    const createdAt = Date.now();
    const ttlDays = normalizeTtlDays(settings.cacheTtlDays, SUBTITLE_AI_TTL_DAYS);
    try {
      const row = {
        key,
        provider: settings.provider,
        model,
        sourceLang: sourceLang.slice(0, 2),
        targetLang: targetLang.slice(0, 2),
        promptVersion: SUBTITLE_AI_PROMPT_VERSION,
        data: validated.block,
        expiresAt: createdAt + ttlDays * DAY_MS,
        createdAt,
      };
      if (deps.cachePut) {
        await deps.cachePut(row);
      } else {
        const db = getDB();
        await db.subtitle_ai_cache.put(row);
        // Best-effort housekeeping of expired rows (no blocking).
        void db.subtitle_ai_cache.where('expiresAt').belowOrEqual(createdAt).delete().catch(() => {});
      }
    } catch (err) {
      console.warn('[Kivara Lingo] subtitle_ai_cache write failed', err);
    }
    return { ok: true, block: validated.block, cached: false, latencyMs };
  })();

  inflight.set(key, work);
  try {
    return await work;
  } finally {
    inflight.delete(key);
  }
}
