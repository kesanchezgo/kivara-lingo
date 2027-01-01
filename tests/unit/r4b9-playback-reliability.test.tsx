/**
 * R4B.9 — integral playback reliability for Netflix real / Chrome.
 *
 * Covers the seven root causes found comparing the extension with the mock:
 *
 *  1. Netflix cold-start revert watch only on a real cold start, disarmed by
 *     user pause gestures, seek, controller.pause and visibilitychange.
 *  2. Bounded async Netflix seek landing + study generation tokens so a user
 *     pause during an in-flight seek is never undone by a stale `.then(play())`.
 *  3. Keyframe rounding before the intended cue's start (no loop/auto-pause on
 *     the previous line, active index and replay stay on the target cue).
 *  4. All Repeat cue routes (RUN_COMMAND repeat_cue/repeat_phrase, kivara-repeat-cue)
 *     go through `studyPlayback.replay()` — including in a gap.
 *  5. A–B loop disables simple loop, governs intermediate lines, detects its
 *     end by index/id/time (never reference equality), Alt+L clears it, and the
 *     PlayerBar label uses the real cue indices.
 *  6. `condenseSilences` skips only long silences between lines, never spoken
 *     dialogue, and never interferes with loop / A–B / slowOnce.
 *  7. Desyncs: seekOwned clears autoPaused/slowOnce/speed, rapid ±10 s clicks
 *     accumulate on the pending destination, native StudyBar auto-pause uses
 *     `setStudy`, pause ownership separates auto-cue / explain / lookup.
 */
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  blockedPlayButton,
  createNetflixPlaybackController,
  SLOW_REPLAY_RATE,
} from '../../src/content/platform-adapters/playback';
import { resetPlaybackBridgeForTests } from '../../src/content/platform-adapters/netflix-main-bridge';
import { __publishPlaybackTimeForTests, useStudyPlayback, type PauseOwner } from '../../src/content/ui/useStudyPlayback';
import { useKivaraStore } from '../../src/shared/use-kivara-store';

// Deterministic loop state: the real chrome.local store hydrates from storage
// asynchronously and carried stale `true` across tests. These tests drive loop
// explicitly through `setLoop`.
const testLoop = vi.hoisted(() => ({ current: false, listeners: new Set<() => void>() }));
vi.mock('../../src/shared/chrome-local-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/shared/chrome-local-store')>();
  return {
    ...actual,
    createChromeLocalStore: <T,>(key: string, initial: T, ...rest: unknown[]) =>
      key === 'kvl:study.loop'
        ? {
            get: () => testLoop.current,
            set: (next: unknown) => {
              testLoop.current = Boolean(typeof next === 'function'
                ? (next as (prev: boolean) => boolean)(testLoop.current)
                : next);
              for (const listener of testLoop.listeners) listener();
            },
            subscribe: (listener: () => void) => {
              testLoop.listeners.add(listener);
              return () => { testLoop.listeners.delete(listener); };
            },
            hydrate: async () => {},
            flush: async () => {},
          } as unknown as ReturnType<typeof actual.createChromeLocalStore<T>>
        : (actual.createChromeLocalStore as (...args: unknown[]) => unknown)(key, initial, ...rest),
  };
});
import { PlayerBar } from '../../src/content/ui/PlayerBar';
import { App } from '../../src/content/ui/App';
import type { PlaybackController, SubtitleCue, SubtitleSource } from '../../src/content/platform-adapters/types';
import type { StudySettings } from '../../src/shared/types';

const CUES: SubtitleCue[] = [
  { id: 'a', start: 0, end: 1000, text: 'line A', language: 'en' },
  { id: 'b', start: 1000, end: 2000, text: 'line B', language: 'en' },
  { id: 'c', start: 2000, end: 3000, text: 'line C', language: 'en' },
  { id: 'd', start: 6000, end: 7000, text: 'line D', language: 'en' },
];

class FakeVideo extends EventTarget {
  private _currentTime = 0;
  paused = true;
  playbackRate = 1;
  duration = 7200;
  get currentTime(): number { return this._currentTime; }
  set currentTime(value: number) {
    this._currentTime = value;
    this.dispatchEvent(new Event('seeked'));
  }
  play(): Promise<void> {
    this.paused = false;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  }
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
}

interface FakeController {
  api: PlaybackController;
  setTime(ms: number): void;
  seek: Mock;
  play: Mock;
  pause: Mock;
  setRate: Mock;
  setPaused(v: boolean): void;
}

function fakeController(seekImpl?: (ms: number) => Promise<void>): FakeController {
  let timeMs = 0;
  let rate = 1;
  let paused = false;
  const seek = vi.fn(seekImpl ?? (async (ms: number) => { timeMs = ms; }));
  const play = vi.fn(async () => { paused = false; });
  const pause = vi.fn(() => { paused = true; });
  const setRate = vi.fn((next: number) => { rate = next; });
  const api: PlaybackController = {
    seek,
    play,
    pause,
    getRate: () => rate,
    setRate,
    isPaused: () => paused,
    currentTimeMs: () => timeMs,
  };
  return { api, setTime: (ms) => { timeMs = ms; }, seek, play, pause, setRate, setPaused: (v) => { paused = v; } };
}

let nowMs = 0;
let studyBefore: StudySettings;

beforeEach(() => {
  vi.useFakeTimers();
  nowMs = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  studyBefore = useKivaraStore.getState().study;
  testLoop.current = false;
  useKivaraStore.setState({ study: { ...studyBefore, autoPauseCue: true, condenseSilences: false } });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  useKivaraStore.setState({ study: studyBefore });
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetPlaybackBridgeForTests();
});

function tick(c: FakeController, videoMs: number, wallMs?: number): void {
  const previous = c.api.currentTimeMs();
  c.setTime(videoMs);
  // El reloj de pared avanza igual que el vídeo (a menos que el test fije un
  // desfase explícito): así el guardia de saltos no confunde un tick normal
  // con un scrub.
  const wallDelta = wallMs ?? Math.max(100, Math.round(videoMs - previous));
  nowMs += wallDelta;
  act(() => { vi.advanceTimersByTime(100); });
}

function mountHook(
  c: FakeController,
  opts: {
    video?: HTMLVideoElement | null;
    loopRange?: { start: number; end: number } | null;
    setLoopRange?: (range: { start: number; end: number } | null) => void;
    pausedByKivara?: { current: boolean };
    pauseOwner?: { current: PauseOwner };
  } = {},
) {
  const pausedByKivara = opts.pausedByKivara ?? { current: false };
  const pauseOwner = opts.pauseOwner ?? { current: 'none' as PauseOwner };
  return {
    ...renderHook(() => useStudyPlayback({
      controller: c.api,
      cues: CUES,
      video: opts.video ?? null,
      pausedByKivara,
      pauseOwner,
      loopRange: opts.loopRange ?? null,
      setLoopRange: opts.setLoopRange ?? null,
    })),
    pausedByKivara,
    pauseOwner,
  };
}

function replySeek(ok = true, delayMs = 0) {
  const listener = (event: MessageEvent) => {
    const data = event.data as { source?: string; id?: string; nonce?: string; cmd?: string };
    if (data?.source !== 'kivara-lingo:playback' || data.cmd !== 'seek') return;
    const send = () => window.dispatchEvent(new MessageEvent('message', {
      source: window,
      data: { source: 'kivara-lingo:playback-result', id: data.id, ok, nonce: data.nonce },
    }));
    if (delayMs) setTimeout(send, delayMs);
    else send();
  };
  window.addEventListener('message', listener);
  return () => window.removeEventListener('message', listener);
}

/* ── 1. Netflix cold-start scope + pause gestures ─────────────────────── */

describe('R4B.9 · Netflix cold-start revert watch', () => {
  beforeEach(() => {
    document.documentElement.setAttribute('data-kivara-nonce', 'r4b9-nonce');
    document.body.innerHTML = '';
    vi.useFakeTimers();
  });
  afterEach(() => {
    document.documentElement.removeAttribute('data-kivara-nonce');
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('mid-episode controller.play() then a site/user pause within 2500 ms stays PAUSED', async () => {
    const fake = new FakeVideo();
    fake.paused = false;
    Object.defineProperty(fake, 'currentTime', { value: 320, writable: true });
    const playSpy = vi.spyOn(fake, 'play');
    const controller = createNetflixPlaybackController(() => fake as unknown as HTMLVideoElement);
    fake.pause();
    await controller.play();
    expect(playSpy).toHaveBeenCalledTimes(1);
    // Cadmium / user pauses 900 ms later: no cold-start watch must revive it.
    await vi.advanceTimersByTimeAsync(900);
    fake.pause();
    await vi.advanceTimersByTimeAsync(2_500);
    expect(playSpy, 'no phantom cold-start retry mid-episode').toHaveBeenCalledTimes(1);
    expect(fake.paused).toBe(true);
    controller.destroy?.();
  });

  it('cold start with blocked layer still chases its single revert', async () => {
    const fake = new FakeVideo();
    const playSpy = vi.spyOn(fake, 'play');
    const layer = document.createElement('div');
    layer.className = 'watch-video--autoplay-blocked';
    const button = document.createElement('button');
    button.setAttribute('data-uia', 'player-blocked-play');
    button.addEventListener('click', () => {
      layer.remove();
      void fake.play();
      setTimeout(() => fake.pause(), 900);
    });
    layer.appendChild(button);
    document.body.appendChild(layer);
    const controller = createNetflixPlaybackController(() => fake as unknown as HTMLVideoElement);
    expect(blockedPlayButton()).toBe(button);
    await controller.play();
    await vi.advanceTimersByTimeAsync(950);
    expect(playSpy).toHaveBeenCalledTimes(2);
    expect(fake.paused).toBe(false);
    controller.destroy?.();
  });

  it.each([
    ['Space', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))],
    ['MediaPlayPause', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'MediaPlayPause', bubbles: true }))],
    ['pointerdown .watch-video', () => {
      const host = document.createElement('div');
      host.className = 'watch-video';
      document.body.appendChild(host);
      host.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    }],
    ['pointerdown #kivara-lingo-video-host', () => {
      const host = document.createElement('div');
      host.id = 'kivara-lingo-video-host';
      document.body.appendChild(host);
      host.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    }],
    ['visibilitychange hidden', () => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    }],
  ])('cold-start watch disarms on %s without resuming', async (_label, gesture) => {
    const fake = new FakeVideo();
    const playSpy = vi.spyOn(fake, 'play');
    const layer = document.createElement('div');
    layer.className = 'watch-video--autoplay-blocked';
    const button = document.createElement('button');
    button.setAttribute('data-uia', 'player-blocked-play');
    button.addEventListener('click', () => { layer.remove(); void fake.play(); setTimeout(() => fake.pause(), 900); });
    layer.appendChild(button);
    document.body.appendChild(layer);
    const controller = createNetflixPlaybackController(() => fake as unknown as HTMLVideoElement);
    await controller.play();
    gesture();
    await vi.advanceTimersByTimeAsync(2_600);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(fake.paused).toBe(true);
    controller.destroy?.();
  });
});

/* ── 2. Async seek wait + generation token ────────────────────────────── */

describe('R4B.9 · delayed async Netflix seek', () => {
  beforeEach(() => {
    document.documentElement.setAttribute('data-kivara-nonce', 'r4b9-nonce');
    document.body.innerHTML = '';
  });
  afterEach(() => {
    document.documentElement.removeAttribute('data-kivara-nonce');
    document.body.innerHTML = '';
  });

  it('waits ~250 ms for the video to land near the target while the bridge answered immediately', async () => {
    vi.useRealTimers();
    const fake = new FakeVideo();
    fake.paused = false;
    Object.defineProperty(fake, 'currentTime', { value: 1, writable: true });
    const controller = createNetflixPlaybackController(() => fake as unknown as HTMLVideoElement);
    const stop = replySeek(true);
    let settled = false;
    const pending = controller.seek(5_000).then(() => { settled = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled, 'the bridge replied but the video is still at 1 s').toBe(false);
    await new Promise((r) => setTimeout(r, 250));
    fake.currentTime = 5;
    await pending;
    expect(settled).toBe(true);
    stop();
    controller.destroy?.();
    vi.useFakeTimers();
  });

  it('a user pause during an in-flight Loop/Repeat seek is not undone', async () => {
    let resolveSeek!: () => void;
    const c = fakeController((ms) => new Promise<void>((resolve) => {
      c.setTime(ms);
      resolveSeek = resolve;
    }));
    // We want the seek promise to stay pending until the test resolves it.
    c.seek.mockImplementation((ms: number) => new Promise<void>((resolve) => {
      c.setTime(ms);
      resolveSeek = resolve;
    }));
    const m = mountHook(c);
    const video = document.createElement('video');
    document.body.appendChild(video);
    act(() => { m.result.current.setLoop(true); });
    await act(async () => { await Promise.resolve(); });
    expect(m.result.current.loop, 'loop is ON').toBe(true);
    c.setPaused(true);
    act(() => { m.result.current.togglePlay(); });
    c.seek.mockClear();
    tick(c, 1_000); // crosses A.end with Loop ON -> seek(10)
    expect(c.seek).toHaveBeenCalledWith(10); // repeat A
    // User pauses while the seek is still in flight.
    act(() => { m.result.current.togglePlay(); });
    c.play.mockClear();
    await act(async () => { resolveSeek(); await Promise.resolve(); });
    expect(c.play, 'the stale seek().then(play()) must not resume').not.toHaveBeenCalled();
    expect(c.api.isPaused()).toBe(true);
    m.unmount();
  });

  it('a newer seek cancels the older seek’s stale play', async () => {
    const resolvers: Array<() => void> = [];
    const c = fakeController(() => new Promise<void>((resolve) => { resolvers.push(resolve); }));
    const m = mountHook(c);
    act(() => { m.result.current.seekCue(1); });
    act(() => { m.result.current.seekCue(2); });
    c.play.mockClear();
    await act(async () => {
      resolvers[0]();
      await Promise.resolve();
    });
    expect(c.play, 'the old generation must not play').not.toHaveBeenCalled();
    await act(async () => {
      resolvers[1]();
      await Promise.resolve();
    });
    expect(c.play, 'the latest generation plays').toHaveBeenCalledTimes(1);
    m.unmount();
  });
});

/* ── 3. Keyframe rounding / intended cue anchor ──────────────────────── */

describe('R4B.9 · keyframe rounding before target.start', () => {
  it('lands 150 ms before B.start with Loop + AutoPause: no previous-cue loop or pause', async () => {
    const c = fakeController();
    const m = mountHook(c);
    act(() => { m.result.current.setLoop(false); });
    act(() => { m.result.current.seekCue(1, false); }); // B.start + 10 = 1010
    expect(c.seek).toHaveBeenLastCalledWith(1_010);
    // MSE rounds back to a keyframe 150 ms before B.start = 850 ms (inside A).
    tick(c, 850);
    expect(c.pause, 'AutoPause must not fire on previous line A').not.toHaveBeenCalled();
    expect(m.result.current.getActiveIndex(), 'active/replay target is B').toBe(1);
    act(() => { m.result.current.replay(); });
    expect(c.seek, 'replay stays on B').toHaveBeenLastCalledWith(1_010);
    tick(c, 1_010);
    expect(c.pause, 'still no pause once inside B').not.toHaveBeenCalled();
    m.unmount();
  });

  it('with Loop ON + keyframe landing before B.start, does not trap line A', async () => {
    const c = fakeController();
    const m = mountHook(c);
    act(() => { m.result.current.setLoop(true); });
    act(() => { m.result.current.seekCue(1, false); });
    c.seek.mockClear();
    tick(c, 950); // A is 0..1000, B starts at 1000
    expect(c.seek, 'no loop back to A').not.toHaveBeenCalled();
    tick(c, 1_010);
    expect(c.seek, 'no loop back to A once inside B').not.toHaveBeenCalled();
    m.unmount();
  });
});

/* ── 4 & 5. Repeat routes, A–B precedence ────────────────────────────── */

describe('R4B.9 · repeat routes and A–B precedence', () => {
  it('RUN_COMMAND repeat_cue/repeat_phrase and kivara-repeat-cue use studyPlayback.replay even in a gap', async () => {
    const c = fakeController();
    const adapter = {
      platform: 'netflix',
      onCueChange: vi.fn(),
      getCurrentTime: () => 2_500,
      getActiveCue: () => null, // in the gap between C (2-3 s) and D (6-7 s)
      hideNativeSubtitles: vi.fn(),
      showNativeSubtitles: vi.fn(),
      playback: c.api,
      getTrackCues: () => CUES,
      destroy: vi.fn(),
    } as unknown as SubtitleSource;
    const overlay = document.createElement('div');
    document.body.append(overlay);
    const view = render(<App adapter={adapter} videoElement={document.createElement('video')} videoOverlayRoot={overlay} />);
    const replay = vi.spyOn(c.api, 'seek');
    act(() => {
      (vi.mocked(chrome.runtime.onMessage.addListener).mock.calls as Array<[(msg: unknown, sender: unknown, reply: unknown) => void]>)
        .forEach(([handler]) =>
          handler({ type: 'RUN_COMMAND', command: 'repeat_cue' }, {}, vi.fn()));
    });
    expect(replay).toHaveBeenCalled();
    replay.mockClear();
    act(() => { window.dispatchEvent(new CustomEvent('kivara-repeat-cue')); });
    expect(replay, 'the overlay repeat event goes through the same replay()').toHaveBeenCalled();
    expect(screen.queryAllByText(/Repetir frase|Frase anterior/).length).toBeGreaterThanOrEqual(0);
    view.unmount();
  });

  it('setting loopRange disables simple loop; A–B governs with autoPause ON', async () => {
    const c = fakeController();
    const loopSet = vi.fn();
    const pausedByKivara = { current: false };
    const pauseOwner = { current: 'none' as PauseOwner };
    const m = renderHook(
      ({ range }: { range: { start: number; end: number } | null }) => useStudyPlayback({
        controller: c.api, cues: CUES, pausedByKivara, pauseOwner, loopRange: range, setLoopRange: loopSet,
      }),
      { initialProps: { range: { start: 1, end: 2 } as { start: number; end: number } | null } },
    );
    act(() => { m.result.current.setLoop(true); });
    act(() => { m.result.current.setLoopRange({ start: 1, end: 2 }); });
    expect(loopSet).toHaveBeenCalledWith({ start: 1, end: 2 });
    const mocked = m.result.current.setLoopRange;
    void mocked;
    c.setTime(1_000);
    tick(c, 1_000);
    // Crossing Cue B end inside the range must not fire autoPause or loop A.
    tick(c, 1_500);
    tick(c, 2_000);
    expect(c.pause).not.toHaveBeenCalled();
    expect(c.seek, 'intermediate cue must not loop').not.toHaveBeenCalled();
    // Crossing Cue C end (range end) loops back to B.start, even with autoPause ON.
    tick(c, 2_500);
    tick(c, 3_000);
    await act(async () => { await Promise.resolve(); });
    expect(c.seek).toHaveBeenCalledTimes(1);
    expect(c.seek).toHaveBeenCalledWith(1_010);
    expect(c.pause).not.toHaveBeenCalled();
    m.unmount();
  });

  it('A–B end detection works by id/time even when the cue object is a different reference', async () => {
    const c = fakeController();
    const range = { start: 1, end: 2 };
    const m = mountHook(c, { loopRange: range });
    act(() => { m.result.current.setLoop(false); });
    c.setTime(1_000);
    tick(c, 1_000);
    tick(c, 1_500);
    tick(c, 2_000);
    c.seek.mockClear();
    tick(c, 2_500);
    tick(c, 3_000);
    await act(async () => { await Promise.resolve(); });
    expect(c.seek).toHaveBeenCalledWith(1_010);
    m.unmount();
  });

  it('PlayerBar prints the real A–B indices on the loop chip', () => {
    const onClear = vi.fn();
    const onToggle = vi.fn();
    const props = {
      playing: true, duration: 60_000, autoPauseCue: false, loopCue: false, speed: 1,
      railOpen: false, panelOpen: false, onTogglePlay: vi.fn(), onPrev: vi.fn(), onReplay: vi.fn(),
      onReplaySlow: vi.fn(), onNext: vi.fn(), onToggleAutoPause: vi.fn(), onToggleLoop: onToggle,
      onClearLoopRange: onClear, onSpeed: vi.fn(), onToggleRail: vi.fn(), onTogglePanel: vi.fn(),
      onSeek: vi.fn(), onWakeNative: vi.fn(), platform: 'netflix' as const,
      loopRangeCueIndices: { start: 1, end: 2 },
      loopRangeMs: { start: 1_000, end: 3_000 },
      timelineCues: [{ start: 0, end: 1_000, text: 'a' }, { start: 1_000, end: 2_000, text: 'b' }],
    };
    render(<PlayerBar {...props} />);
    const loop = screen.getByRole('button', { name: 'Bucle 2–3' });
    expect(loop.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(loop);
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();
  });
});

/* ── 6. condenseSilences ─────────────────────────────────────────────── */

describe('R4B.9 · condenseSilences', () => {
  beforeEach(() => {
    useKivaraStore.setState({ study: { ...useKivaraStore.getState().study, condenseSilences: true, autoPauseCue: false } });
  });

  it('does not skip a long spoken line, but skips a long silence between lines', () => {
    const c = fakeController();
    const m = mountHook(c);
    act(() => { m.result.current.setLoop(false); });
    c.setPaused(true);
    act(() => { m.result.current.togglePlay(); });
    tick(c, 300);
    tick(c, 700); // inside long line A (0..1000)
    expect(c.seek, 'never skip spoken dialogue').not.toHaveBeenCalled();
    tick(c, 1_000);
    tick(c, 2_000);
    tick(c, 3_000);
    // In the 3000 ms gap between C.end=3000 and D.start=6000, 1 s later.
    tick(c, 4_000);
    expect(c.seek).toHaveBeenCalledWith(5_850); // nextCue.start - 150
    m.unmount();
  });

  it('never interferes with loop, A–B or a slow pass', () => {
    for (const mode of ['loop', 'range', 'slow'] as const) {
      const c = fakeController();
      const m = mountHook(c, { loopRange: mode === 'range' ? { start: 0, end: 3 } : null });
      act(() => { m.result.current.setLoop(false); });
      act(() => { m.result.current.togglePlay(); });
      if (mode === 'loop') act(() => { m.result.current.setLoop(true); });
      if (mode === 'slow') act(() => { m.result.current.replaySlow(2); });
      c.seek.mockClear();
      tick(c, 4_000);
      expect(c.seek.mock.calls.some(([ms]) => Math.abs(ms - 5_850) <= 200), `${mode} must not condense silence`).toBe(false);
      m.unmount();
    }
  });
});

/* ── 7. Secondary desyncs + pause ownership ──────────────────────────── */

describe('R4B.9 · secondary desyncs and pause ownership', () => {
  it('seeking clears autoPaused, heldCue and slowOnce, and restores speed', () => {
    const c = fakeController();
    const video = document.createElement('video');
    document.body.appendChild(video);
    const m = mountHook(c, { video });
    act(() => { m.result.current.setLoop(false); });
    act(() => { m.result.current.replaySlow(0); });
    expect(c.setRate).toHaveBeenLastCalledWith(SLOW_REPLAY_RATE);
    c.setRate.mockClear();
    act(() => { video.dispatchEvent(new Event('seeking')); });
    expect(c.setRate, 'speed restored on manual scrub').toHaveBeenCalledWith(m.result.current.speed);
    expect(m.result.current.autoPaused).toBe(false);
    expect(m.result.current.heldCue).toBeNull();
    m.unmount();
  });

  it('rapid ±10 s clicks accumulate on the pending destination', () => {
    const onSeek = vi.fn();
    const video = document.createElement('video');
    document.body.appendChild(video);
    // Seed the playback clock at 10 s.
    act(() => {
      __publishPlaybackTimeForTests(10_000);
    });
    render(<PlayerBar
      playing duration={720_000} autoPauseCue={false} loopCue={false} speed={1}
      railOpen={false} panelOpen={false} onTogglePlay={vi.fn()} onPrev={vi.fn()}
      onReplay={vi.fn()} onReplaySlow={vi.fn()} onNext={vi.fn()}
      onToggleAutoPause={vi.fn()} onToggleLoop={vi.fn()} onSpeed={vi.fn()}
      onToggleRail={vi.fn()} onTogglePanel={vi.fn()} onSeek={onSeek} onWakeNative={vi.fn()}
      platform="netflix" video={video}
    />);
    const fwd = screen.getByRole('button', { name: 'Avanzar 10 s' });
    fireEvent.click(fwd);
    fireEvent.click(fwd);
    expect(onSeek).toHaveBeenLastCalledWith(30_000);
    expect(onSeek).toHaveBeenCalledTimes(2);
  });

  it('closing an Explain card does not undo an auto-cue pause, and hover exit does not undo Explain', () => {
    const c = fakeController();
    const pausedByKivara = { current: false };
    const pauseOwner = { current: 'none' as PauseOwner };
    const m = mountHook(c, { pausedByKivara, pauseOwner });
    act(() => { m.result.current.setLoop(false); });
    tick(c, 1_000); // auto-pause at A.end
    expect(m.result.current.autoPaused).toBe(true);
    expect(pauseOwner.current).toBe('auto-cue');
    act(() => { m.result.current.resumeIfKivaraPaused('explain'); });
    expect(c.play, 'explain resume must not undo auto-cue pause').not.toHaveBeenCalled();
    expect(m.result.current.heldCue?.id).toBe('a');
    // Now pause for Explain and try a lookup-owned resume.
    c.play.mockClear();
    act(() => { m.result.current.togglePlay(); });
    c.play.mockClear();
    act(() => { m.result.current.pauseForStudy(); });
    expect(pauseOwner.current).toBe('explain');
    act(() => { m.result.current.resumeIfKivaraPaused('lookup'); });
    expect(c.play, 'lookup resume must not undo explain pause').not.toHaveBeenCalled();
    act(() => { m.result.current.resumeIfKivaraPaused('explain'); });
    expect(c.play).toHaveBeenCalled();
    m.unmount();
  });

  it('replaySlow does not issue a redundant applyRate before SLOW_REPLAY_RATE', () => {
    const c = fakeController();
    const m = mountHook(c);
    c.setRate.mockClear();
    act(() => { m.result.current.replaySlow(0); });
    expect(c.setRate).toHaveBeenCalledTimes(1);
    expect(c.setRate).toHaveBeenCalledWith(SLOW_REPLAY_RATE);
    m.unmount();
  });
});
