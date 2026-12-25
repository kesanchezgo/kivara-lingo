/**
 * R4B — content-side subtitle AI lookahead driver.
 *
 * Sliding windows (12 new cues + 2 overlap) are requested from the service
 * worker ONE AT A TIME, always current-playhead window first, then up to 3
 * blocks ahead. Changing video/track/languages or far seeking drops queued
 * stale windows; results from another episode/provider are ignored. Cached
 * blocks paint in 0 ms and AI translations go into the shared translation
 * cache with priority over MT. Failed blocks cool down 60 s and retry up to
 * twice so a transient proxy failure never blacklists the episode forever.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { sendMessage } from 'webext-bridge/content-script';
import { aiConfigured } from '../../shared/ai-configured';
import type { AiProvider, AiSettings } from '../../shared/types';
import { useKivaraStore } from '../../shared/use-kivara-store';
import {
  blockIndexOfCue,
  findSubtitleAiHint,
  planAheadWindows,
  SUBTITLE_AI_MAX_AHEAD_BLOCKS,
  windowForCue,
  type SubtitleAiBlock,
  type SubtitleAiHint,
  type SubtitleAiMwe,
  type SubtitleAiWindowPlan,
  type SubtitleAiWindowResponse,
  type SubtitleAiWord,
} from '../../shared/subtitle-ai';
import { cueTranslationText } from './cue-lines';
import { rememberAiTranslation } from './translation-cache';

const RETRY_COOLDOWN_MS = 60_000;
const MAX_BLOCK_RETRIES = 2;

interface LookaheadArgs {
  cues: readonly { text: string }[];
  currentIndex: number;
  episodeKey: string;
  sourceLang: string;
  targetLang: string;
}

interface RetryEntry {
  failures: number;
  nextAt: number;
}

interface LookaheadState {
  episodeKey: string;
  settingsKey: string;
  sourceLang: string;
  targetLang: string;
  queue: SubtitleAiWindowPlan[];
  queued: Set<string>;
  running: boolean;
  completed: Set<string>;
  retries: Map<string, RetryEntry>;
  blocks: Map<number, SubtitleAiBlock>;
}

function planSignature(plan: SubtitleAiWindowPlan): string {
  let hash = 5381;
  const text = plan.cues.map((c) => `${c.index}:${c.text}`).join('\n');
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return `${plan.windowStart}:${plan.windowEnd}:${(hash >>> 0).toString(16)}`;
}

function sameLang(a: string, b: string): boolean {
  return a.slice(0, 2).toLowerCase() === b.slice(0, 2).toLowerCase();
}

function settingsKeyOf(ai: AiSettings): string {
  const provider: AiProvider = ai.provider;
  return [provider, ai.model ?? '', ai.baseUrl ?? '', ai.apiFormat ?? '', ai.preanalyzeSubtitles === false ? '0' : '1'].join('|');
}

function canAttempt(state: LookaheadState, sig: string, now: number): boolean {
  if (state.completed.has(sig)) return false;
  const entry = state.retries.get(sig);
  if (!entry) return true;
  if (entry.failures > MAX_BLOCK_RETRIES) return false;
  return now >= entry.nextAt;
}

function noteFailure(state: LookaheadState, sig: string, now: number): number | null {
  const failures = (state.retries.get(sig)?.failures ?? 0) + 1;
  const nextAt = now + RETRY_COOLDOWN_MS;
  state.retries.set(sig, { failures, nextAt });
  return failures <= MAX_BLOCK_RETRIES ? nextAt : null;
}

function mergeBlockInto(
  blocks: Map<number, SubtitleAiBlock>,
  plan: SubtitleAiWindowPlan,
  incoming: SubtitleAiBlock,
): boolean {
  let changed = false;
  for (const cue of plan.cues) {
    const prev = blocks.get(cue.index);
    const translation = incoming.translations[cue.index];
    const newMwes = incoming.mwes.filter((m) => m.cueIndex === cue.index);
    const newWords = incoming.words.filter((w) => w.cueIndex === cue.index);
    const mwes: SubtitleAiMwe[] = [...(prev?.mwes ?? [])];
    for (const mwe of newMwes) {
      const key = `${mwe.surface.toLowerCase()}|${mwe.category}|${mwe.gloss.toLowerCase()}`;
      if (!mwes.some((x) => `${x.surface.toLowerCase()}|${x.category}|${x.gloss.toLowerCase()}` === key)) {
        mwes.push(mwe);
        changed = true;
      }
    }
    const words: SubtitleAiWord[] = [...(prev?.words ?? [])];
    for (const word of newWords) {
      const key = `${word.surface.toLowerCase()}|${word.gloss.toLowerCase()}`;
      if (!words.some((x) => `${x.surface.toLowerCase()}|${x.gloss.toLowerCase()}` === key)) {
        words.push(word);
        changed = true;
      }
    }
    if (translation && prev?.translations[cue.index] !== translation) changed = true;
    if (
      translation
      || mwes.length !== (prev?.mwes.length ?? 0)
      || words.length !== (prev?.words.length ?? 0)
    ) {
      blocks.set(cue.index, {
        translations: {
          ...(prev?.translations ?? {}),
          ...(translation ? { [cue.index]: translation } : {}),
        },
        mwes,
        words,
      });
    }
  }
  return changed;
}

/**
 * Pick the AI block for a save: prefer the cue at `preferredIndex` only when
 * its text matches the saved sentence; otherwise use the nearest exact cue
 * match. If no cue matches, return NO block (never inherit another cue's AI).
 */
export function resolveAiCueForSentence(
  cues: readonly { text: string }[],
  blocks: ReadonlyMap<number, SubtitleAiBlock>,
  preferredIndex: number,
  sentence: string,
): { cueIndex: number; block: SubtitleAiBlock | null } {
  const normalize = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();
  const wanted = normalize(sentence);
  if (!wanted || cues.length === 0) return { cueIndex: -1, block: null };
  const anchor = preferredIndex >= 0 && preferredIndex < cues.length ? preferredIndex : 0;
  if (cues[anchor] && normalize(cues[anchor]!.text) === wanted) {
    return { cueIndex: anchor, block: blocks.get(anchor) ?? null };
  }
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < cues.length; i += 1) {
    if (normalize(cues[i]!.text) !== wanted) continue;
    const distance = Math.abs(i - anchor);
    if (distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  }
  if (best === -1) return { cueIndex: -1, block: null };
  return { cueIndex: best, block: blocks.get(best) ?? null };
}

export function useSubtitleAiLookahead(args: LookaheadArgs): {
  blocks: ReadonlyMap<number, SubtitleAiBlock>;
  getBlock: (cueIndex: number) => SubtitleAiBlock | null;
  getHint: (
    cueIndex: number,
    lookup: {
      token?: string;
      lookupToken?: string;
      lemma?: string;
      offset?: { start: number; end: number };
    },
  ) => SubtitleAiHint | null;
} {
  const ai = useKivaraStore((s) => s.ai);
  const settingsKey = settingsKeyOf(ai);
  const enabled = aiConfigured(ai)
    && ai.preanalyzeSubtitles !== false
    && !sameLang(args.sourceLang, args.targetLang);
  const [, setVersion] = useState(0);

  const live = useRef({
    cues: args.cues,
    currentIndex: args.currentIndex,
    episodeKey: args.episodeKey,
    sourceLang: args.sourceLang,
    targetLang: args.targetLang,
    settingsKey,
    enabled,
  });
  live.current = {
    cues: args.cues,
    currentIndex: args.currentIndex,
    episodeKey: args.episodeKey,
    sourceLang: args.sourceLang,
    targetLang: args.targetLang,
    settingsKey,
    enabled,
  };

  const stateRef = useRef<LookaheadState>({
    episodeKey: '',
    settingsKey: '',
    sourceLang: '',
    targetLang: '',
    queue: [],
    queued: new Set(),
    running: false,
    completed: new Set(),
    retries: new Map(),
    blocks: new Map(),
  });
  const drainRef = useRef<() => Promise<void>>(async () => {});
  const scheduleRef = useRef<() => void>(() => {});
  const wakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wakeAtRef = useRef<number | null>(null);

  const scheduleWakeRef = useRef<(at: number) => void>(() => {});
  scheduleWakeRef.current = (at: number) => {
    if (wakeTimerRef.current) {
      if (wakeAtRef.current != null && wakeAtRef.current <= at) return;
      clearTimeout(wakeTimerRef.current);
    }
    wakeAtRef.current = at;
    wakeTimerRef.current = setTimeout(() => {
      wakeTimerRef.current = null;
      wakeAtRef.current = null;
      scheduleRef.current();
    }, Math.max(0, at - Date.now()));
  };

  // Stable runner: always reads the live episode/settings identity, so a
  // new episode queued while an old request is in flight is drained by the
  // SAME loop (bounded concurrency = 1) without getting stuck.
  useEffect(() => {
    const state = stateRef.current;
    drainRef.current = async () => {
      if (state.running) return;
      state.running = true;
      try {
        while (state.queue.length > 0) {
          const plan = state.queue.shift()!;
          const sig = planSignature(plan);
          state.queued.delete(sig);
          if (!canAttempt(state, sig, Date.now())) continue;
          const requestEpisode = state.episodeKey;
          const requestSettings = state.settingsKey;
          const requestSource = state.sourceLang;
          const requestTarget = state.targetLang;
          const sourceLang = live.current.sourceLang;
          const targetLang = live.current.targetLang;
          let response: SubtitleAiWindowResponse | null = null;
          try {
            response = (await sendMessage(
              'SUBTITLE_AI_ANALYZE_WINDOW',
              { cues: plan.cues, sourceLang, targetLang },
              'background',
            )) as SubtitleAiWindowResponse;
          } catch {
            response = null;
          }
          // The episode/languages/provider changed while this call was in
          // flight: ignore the answer (the new identity has its own queue).
          if (
            state.episodeKey !== requestEpisode
            || state.settingsKey !== requestSettings
            || state.sourceLang !== requestSource
            || state.targetLang !== requestTarget
          ) {
            continue;
          }
          if (!response?.ok) {
            const retryAt = noteFailure(state, sig, Date.now());
            if (retryAt != null) scheduleWakeRef.current(retryAt);
            continue; // silent degradation + cooldown retry
          }
          state.retries.delete(sig);
          state.completed.add(sig);
          // Replace the Map so React consumers get a new identity (memoisable).
          state.blocks = new Map(state.blocks);
          const changed = mergeBlockInto(state.blocks, plan, response.block);
          for (const cue of plan.cues) {
            const translation = response.block.translations[cue.index];
            const liveText = live.current.cues[cue.index]?.text;
            if (translation && liveText !== undefined && liveText === cue.text) {
              rememberAiTranslation(
                cueTranslationText(liveText),
                sourceLang,
                targetLang,
                translation,
              );
            }
          }
          if (changed || Object.keys(response.block.translations).length > 0) {
            setVersion((v) => v + 1);
          }
        }
      } finally {
        state.running = false;
        // A queue pushed while the last request settled is picked up now.
        if (state.queue.length > 0) void drainRef.current();
      }
    };
  }, []);

  // Reset when episode/track, languages or AI provider/model changes.
  useEffect(() => {
    const state = stateRef.current;
    const changed = state.episodeKey !== args.episodeKey
      || state.settingsKey !== settingsKey
      || state.sourceLang !== args.sourceLang
      || state.targetLang !== args.targetLang;
    if (!changed) return;
    state.episodeKey = args.episodeKey;
    state.settingsKey = settingsKey;
    state.sourceLang = args.sourceLang;
    state.targetLang = args.targetLang;
    state.queue = [];
    state.queued.clear();
    state.completed.clear();
    state.retries.clear();
    state.blocks = new Map();
    if (wakeTimerRef.current) {
      clearTimeout(wakeTimerRef.current);
      wakeTimerRef.current = null;
      wakeAtRef.current = null;
    }
    setVersion((v) => v + 1);
  }, [args.episodeKey, args.sourceLang, args.targetLang, settingsKey]);

  useEffect(() => {
    const state = stateRef.current;
    scheduleRef.current = () => {
      const current = live.current;
      if (
        state.episodeKey !== current.episodeKey
        || state.settingsKey !== current.settingsKey
        || state.sourceLang !== current.sourceLang
        || state.targetLang !== current.targetLang
      ) {
        return;
      }
      if (!current.enabled || current.cues.length === 0) return;
      if (sameLang(current.sourceLang, current.targetLang)) return;
      const currentWindow = windowForCue(current.cues, current.currentIndex);
      if (!currentWindow) return;
      const currentBlock = blockIndexOfCue(current.currentIndex);
      const ahead = planAheadWindows(
        current.cues,
        current.currentIndex,
        SUBTITLE_AI_MAX_AHEAD_BLOCKS,
      );
      const wanted = [currentWindow, ...ahead];
      const wantedBlocks = new Set(wanted.map((p) => p.block));
      const now = Date.now();

      // A far seek drops queued windows from the old area; the current window
      // is always first. In-flight work is allowed to finish and warm cache.
      state.queue = state.queue.filter((p) => {
        if (!wantedBlocks.has(p.block)) return false;
        const sig = planSignature(p);
        if (state.queued.has(sig)) return true;
        return canAttempt(state, sig, now);
      });
      state.queued = new Set(state.queue.map(planSignature));
      let nextWake: number | null = null;
      for (const plan of wanted) {
        const sig = planSignature(plan);
        if (state.completed.has(sig) || state.queued.has(sig)) continue;
        const retry = state.retries.get(sig);
        if (retry) {
          if (retry.failures > MAX_BLOCK_RETRIES) continue;
          if (retry.nextAt > now) {
            nextWake = nextWake == null ? retry.nextAt : Math.min(nextWake, retry.nextAt);
            continue;
          }
        }
        state.queue.push(plan);
        state.queued.add(sig);
      }
      // Order: current block first, then ahead blocks.
      state.queue.sort((a, b) => {
        const ac = a.block === currentBlock ? 0 : 1;
        const bc = b.block === currentBlock ? 0 : 1;
        return ac - bc || a.block - b.block;
      });
      if (nextWake != null) scheduleWakeRef.current(nextWake);
      if (state.queue.length > 0) void drainRef.current();
    };
    scheduleRef.current();
  }, [
    args.cues,
    args.currentIndex,
    args.episodeKey,
    args.sourceLang,
    args.targetLang,
    enabled,
    settingsKey,
  ]);

  useEffect(() => () => {
    if (wakeTimerRef.current) {
      clearTimeout(wakeTimerRef.current);
      wakeTimerRef.current = null;
      wakeAtRef.current = null;
    }
  }, []);

  const blocks = stateRef.current.blocks;
  return useMemo(() => ({
    blocks,
    getBlock: (cueIndex: number) => blocks.get(cueIndex) ?? null,
    getHint: (
      cueIndex: number,
      lookup: {
        token?: string;
        lookupToken?: string;
        lemma?: string;
        offset?: { start: number; end: number };
      },
    ) => findSubtitleAiHint(blocks.get(cueIndex) ?? null, cueIndex, lookup),
  }), [blocks]);
}
