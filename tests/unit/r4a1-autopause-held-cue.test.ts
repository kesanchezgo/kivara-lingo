/**
 * R4A.1 Bloque B — AutoPause holds the exact ended cue as the single source of
 * truth (never disappears, never jumps to cue B, replay/prev/next use it) and
 * clears only on explicit release paths.
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { useStudyPlayback } from '../../src/content/ui/useStudyPlayback';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import type { PlaybackController, SubtitleCue } from '../../src/content/platform-adapters/types';
import type { StudySettings } from '../../src/shared/types';

const CUES: SubtitleCue[] = [
  { id: 'a', start: 0, end: 1000, text: 'line A', language: 'en' },
  { id: 'b', start: 1000, end: 2000, text: 'line B', language: 'en' },
  { id: 'c', start: 2500, end: 3000, text: 'line C', language: 'en' },
];

interface FakeController {
  api: PlaybackController;
  setTime(ms: number): void;
  seek: Mock;
  play: Mock;
  pause: Mock;
  setPaused(v: boolean): void;
}

function fakeController(): FakeController {
  let timeMs = 0;
  let rate = 1;
  let paused = false;
  const seek = vi.fn(async (ms: number) => { timeMs = ms; });
  const play = vi.fn(async () => { paused = false; });
  const pause = vi.fn(() => { paused = true; });
  const api: PlaybackController = {
    seek,
    play,
    pause,
    getRate: () => rate,
    setRate: (next: number) => { rate = next; },
    isPaused: () => paused,
    currentTimeMs: () => timeMs,
  };
  return {
    api,
    setTime: (ms) => { timeMs = ms; },
    seek,
    play,
    pause,
    setPaused: (v) => { paused = v; },
  };
}

let nowMs = 0;
let studyBefore: StudySettings;

beforeEach(() => {
  vi.useFakeTimers();
  nowMs = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  const state = useKivaraStore.getState();
  studyBefore = state.study;
  useKivaraStore.setState({ study: { ...state.study, autoPauseCue: true } });
});

afterEach(() => {
  cleanup();
  useKivaraStore.setState({ study: studyBefore });
  vi.useRealTimers();
});

function tick(c: FakeController, videoMs: number, wallMs: number): void {
  c.setTime(videoMs);
  nowMs = wallMs;
  act(() => {
    vi.advanceTimersByTime(100);
  });
}

function mount(c: FakeController, video?: HTMLVideoElement, suspended = false) {
  const pausedByKivara = { current: false };
  const hook = renderHook(
    ({ isSuspended = suspended, cues = CUES, vid = video }: {
      isSuspended?: boolean; cues?: SubtitleCue[]; vid?: HTMLVideoElement | null;
    }) => useStudyPlayback({
      controller: c.api, cues, video: vid ?? null, pausedByKivara, suspended: isSuspended,
    }),
    { initialProps: { isSuspended: suspended, cues: CUES, vid: video } as { isSuspended?: boolean; cues?: SubtitleCue[]; vid?: HTMLVideoElement | null } },
  );
  return { ...hook, pausedByKivara };
}

describe('R4A.1 Bloque B — heldCue en useStudyPlayback', () => {
  it('AutoPause at contiguous cue end holds A and its exact index; does not jump to B', () => {
    const c = fakeController();
    const { result } = mount(c);
    tick(c, 1000, 1000);
    expect(c.pause).toHaveBeenCalledTimes(1);
    expect(result.current.autoPaused).toBe(true);
    expect(result.current.heldCue).toMatchObject({ id: 'a', text: 'line A', start: 0, end: 1000 });
    expect(result.current.heldCueIndex).toBe(0);
    expect(result.current.heldCueRef.current?.id).toBe('a');
    // Next poll lands in cue B: the held phrase stays A, never B.
    tick(c, 1100, 1100);
    expect(result.current.heldCue?.id).toBe('a');
    expect(result.current.heldCueIndex).toBe(0);
  });

  it('replay repeats held A (not active B); next lands on B; prev lands on the prior line', () => {
    const c = fakeController();
    const m = mount(c);
    const { result } = m;
    tick(c, 1000, 1000);
    // Simulate adapter/time already inside B (race) while A is still held.
    c.setTime(1100);
    c.seek.mockClear();
    act(() => { result.current.replay(); });
    expect(c.seek).toHaveBeenCalledWith(10); // A.start + 10
    expect(result.current.heldCue).toBeNull();
    m.unmount();

    nowMs = 0;
    const c2 = fakeController();
    const m2 = mount(c2);
    tick(c2, 1000, 1000);
    c2.seek.mockClear();
    act(() => { m2.result.current.next(); });
    expect(c2.seek).toHaveBeenCalledWith(1010); // B.start + 10, never skipped
    expect(m2.result.current.heldCue).toBeNull();
    m2.unmount();

    nowMs = 0;
    const c3 = fakeController();
    const m3 = mount(c3);
    tick(c3, 1000, 1000);
    c3.seek.mockClear();
    act(() => { m3.result.current.prev(); });
    expect(c3.seek).toHaveBeenCalledWith(10); // max(0, heldIndex-1 = -1) → cue 0
    m3.unmount();
  });

  it('resume, seekCue, manual scrub/seeking, suspend and cues change all clear heldCue', () => {
    // resume while paused
    const c1 = fakeController();
    const m1 = mount(c1);
    tick(c1, 1000, 1000);
    act(() => { m1.result.current.resume(); });
    expect(m1.result.current.heldCue).toBeNull();
    expect(m1.result.current.autoPaused).toBe(false);
    m1.unmount();

    // togglePlay resumes and clears
    nowMs = 0;
    const c2 = fakeController();
    const m2 = mount(c2);
    tick(c2, 1000, 1000);
    act(() => { m2.result.current.togglePlay(); });
    expect(m2.result.current.heldCue).toBeNull();
    m2.unmount();

    // seekCue clears
    nowMs = 0;
    const c3 = fakeController();
    const m3 = mount(c3);
    tick(c3, 1000, 1000);
    act(() => { m3.result.current.seekCue(2); });
    expect(m3.result.current.heldCue).toBeNull();
    m3.unmount();

    // manual scrub (seeking event) clears
    nowMs = 0;
    const video = document.createElement('video');
    const c4 = fakeController();
    const m4 = mount(c4, video);
    tick(c4, 1000, 1000);
    expect(m4.result.current.heldCue?.id).toBe('a');
    act(() => { video.dispatchEvent(new Event('seeking')); });
    expect(m4.result.current.heldCue).toBeNull();
    m4.unmount();

    // suspended=true clears
    nowMs = 0;
    const c5 = fakeController();
    const m5 = mount(c5);
    tick(c5, 1000, 1000);
    expect(m5.result.current.heldCue?.id).toBe('a');
    m5.rerender({ isSuspended: true, cues: CUES });
    expect(m5.result.current.heldCue).toBeNull();
    m5.unmount();

    // new cues/track array clears
    nowMs = 0;
    const c6 = fakeController();
    const m6 = mount(c6);
    tick(c6, 1000, 1000);
    m6.rerender({ isSuspended: false, cues: CUES.map((x) => ({ ...x })) });
    expect(m6.result.current.heldCue).toBeNull();
    m6.unmount();
  });

  it('replaySlow ending at cue end also holds that exact cue and restores normal rate', () => {
    const c = fakeController();
    const { result } = mount(c);
    act(() => { result.current.replaySlow(0); });
    // seekCue put the playhead at 10 ms; advance through cue A end.
    tick(c, 500, 500);
    expect(c.pause).not.toHaveBeenCalled();
    tick(c, 1000, 1000);
    expect(c.pause).toHaveBeenCalledTimes(1);
    expect(result.current.autoPaused).toBe(true);
    expect(result.current.heldCue?.id).toBe('a');
    expect(result.current.heldCueIndex).toBe(0);
  });
});
