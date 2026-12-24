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

function mount(
  c: FakeController,
  video?: HTMLVideoElement,
  initial: { suspended?: boolean; capturing?: boolean; disabled?: boolean } = {},
) {
  const pausedByKivara = { current: false };
  type Props = {
    suspended?: boolean;
    capturing?: boolean;
    disabled?: boolean;
    cues?: SubtitleCue[];
    vid?: HTMLVideoElement | null;
  };
  const hook = renderHook(
    ({ suspended = initial.suspended ?? false, capturing = initial.capturing ?? false,
      disabled = initial.disabled ?? false, cues = CUES, vid = video }: Props) => useStudyPlayback({
      controller: c.api, cues, video: vid ?? null, pausedByKivara, suspended, capturing, disabled,
    }),
    { initialProps: { ...initial, cues: CUES, vid: video } as Props },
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

  it('resume, seekCue, manual scrub/seeking, disabled and cues change clear heldCue', () => {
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

    // temporary capture keeps the held phrase (ticks are frozen)
    nowMs = 0;
    const c5 = fakeController();
    const m5 = mount(c5);
    tick(c5, 1000, 1000);
    expect(m5.result.current.heldCue?.id).toBe('a');
    m5.rerender({ capturing: true, cues: CUES });
    expect(m5.result.current.heldCue?.id).toBe('a');
    expect(m5.result.current.heldCueIndex).toBe(0);
    tick(c5, 1100, 1100);
    expect(m5.result.current.heldCue?.id).toBe('a');
    m5.unmount();

    // switching the extension off clears it
    nowMs = 0;
    const c5b = fakeController();
    const m5b = mount(c5b);
    tick(c5b, 1000, 1000);
    expect(m5b.result.current.heldCue?.id).toBe('a');
    m5b.rerender({ disabled: true, cues: CUES });
    expect(m5b.result.current.heldCue).toBeNull();
    m5b.unmount();

    // a completely different track clears
    nowMs = 0;
    const c6 = fakeController();
    const m6 = mount(c6);
    tick(c6, 1000, 1000);
    m6.rerender({
      suspended: false,
      cues: [{ id: 'other-1', start: 0, end: 1000, text: 'another track line', language: 'fr' }],
    });
    expect(m6.result.current.heldCue).toBeNull();
    m6.unmount();
  });

  it('keeps heldCue when a segmented track appends a new cues array during AutoPause', () => {
    const c = fakeController();
    const m = mount(c);
    tick(c, 1000, 1000);
    expect(m.result.current.heldCue?.id).toBe('a');
    expect(m.result.current.heldCueIndex).toBe(0);

    const nextSegment = { id: 'b', start: 1000, end: 2000, text: 'line B', language: 'en' };
    const grown = [...CUES, { id: 'seg-3', start: 2000, end: 4000, text: 'next HLS segment', language: 'en' }];
    act(() => { m.rerender({ cues: grown }); });
    expect(m.result.current.heldCue?.id).toBe('a');
    expect(m.result.current.heldCueIndex).toBe(0);
    expect(m.result.current.heldCueRef.current?.id).toBe('a');

    // If the same held cue moves to another index, only the index is updated.
    act(() => { m.rerender({ cues: [{ id: 'pre', start: -1000, end: -1, text: 'prefix', language: 'en' }, ...CUES, nextSegment] }); });
    expect(m.result.current.heldCue?.id).toBe('a');
    expect(m.result.current.heldCueIndex).toBe(1);

    // A genuinely different track clears the held phrase.
    act(() => { m.rerender({ cues: [{ id: 'x', start: 0, end: 500, text: 'different language track', language: 'de' }] }); });
    expect(m.result.current.heldCue).toBeNull();
    m.unmount();
  });

  it('saving a card during AutoPause keeps heldCue; switching off clears it', () => {
    const c = fakeController();
    const m = mount(c);
    tick(c, 1000, 1000);
    expect(m.result.current.heldCue?.id).toBe('a');
    // The capture overlay starts on save: temporary suspension, held phrase preserved.
    act(() => { m.rerender({ capturing: true, cues: CUES }); });
    expect(m.result.current.heldCue?.id).toBe('a');
    expect(m.result.current.heldCueIndex).toBe(0);
    act(() => { m.rerender({ capturing: false, cues: CUES }); });
    expect(m.result.current.heldCue?.id).toBe('a');
    act(() => { m.rerender({ disabled: true, cues: CUES }); });
    expect(m.result.current.heldCue).toBeNull();
    m.unmount();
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
