import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  sendMessage: vi.fn(),
}));

vi.mock('webext-bridge/content-script', () => ({
  sendMessage: (...args: unknown[]) => h.sendMessage(...args),
}));

import { useSubtitleAiLookahead } from '../../src/content/ui/ai-lookahead';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import { clearTranslationCache, readTranslation } from '../../src/content/ui/translation-cache';

const cueList = Array.from({ length: 45 }, (_, i) => ({ text: `Cue number ${i}.` }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function okResponse(index: number, text: string) {
  return {
    ok: true,
    cached: false,
    latencyMs: 5,
    block: {
      translations: { [index]: text },
      mwes: [],
      words: [],
    },
  };
}

let previousAi: ReturnType<typeof useKivaraStore.getState>['ai'];

beforeEach(() => {
  clearTranslationCache();
  h.sendMessage.mockReset();
  previousAi = useKivaraStore.getState().ai;
  useKivaraStore.setState({
    ai: {
      ...previousAi,
      provider: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:6660/v1',
      model: 'm',
      apiKey: '',
      preanalyzeSubtitles: true,
    },
  });
});

afterEach(() => {
  useKivaraStore.setState({ ai: previousAi });
});

describe('R4B useSubtitleAiLookahead driver', () => {
  it('requests current window first, one at a time, then ahead windows; remembers AI translations', async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    h.sendMessage
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    const { result } = renderHook(() => useSubtitleAiLookahead({
      cues: cueList,
      currentIndex: 25,
      episodeKey: 'ep-1',
      sourceLang: 'en',
      targetLang: 'es',
    }));

    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1));
    const firstReq = h.sendMessage.mock.calls[0]![1] as { cues: Array<{ index: number }> };
    expect(firstReq.cues[0]!.index).toBe(18);
    expect(firstReq.cues.at(-1)!.index).toBe(39);
    expect(h.sendMessage.mock.calls[0]![0]).toBe('SUBTITLE_AI_ANALYZE_WINDOW');

    first.resolve(okResponse(25, 'Traducción IA'));
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(2));
    const secondReq = h.sendMessage.mock.calls[1]![1] as { cues: Array<{ index: number }> };
    expect(secondReq.cues[0]!.index).toBe(38);
    expect(secondReq.cues.at(-1)!.index).toBe(44);
    await waitFor(() => expect(readTranslation('Cue number 25.', 'en', 'es')).toBe('Traducción IA'));
    await waitFor(() => expect(result.current.getBlock(25)?.translations[25]).toBe('Traducción IA'));

    second.resolve(okResponse(40, 'Otra IA'));
    await waitFor(() => expect(result.current.getBlock(40)?.translations[40]).toBe('Otra IA'));
  });

  it('drops queued old windows when a far seek changes the current block', async () => {
    const first = deferred<unknown>();
    h.sendMessage.mockImplementationOnce(() => first.promise);
    const { rerender } = renderHook(
      ({ currentIndex }: { currentIndex: number }) => useSubtitleAiLookahead({
        cues: cueList,
        currentIndex,
        episodeKey: 'ep-1',
        sourceLang: 'en',
        targetLang: 'es',
      }),
      { initialProps: { currentIndex: 2 } },
    );
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1));
    expect((h.sendMessage.mock.calls[0]![1] as { cues: Array<{ index: number }> }).cues[0]!.index).toBe(0);

    const second = deferred<unknown>();
    h.sendMessage.mockImplementationOnce(() => second.promise);
    rerender({ currentIndex: 44 });
    // The in-flight old window finishes; the next request is the NEW block, never block 1.
    first.resolve(okResponse(2, 'Vieja'));
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(2));
    const nextCues = (h.sendMessage.mock.calls[1]![1] as { cues: Array<{ index: number }> }).cues;
    expect(nextCues[0]!.index).toBe(38);
    expect(nextCues.at(-1)!.index).toBe(44);
    second.resolve(okResponse(44, 'Nueva'));
    await waitFor(() => expect(readTranslation('Cue number 44.', 'en', 'es')).toBe('Nueva'));
  });

  it('ignores an in-flight answer from a previous episode and drains the new one', async () => {
    const oldReq = deferred<unknown>();
    h.sendMessage.mockImplementationOnce(() => oldReq.promise);
    const { rerender } = renderHook(
      ({ episodeKey, cues }: { episodeKey: string; cues: Array<{ text: string }> }) =>
        useSubtitleAiLookahead({
          cues, currentIndex: 0, episodeKey, sourceLang: 'en', targetLang: 'es',
        }),
      { initialProps: { episodeKey: 'ep-1', cues: cueList } },
    );
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1));

    const nextReq = deferred<unknown>();
    h.sendMessage.mockImplementationOnce(() => nextReq.promise);
    const newCues = Array.from({ length: 3 }, (_, i) => ({ text: `New episode line ${i}.` }));
    rerender({ episodeKey: 'ep-2', cues: newCues });
    oldReq.resolve(okResponse(0, 'Vieja traducción'));
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(2));
    expect((h.sendMessage.mock.calls[1]![1] as { cues: Array<{ text: string }> }).cues[0]!.text)
      .toBe('New episode line 0.');
    expect(readTranslation('Cue number 0.', 'en', 'es')).toBeNull();
    nextReq.resolve({
      ok: true, cached: false, latencyMs: 2,
      block: { translations: { 0: 'Nueva escena' }, mwes: [], words: [] },
    });
    await waitFor(() => expect(readTranslation('New episode line 0.', 'en', 'es')).toBe('Nueva escena'));
  });

  it('degrades silently on a provider error and does not loop forever', async () => {
    h.sendMessage.mockResolvedValue({ ok: false, error: 'timeout' });
    const { result } = renderHook(() => useSubtitleAiLookahead({
      cues: cueList.slice(0, 2),
      currentIndex: 0,
      episodeKey: 'ep-err',
      sourceLang: 'en',
      targetLang: 'es',
    }));
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.blocks.size).toBe(0);
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
  });
});
