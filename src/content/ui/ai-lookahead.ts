/**
 * R4B — content-side subtitle AI lookahead driver.
 *
 * Sliding windows (20 new cues + 2 overlap) are requested from the service
 * worker ONE AT A TIME, always current-playhead window first, then up to 3
 * blocks ahead. Changing video/track or far seeking drops queued stale
 * windows; results from another episode/provider are ignored. Cached blocks
 * paint in 0 ms and AI translations go into the shared translation cache with
 * priority over MT.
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

interface LookaheadArgs {
  cues: readonly { text: string }[];
  currentIndex: number;
  episodeKey: string;
  sourceLang: string;
  targetLang: string;
}

interface LookaheadState {
  episodeKey: string;
  settingsKey: string;
  queue: SubtitleAiWindowPlan[];
  queued: Set<string>;
  running: boolean;
  completed: Set<string>;
  attempted: Set<string>;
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

function settingsKeyOf(ai: AiSettings): string {
  const provider: AiProvider = ai.provider;
  return [provider, ai.model ?? '', ai.baseUrl ?? '', ai.apiFormat ?? '', ai.preanalyzeSubtitles === false ? '0' : '1'].join('|');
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

export function useSubtitleAiLookahead(args: LookaheadArgs): {
  blocks: ReadonlyMap<number, SubtitleAiBlock>;
  getBlock: (cueIndex: number) => SubtitleAiBlock | null;
  getHint: (cueIndex: number, lookup: { token?: string; lookupToken?: string; lemma?: string }) => SubtitleAiHint | null;
} {
  const ai = useKivaraStore((s) => s.ai);
  const settingsKey = settingsKeyOf(ai);
  const enabled = aiConfigured(ai) && ai.preanalyzeSubtitles !== false;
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
    queue: [],
    queued: new Set(),
    running: false,
    completed: new Set(),
    attempted: new Set(),
    blocks: new Map(),
  });
  const drainRef = useRef<() => Promise<void>>(async () => {});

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
          if (state.completed.has(sig) || state.attempted.has(sig)) continue;
          const requestEpisode = state.episodeKey;
          const requestSettings = state.settingsKey;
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
          // The episode/provider changed while this call was in flight: ignore
          // the answer (the new episode has its own queue/generation).
          if (state.episodeKey !== requestEpisode || state.settingsKey !== requestSettings) continue;
          state.attempted.add(sig);
          if (!response?.ok) continue; // silent degradation
          state.completed.add(sig);
          // Replace the Map so React consumers get a new identity (memoisable).
          state.blocks = new Map(state.blocks);
          const changed = mergeBlockInto(state.blocks, plan, response.block);
          for (const cue of plan.cues) {
            const translation = response.block.translations[cue.index];
            const cueText = live.current.cues[cue.index]?.text;
            if (translation && cueText) {
              rememberAiTranslation(
                cueTranslationText(cueText),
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

  // Reset when episode/track or AI provider/model changes.
  useEffect(() => {
    const state = stateRef.current;
    const episodeChanged = state.episodeKey !== args.episodeKey;
    if (!episodeChanged && state.settingsKey === settingsKey) return;
    state.episodeKey = args.episodeKey;
    state.settingsKey = settingsKey;
    state.queue = [];
    state.queued.clear();
    state.completed.clear();
    state.attempted.clear();
    state.blocks = new Map();
    setVersion((v) => v + 1);
    // episodeChanged false means only settings changed: clear blocks above.
    void episodeChanged;
  }, [args.episodeKey, settingsKey]);

  useEffect(() => {
    const state = stateRef.current;
    if (state.episodeKey !== args.episodeKey || state.settingsKey !== settingsKey) return;
    if (!enabled || args.cues.length === 0) return;

    const current = windowForCue(args.cues, args.currentIndex);
    if (!current) return;
    const currentBlock = blockIndexOfCue(args.currentIndex);
    const ahead = planAheadWindows(args.cues, args.currentIndex, SUBTITLE_AI_MAX_AHEAD_BLOCKS);
    const wanted = [current, ...ahead];

    // A far seek drops queued windows from the old area; the current window is
    // always first. In-flight work is allowed to finish and warm the cache.
    const wantedBlocks = new Set(wanted.map((p) => p.block));
    state.queue = state.queue.filter((p) => wantedBlocks.has(p.block) && !state.completed.has(planSignature(p)) && !state.attempted.has(planSignature(p)));
    state.queued = new Set(state.queue.map(planSignature));
    for (const plan of wanted) {
      const sig = planSignature(plan);
      if (state.completed.has(sig) || state.attempted.has(sig) || state.queued.has(sig)) continue;
      state.queue.push(plan);
      state.queued.add(sig);
    }
    // Order: current block first, then ahead blocks (queue insert can be out of order after filter).
    state.queue.sort((a, b) => {
      const ac = a.block === currentBlock ? 0 : 1;
      const bc = b.block === currentBlock ? 0 : 1;
      return ac - bc || a.block - b.block;
    });
    if (state.queue.length > 0) void drainRef.current();
  }, [args.cues, args.currentIndex, args.episodeKey, enabled, settingsKey]);

  const blocks = stateRef.current.blocks;
  return useMemo(() => ({
    blocks,
    getBlock: (cueIndex: number) => blocks.get(cueIndex) ?? null,
    getHint: (cueIndex: number, lookup: { token?: string; lookupToken?: string; lemma?: string }) =>
      findSubtitleAiHint(blocks.get(cueIndex) ?? null, cueIndex, lookup),
  }), [blocks]);
}
