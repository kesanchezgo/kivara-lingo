/**
 * F6 unit coverage for the PlaybackController (docs/REDESIGN-V2.md §8:
 * "PlaybackController con un vídeo falso").
 *
 * The controller is the only path allowed to move the playhead, so its
 * contract is what keeps Netflix's stream alive: the media controller seeks the
 * element, and the Netflix controller NEVER touches `currentTime` — it rejects
 * when the MAIN-world player API does not answer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  blockedPlayButton,
  clampRate,
  createMediaPlaybackController,
  createNetflixPlaybackController,
  holdPauseAgainstSiteRestart,
  siteRestartsOnCanPlay,
} from '../../src/content/platform-adapters/playback';
import {
  resetPlaybackBridgeForTests,
  seekThroughMainWorld,
} from '../../src/content/platform-adapters/netflix-main-bridge';
import * as bridge from '../../src/content/platform-adapters/netflix-main-bridge';
import { cueIndexAt } from '../../src/content/ui/useStudyPlayback';

class FakeVideo extends EventTarget {
  private _currentTime = 0;
  paused = true;
  playbackRate = 1;

  get currentTime(): number {
    return this._currentTime;
  }
  set currentTime(value: number) {
    this._currentTime = value;
    this.dispatchEvent(new Event('seeked'));
  }

  play(): Promise<void> {
    this.paused = false;
    this.dispatchEvent(new Event('play'));
    this.dispatchEvent(new Event('playing'));
    return Promise.resolve();
  }
  pause(): void {
    // A media element fires `pause` only when it actually leaves playback —
    // the same guard a real element has, and what the cold-revert double needs.
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
}

const asVideo = (video: FakeVideo) => video as unknown as HTMLVideoElement;

describe('media PlaybackController', () => {
  it('seeks the element and resolves on `seeked`', async () => {
    const fake = new FakeVideo();
    const controller = createMediaPlaybackController(() => asVideo(fake));
    await controller.seek(2500);
    expect(fake.currentTime).toBe(2.5);
  });

  it('clamps negative seeks to zero', async () => {
    const fake = new FakeVideo();
    const controller = createMediaPlaybackController(() => asVideo(fake));
    await controller.seek(-900);
    expect(fake.currentTime).toBe(0);
  });

  it('plays, pauses, reports time and clamps the rate', async () => {
    const fake = new FakeVideo();
    const controller = createMediaPlaybackController(() => asVideo(fake));
    await controller.play();
    expect(controller.isPaused()).toBe(false);
    controller.pause();
    expect(controller.isPaused()).toBe(true);
    controller.setRate(99);
    expect(controller.getRate()).toBe(4);
    controller.setRate(0.0001);
    expect(controller.getRate()).toBe(0.25);
    fake.paused = false;
    expect(controller.currentTimeMs()).toBe(0);
  });

  it('survives a missing element instead of throwing', async () => {
    const controller = createMediaPlaybackController(() => null);
    await controller.play();
    controller.pause();
    controller.setRate(1.25);
    expect(controller.isPaused()).toBe(true);
    expect(controller.currentTimeMs()).toBe(0);
  });

  it('clampRate normalizes junk', () => {
    expect(clampRate(Number.NaN)).toBe(1);
    expect(clampRate(1.25)).toBe(1.25);
  });
});

describe('Netflix PlaybackController', () => {
  beforeEach(() => {
    resetPlaybackBridgeForTests();
    document.documentElement.setAttribute('data-kivara-nonce', 'test-nonce');
  });
  afterEach(() => {
    document.documentElement.removeAttribute('data-kivara-nonce');
    resetPlaybackBridgeForTests();
  });

  it('routes the seek through the MAIN bridge and never writes currentTime', async () => {
    const fake = new FakeVideo();
    const writes: number[] = [];
    const spy = vi.spyOn(fake, 'currentTime', 'set');
    spy.mockImplementation((value: number) => {
      writes.push(value);
    });

    const reply = (event: MessageEvent) => {
      const data = event.data as { source?: string; id?: string; nonce?: string };
      if (data.source !== 'kivara-lingo:playback') return;
      // Dispatch explicitly: happy-dom does not guarantee `event.source`.
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          data: { source: 'kivara-lingo:playback-result', id: data.id, ok: true, nonce: 'test-nonce' },
        }),
      );
    };
    window.addEventListener('message', reply);
    try {
      const controller = createNetflixPlaybackController(() => asVideo(fake));
      // The bridge posts the command to the page; the listener above answers.
      await controller.seek(4200);
      expect(writes).toEqual([]);
    } finally {
      window.removeEventListener('message', reply);
    }
  });

  it('rejects when the MAIN world does not answer', async () => {
    vi.useFakeTimers();
    try {
      const fake = new FakeVideo();
      const controller = createNetflixPlaybackController(() => asVideo(fake));
      const pending = controller.seek(1000);
      const assertion = expect(pending).rejects.toThrow(/did not answer/);
      await vi.advanceTimersByTimeAsync(1600);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses to send without the bus nonce', async () => {
    document.documentElement.removeAttribute('data-kivara-nonce');
    await expect(seekThroughMainWorld(10)).rejects.toThrow(/not ready/);
  });
});

/**
 * The owner's cold-play bug: after F5 the watch page sits in Cadmium's
 * autoplay-blocked state, and `controller.play()` used to call the element
 * directly — Cadmium reverted it (`safeVideoElementPause`) and the video
 * stopped. The cold play now delegates to Cadmium's OWN button and, because the
 * revert is NOT a fixed delay (measured 0.86–0.97 s from our click, later in
 * some traces), reacts to the `pause` EVENT instead of a timer.
 *
 * The double below reverts via the media event itself, at DIFFERENT delays: a
 * fixed timer in the controller would pass one of these and fail another.
 */
describe('Netflix cold start with autoplay blocked', () => {
  /** A minimal reproduction of the layer Cadmium paints while it waits. */
  function mountBlockedLayer(onClick: () => void) {
    const layer = document.createElement('div');
    layer.className = 'watch-video--autoplay-blocked';
    const button = document.createElement('button');
    button.setAttribute('data-uia', 'player-blocked-play');
    button.addEventListener('click', onClick);
    layer.appendChild(button);
    document.body.appendChild(layer);
    return { layer, button };
  }

  /**
   * The platform's own button: it starts playback and Cadmium reverts that
   * FIRST start ONCE, `delayMs` later, through the `pause` event. The layer is
   * gone with the start, exactly as the real page drops it.
   */
  function blockedLayerThatStarts(video: FakeVideo, delayMs: number) {
    const mounted = mountBlockedLayer(() => {
      mounted.layer.remove();
      void video.play();
      setTimeout(() => video.pause(), delayMs);
    });
    return mounted;
  }

  beforeEach(() => {
    document.body.innerHTML = '';
  });
  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('recognises the platform button only while its layer is up', () => {
    const stray = document.createElement('button');
    stray.setAttribute('data-uia', 'player-blocked-play');
    document.body.appendChild(stray);
    expect(blockedPlayButton(), 'a stray node outside the layer is not it').toBeNull();

    const { button } = mountBlockedLayer(() => {});
    expect(blockedPlayButton()).toBe(button);
  });

  // The measured revert range, plus the late tail a previous trace saw: a fixed
  // 1.5 s timer fires before some of these (the video still looks live, so
  // nothing is re-requested and the revert then parks it) and after others —
  // every one of them must still end up playing. `playSpy` counts the
  // platform's own start too, so the count of element plays is 1 (delegated
  // start) unless the controller chased the revert, which adds exactly one.
  for (const delay of [900, 1_500, 2_200]) {
    it(`chases the revert and ends up playing when it lands ${delay} ms later`, async () => {
      vi.useFakeTimers();
      const fake = new FakeVideo();
      const playSpy = vi.spyOn(fake, 'play');
      blockedLayerThatStarts(fake, delay);
      const controller = createNetflixPlaybackController(() => asVideo(fake));

      await controller.play();
      // The controller pressed the platform button: the only element play() so
      // far is the platform's own start, which really did begin playing.
      expect(playSpy, 'the delegated press starts, the element was not called by us').toHaveBeenCalledTimes(1);
      expect(controller.isPaused(), 'the delegated start really played').toBe(false);

      // The recovery is on the EVENT, so by the very next tick the controller
      // has already re-requested — a fixed 1.5 s timer would still be asleep
      // here (which is exactly how the owner's bug survived it).
      await vi.advanceTimersByTimeAsync(delay + 20);
      expect(controller.isPaused(), `a ${delay} ms revert ends up playing`).toBe(false);
      expect(playSpy, 'the one revert is chased once').toHaveBeenCalledTimes(2);

      // And it stays playing: no further self-pause.
      await vi.advanceTimersByTimeAsync(6_000);
      expect(playSpy).toHaveBeenCalledTimes(2);
      expect(controller.isPaused()).toBe(false);
    });
  }

  it('a pause the user asks for cancels the watch and is never undone', async () => {
    vi.useFakeTimers();
    const fake = new FakeVideo();
    const playSpy = vi.spyOn(fake, 'play');
    blockedLayerThatStarts(fake, 900);
    const controller = createNetflixPlaybackController(() => asVideo(fake));

    await controller.play();
    expect(controller.isPaused(), 'the delegated press is now playing').toBe(false);
    controller.pause(); // the user pauses mid-window
    await vi.advanceTimersByTimeAsync(6_000);
    expect(playSpy, 'only the platform start — no retry after a user pause').toHaveBeenCalledTimes(1);
    expect(controller.isPaused()).toBe(true);
  });

  it('retries at most ONCE even if the restart is reverted again (no loop)', async () => {
    vi.useFakeTimers();
    const fake = new FakeVideo();
    const playSpy = vi.spyOn(fake, 'play');
    // Every start — the platform's own and our single retry — is reverted.
    fake.addEventListener('play', () => {
      setTimeout(() => fake.pause(), 800);
    });
    const { layer } = mountBlockedLayer(() => {
      layer.remove();
      void fake.play();
    });
    const controller = createNetflixPlaybackController(() => asVideo(fake));

    await controller.play();
    expect(playSpy, 'the platform start').toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(900); // the first revert
    expect(playSpy, 'the first revert is chased once').toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(8_000); // the retry is reverted too
    expect(playSpy, 'the second revert is NOT chased — no loop').toHaveBeenCalledTimes(2);
    expect(controller.isPaused()).toBe(true);
  });

  it('expires its window when the start is not reverted', async () => {
    vi.useFakeTimers();
    const fake = new FakeVideo();
    const playSpy = vi.spyOn(fake, 'play');
    const { layer } = mountBlockedLayer(() => {
      layer.remove();
      void fake.play();
    });
    const controller = createNetflixPlaybackController(() => asVideo(fake));

    await controller.play();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(playSpy, 'a start that sticks is never re-requested').toHaveBeenCalledTimes(1);
    expect(controller.isPaused()).toBe(false);
  });

  it('also chases the revert when the cold start went through video.play()', async () => {
    // No blocked layer (the retry path, or a start Netflix reverted anyway):
    // the controller calls the element, and that start is reverted once too.
    vi.useFakeTimers();
    const fake = new FakeVideo();
    const playSpy = vi.spyOn(fake, 'play');
    fake.addEventListener('play', () => {
      setTimeout(() => fake.pause(), 700);
    });
    const controller = createNetflixPlaybackController(() => asVideo(fake));

    await controller.play();
    expect(playSpy, 'the element is played once directly').toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(750);
    expect(playSpy, 'and its single revert is chased once').toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(playSpy, 'still just the one retry').toHaveBeenCalledTimes(2);
  });

  it('without the blocked layer a clean play is unchanged', async () => {
    const fake = new FakeVideo();
    const playSpy = vi.spyOn(fake, 'play');
    const controller = createNetflixPlaybackController(() => asVideo(fake));
    await controller.play();
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(controller.isPaused()).toBe(false);
  });

  // The owner's cold start is a DOUBLE request: our play() and the platform's
  // own start can arrive back to back (a double tap, or the tray and the host
  // control raced). The revert is caught on the EVENT, so a second request in
  // the same beat must NOT orphan the watch — the FIRST revert is still chased
  // and the video ends up playing, with at most one retry.
  it('a double play() request still chases the platform revert exactly once', async () => {
    vi.useFakeTimers();
    const fake = new FakeVideo();
    const playSpy = vi.spyOn(fake, 'play');
    blockedLayerThatStarts(fake, 1_500);
    const controller = createNetflixPlaybackController(() => asVideo(fake));

    await controller.play();
    await controller.play(); // the second request in the same beat
    expect(playSpy, 'the delegated press starts; the element was not called by us').toHaveBeenCalledTimes(1);

    // The platform's single revert lands late (a fixed timer would miss it).
    await vi.advanceTimersByTimeAsync(1_520);
    expect(controller.isPaused(), 'the double request still ends up playing').toBe(false);
    expect(playSpy, 'the one revert is chased exactly once').toHaveBeenCalledTimes(2);

    // A SECOND revert is not chased again: one retry, no loop.
    fake.pause();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(playSpy, 'the second revert is not chased').toHaveBeenCalledTimes(2);
  });
});


describe('R4B.7 Netflix cold-start boot revert guard', () => {
  function platformRevert(video: FakeVideo, delayMs: number) {
    let first = true;
    video.addEventListener('play', () => {
      if (!first) return;
      first = false;
      setTimeout(() => video.pause(), delayMs);
    });
  }

  beforeEach(() => {
    document.body.innerHTML = '';
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('recovers ONCE when Cadmium pauses a boot start with no user gesture', async () => {
    const fake = new FakeVideo();
    const playSpy = vi.spyOn(fake, 'play');
    platformRevert(fake, 900);
    createNetflixPlaybackController(() => asVideo(fake));

    await fake.play();
    expect(playSpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(950);
    expect(playSpy, 'the single boot revert is chased once').toHaveBeenCalledTimes(2);
    expect(fake.paused).toBe(false);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(playSpy, 'no loop').toHaveBeenCalledTimes(2);
  });

  it('arms immediately when the video was ALREADY playing early in the chapter', async () => {
    const fake = new FakeVideo();
    fake.paused = false;
    Object.defineProperty(fake, 'currentTime', { value: 0.2, writable: true });
    const playSpy = vi.spyOn(fake, 'play');
    const controller = createNetflixPlaybackController(() => asVideo(fake));
    // Cadmium's single safeVideoElementPause happens with no new `play` event.
    await vi.advanceTimersByTimeAsync(900);
    fake.pause();
    expect(playSpy, 'the boot revert is recovered once').toHaveBeenCalledTimes(1);
    expect(fake.paused).toBe(false);
    controller.destroy?.();
  });

  it('Alt+K, Tab and visibilitychange(hidden=false) do NOT disarm bootWatch or controller.play()', async () => {
    const fake = new FakeVideo();
    platformRevert(fake, 900);
    const controller = createNetflixPlaybackController(() => asVideo(fake));
    await fake.play();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', altKey: true, bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(950);
    expect(fake.paused, 'boot revert was still recovered').toBe(false);

    // Same for the controller.play() watch: unrelated keys never cancel it.
    fake.pause();
    await controller.play();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', altKey: true, bubbles: true }));
    await vi.advanceTimersByTimeAsync(950);
    expect(fake.paused, 'play() revert was still recovered').toBe(false);
    controller.destroy?.();
  });

  it.each([
    ['Space', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))],
    ['k', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }))],
    ['pointerdown on the player', () => {
      const host = document.createElement('div');
      host.className = 'watch-video';
      document.body.appendChild(host);
      host.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    }],
    ['visibilitychange hidden', () => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    }],
  ])('disarms bootWatch on %s without resuming', async (_label, gesture) => {
    const fake = new FakeVideo();
    const playSpy = vi.spyOn(fake, 'play');
    platformRevert(fake, 900);
    const controller = createNetflixPlaybackController(() => asVideo(fake));
    await fake.play();
    gesture();
    await vi.advanceTimersByTimeAsync(950);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(fake.paused).toBe(true);
    controller.destroy?.();
  });

  it('controller.pause() (pauseOnLookup) disarms bootWatch and never resumes', async () => {
    const fake = new FakeVideo();
    const playSpy = vi.spyOn(fake, 'play');
    platformRevert(fake, 900);
    const controller = createNetflixPlaybackController(() => asVideo(fake));
    await fake.play();
    controller.pause();
    await vi.advanceTimersByTimeAsync(950);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(fake.paused).toBe(true);
  });

  it('destroy() removes all document and video listeners', async () => {
    const fake = new FakeVideo();
    const docAdd = vi.spyOn(document, 'addEventListener');
    const docRemove = vi.spyOn(document, 'removeEventListener');
    const videoAdd = vi.spyOn(fake, 'addEventListener');
    const videoRemove = vi.spyOn(fake, 'removeEventListener');
    const controller = createNetflixPlaybackController(() => asVideo(fake));
    await fake.play();
    controller.destroy?.();
    const docTypes = docAdd.mock.calls.map((c) => c[0]).filter((t) =>
      t === 'keydown' || t === 'pointerdown' || t === 'visibilitychange');
    const removedDocTypes = docRemove.mock.calls.map((c) => c[0]);
    for (const t of docTypes) expect(removedDocTypes, `document ${t}`).toContain(t);
    const videoTypes = videoAdd.mock.calls.map((c) => c[0]);
    const removedVideoTypes = videoRemove.mock.calls.map((c) => c[0]);
    for (const t of videoTypes) expect(removedVideoTypes, `video ${t}`).toContain(t);
  });

  it('COLD_REVERT_WINDOW_MS expiry removes all listeners too', async () => {
    const fake = new FakeVideo();
    const docAdd = vi.spyOn(document, 'addEventListener');
    const docRemove = vi.spyOn(document, 'removeEventListener');
    const videoRemove = vi.spyOn(fake, 'removeEventListener');
    createNetflixPlaybackController(() => asVideo(fake));
    await fake.play();
    await vi.advanceTimersByTimeAsync(3_000);
    const docTypes = docAdd.mock.calls.map((c) => c[0]).filter((t) =>
      t === 'keydown' || t === 'pointerdown' || t === 'visibilitychange');
    for (const t of docTypes) expect(docRemove.mock.calls.map((c) => c[0])).toContain(t);
    expect(videoRemove.mock.calls.map((c) => c[0])).toContain('pause');
  });
});

describe('R4B.7c pauseOnLookup symmetry (mapple holdPause)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('controller.pause() then controller.play() within the 1500 ms hold stays playing', async () => {
    vi.useFakeTimers();
    const fake = new FakeVideo();
    await fake.play();
    const controller = createMediaPlaybackController(() => asVideo(fake), { platform: 'mapple' });
    controller.pause();
    expect(fake.paused).toBe(true);
    await controller.play();
    expect(fake.paused).toBe(false);
    // The site's canplay/play events inside the hold window must NOT re-pause.
    fake.dispatchEvent(new Event('canplay'));
    fake.dispatchEvent(new Event('play'));
    await vi.advanceTimersByTimeAsync(1_600);
    expect(fake.paused, 'holdPauseAgainstSiteRestart was cancelled by controller.play()').toBe(false);
  });

  it('direct video.play() after controller.pause() WOULD be re-paused (the bug)', async () => {
    vi.useFakeTimers();
    const fake = new FakeVideo();
    await fake.play();
    const controller = createMediaPlaybackController(() => asVideo(fake), { platform: 'mapple' });
    controller.pause();
    await fake.play();
    fake.dispatchEvent(new Event('canplay'));
    expect(fake.paused, 'holdPause still active without controller.play()').toBe(true);
    controller.destroy?.();
  });
});

describe('R4B.7e Netflix seek disarms bootWatch', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('controller.seek() disarms bootWatch so a later pause is not auto-resumed', async () => {
    const fake = new FakeVideo();
    const playSpy = vi.spyOn(fake, 'play');
    const controller = createNetflixPlaybackController(() => asVideo(fake));
    await fake.play();
    // Study seek (e.g. clicking a line in the transcript rail) happens while
    // the boot watch is armed. The bridge nonce is absent here, so seek
    // rejects — but disarmBoot() has already run before the await.
    const removal = vi.spyOn(document, 'removeEventListener');
    const pending = controller.seek(12_000);
    expect(removal.mock.calls.some((c) => c[0] === 'keydown' || c[0] === 'pointerdown' || c[0] === 'visibilitychange')).toBe(true);
    void pending.catch(() => {});
    fake.pause();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(playSpy, 'no boot retry after the study seek').toHaveBeenCalledTimes(1);
    expect(fake.paused).toBe(true);
    controller.destroy?.();
  });
});

describe('R4B.7c playback bootWatch edge cases', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('does not attach onInitialPlay or arm bootWatch when the video is already mid-episode (>= 5 s)', async () => {
    const fake = new FakeVideo();
    fake.paused = false;
    Object.defineProperty(fake, 'currentTime', { value: 120, writable: true });
    const add = vi.spyOn(fake, 'addEventListener');
    const docAdd = vi.spyOn(document, 'addEventListener');
    const playSpy = vi.spyOn(fake, 'play');
    const controller = createNetflixPlaybackController(() => asVideo(fake));
    expect(add.mock.calls.filter((c) => c[0] === 'play')).toEqual([]);
    expect(docAdd.mock.calls.filter((c) => c[0] === 'keydown' || c[0] === 'pointerdown' || c[0] === 'visibilitychange')).toEqual([]);
    // A later 'play' minutes into the episode must NOT arm bootWatch.
    fake.dispatchEvent(new Event('play'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(docAdd.mock.calls.filter((c) => c[0] === 'keydown' || c[0] === 'pointerdown' || c[0] === 'visibilitychange')).toEqual([]);
    expect(add.mock.calls.filter((c) => c[0] === 'pause')).toEqual([]);
    controller.destroy?.();
  });

  it('does not throw on a pointerdown whose target is document (not an Element)', async () => {
    const fake = new FakeVideo();
    const playSpy = vi.spyOn(fake, 'play');
    platformRevertForR4B7c(fake, 900);
    const controller = createNetflixPlaybackController(() => asVideo(fake));
    await fake.play();
    expect(() => document.dispatchEvent(new Event('pointerdown', { bubbles: true }))).not.toThrow();
    await vi.advanceTimersByTimeAsync(950);
    expect(playSpy).toHaveBeenCalledTimes(2);
    controller.destroy?.();
  });
});

function platformRevertForR4B7c(video: FakeVideo, delayMs: number): void {
  let first = true;
  video.addEventListener('play', () => {
    if (!first) return;
    first = false;
    setTimeout(() => video.pause(), delayMs);
  });
}

describe('cueIndexAt', () => {
  const cues = [
    { id: 'a', start: 0, end: 1000, text: 'a', language: 'en' },
    { id: 'b', start: 1000, end: 2000, text: 'b', language: 'en' },
    { id: 'c', start: 3000, end: 4000, text: 'c', language: 'en' },
  ];

  it('finds the cue under the playhead', () => {
    expect(cueIndexAt(cues, 500)).toBe(0);
    expect(cueIndexAt(cues, 1000)).toBe(1);
    expect(cueIndexAt(cues, 3500)).toBe(2);
  });

  it('keeps the line just passed between cues and -1 before the first', () => {
    expect(cueIndexAt(cues, 2500)).toBe(1);
    expect(cueIndexAt(cues, 5000)).toBe(2);
  });
});

/**
 * Point 3 follow-up — the rate bridge belongs to the platforms that HAVE a
 * speed API.
 *
 * Only YouTube (`movie_player.setPlaybackRate`) and Netflix expose one. On
 * Disney+, Max, Prime and every generic host the bridge was a round trip that
 * could not succeed: the MAIN interceptor has no player API there, the reply
 * was a rejection, and the rate landed late in a follow-up microtask — the
 * study bar showed the old speed for a frame and an external `ratechange`
 * could race it.
 */
describe('rate application per platform', () => {
  const bridgeSpy = () => vi.spyOn(bridge, 'rateThroughMainWorld');

  it('writes the element directly on Disney+, Max, Prime and generic hosts', async () => {
    const spy = bridgeSpy();
    for (const platform of ['disney', 'hbo', 'prime', 'generic'] as const) {
      const fake = new FakeVideo();
      const controller = createMediaPlaybackController(() => asVideo(fake), { platform });
      controller.setRate(1.25);
      expect(controller.getRate(), platform).toBe(1.25);
    }
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('keeps the YouTube bridge (its API is the one that exists)', async () => {
    const spy = bridgeSpy().mockResolvedValue(undefined);
    const fake = new FakeVideo();
    const controller = createMediaPlaybackController(() => asVideo(fake), { platform: 'youtube' });
    controller.setRate(1.25);
    expect(spy).toHaveBeenCalledWith(1.25);
    await new Promise((r) => setTimeout(r, 0));
    expect(controller.getRate()).toBe(1.25);
    spy.mockRestore();
  });

  it('falls back to the element when the YouTube bridge rejects', async () => {
    const spy = bridgeSpy().mockRejectedValue(new Error('no api'));
    const fake = new FakeVideo();
    const controller = createMediaPlaybackController(() => asVideo(fake), { platform: 'youtube' });
    controller.setRate(0.75);
    await new Promise((r) => setTimeout(r, 0));
    expect(controller.getRate()).toBe(0.75);
    spy.mockRestore();
  });
});

/**
 * Un seek no cambia el estado de reproducción.
 *
 * Medido en mapple.fun (2026-12-13): su reproductor llama a `video.play()` en
 * CADA `canplay` (pila capturada: `onCanPlay ← …/_next/static/chunks/…js`), y
 * todo seek termina en `canplay`. Con eso, ±10 s, la línea de tiempo o «frase
 * siguiente» con el vídeo en pausa lo arrancaban. El falso de abajo reproduce
 * esa manía: en `canplay`, el «sitio» da play.
 */
class SiteAutoplayVideo extends FakeVideo {
  /** Veces que el SITIO llamó a play() desde su `canplay`. */
  sitePlays = 0;
  /** Veces que el vídeo dejó de verdad la reproducción. */
  realPauses = 0;
  /** Un seek dispara `canplay` en el mismo turno, como en mapple. */
  canPlayOnSeek = true;

  constructor() {
    super();
    this.addEventListener('pause', () => { this.realPauses += 1; });
    // Registrado ANTES que el listener del controlador, igual que el del sitio
    // (React lo monta con el reproductor): su play() corre primero.
    this.addEventListener('canplay', () => {
      this.sitePlays += 1;
      void this.play();
    });
  }

  override set currentTime(value: number) {
    super.currentTime = value;
    if (this.canPlayOnSeek) this.dispatchEvent(new Event('canplay'));
  }

  override get currentTime(): number {
    return super.currentTime;
  }
}

describe('a seek keeps the paused state', () => {
  /** El controlador como lo crea el adaptador de mapple. */
  const mapple = (fake: FakeVideo) =>
    createMediaPlaybackController(() => asVideo(fake), { platform: 'mapple' });

  it('el sitio arranca el vídeo en `canplay` y el controlador lo devuelve a pausa', async () => {
    const fake = new SiteAutoplayVideo();
    const controller = mapple(fake);
    await controller.seek(10_000);
    expect(fake.currentTime).toBe(10);
    expect(fake.sitePlays).toBe(1); // el sitio hizo lo suyo…
    expect(fake.paused).toBe(true); // …y seguimos en pausa
    expect(controller.isPaused()).toBe(true);
  });

  it('un `canplay` tardío (el buffer) también se corrige', async () => {
    const fake = new SiteAutoplayVideo();
    fake.canPlayOnSeek = false;
    const controller = mapple(fake);
    await controller.seek(20_000);
    expect(fake.paused).toBe(true);
    // El vídeo ya estaba listo para reproducir cuando llegó el canplay.
    fake.currentTime = 21;
    fake.dispatchEvent(new Event('canplay'));
    expect(fake.sitePlays).toBe(1);
    expect(fake.paused).toBe(true);
  });

  it('si la app encadena seek → play, el play gana', async () => {
    const fake = new SiteAutoplayVideo();
    const controller = mapple(fake);
    await controller.seek(30_000).then(() => controller.play());
    expect(fake.paused).toBe(false);
  });

  it('un play pedido DURANTE el seek también gana', async () => {
    const fake = new SiteAutoplayVideo();
    fake.canPlayOnSeek = false;
    const controller = mapple(fake);
    const seeking = controller.seek(40_000);
    await controller.play();
    await seeking;
    // El canplay del seek llega después: no debe deshacer el play del usuario.
    fake.dispatchEvent(new Event('canplay'));
    expect(fake.paused).toBe(false);
  });

  it('un vídeo reproduciéndose sigue reproduciéndose', async () => {
    const fake = new SiteAutoplayVideo();
    const controller = mapple(fake);
    await controller.play();
    await controller.seek(50_000);
    expect(fake.paused).toBe(false);
    expect(fake.realPauses).toBe(0);
  });

  it('en mapple, un vídeo ya en pausa no emite ni un pause de más', async () => {
    const fake = new SiteAutoplayVideo();
    const controller = mapple(fake);
    await controller.seek(60_000);
    expect(fake.paused).toBe(true);
    expect(fake.realPauses).toBe(1); // sólo el que deshace el play del sitio
  });

  it('en las demás plataformas no se arma nada: un play del sitio es del usuario', async () => {
    // La corrección podría pisar un play de verdad durante el buffer de un
    // seek; por eso sólo vale para las plataformas medidas.
    for (const platform of ['generic', 'youtube', 'disney', 'hbo', 'prime'] as const) {
      const fake = new SiteAutoplayVideo();
      const controller = createMediaPlaybackController(() => asVideo(fake), { platform });
      await controller.seek(70_000);
      expect(fake.paused, platform).toBe(false);
      expect(fake.realPauses, platform).toBe(0);
    }
  });

  it('la vigilancia termina: un canplay muy posterior ya es del usuario', async () => {
    vi.useFakeTimers();
    try {
      const fake = new SiteAutoplayVideo();
      fake.canPlayOnSeek = false;
      const controller = mapple(fake);
      await controller.seek(80_000);
      // Pasa la ventana del seek: el usuario da play con el reproductor del sitio.
      await vi.advanceTimersByTimeAsync(2000);
      void fake.play();
      fake.dispatchEvent(new Event('canplay'));
      expect(fake.paused).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * Y la pausa, en un sitio que se arranca solo en `canplay`, se reafirma: es el
 * rebote que el dueño describió («se pausa y se reanuda al instante»), medido en
 * mapple como `pause()` → `canplay` → `onCanPlay` → `play()`.
 */
describe('la pausa aguanta en un reproductor que se arranca en `canplay`', () => {
  it('la pausa del controlador vuelve a pausar si el sitio arranca en canplay', async () => {
    const fake = new SiteAutoplayVideo();
    fake.canPlayOnSeek = false;
    const controller = createMediaPlaybackController(() => asVideo(fake), { platform: 'mapple' });
    await controller.play();
    controller.pause();
    expect(fake.paused).toBe(true);
    // El sitio manda su `canplay` e intenta arrancar: la pausa se mantiene.
    fake.dispatchEvent(new Event('canplay'));
    expect(fake.paused).toBe(true);
    expect(fake.sitePlays).toBe(1);
  });

  it('el clic del escenario que el sitio atendió también se reafirma', async () => {
    const fake = new SiteAutoplayVideo();
    fake.canPlayOnSeek = false;
    // El sitio pausa primero (su propio manejador del clic) y luego arranca en
    // `canplay`; `holdPauseAgainstSiteRestart` es lo que llama la barra.
    fake.pause();
    holdPauseAgainstSiteRestart(asVideo(fake), 200);
    expect(fake.paused).toBe(true);
    fake.dispatchEvent(new Event('canplay'));
    expect(fake.paused).toBe(true);
  });

  it('pedir reproducir retira la reafirmación: el gesto siguiente manda', async () => {
    const fake = new SiteAutoplayVideo();
    fake.canPlayOnSeek = false;
    const controller = createMediaPlaybackController(() => asVideo(fake), { platform: 'mapple' });
    await controller.play();
    controller.pause();
    const pausesAfterPause = fake.realPauses;
    // El usuario vuelve a pulsar para reanudar…
    await controller.play();
    // …y llega el `canplay` del sitio: NO puede volver a pausarlo.
    fake.dispatchEvent(new Event('canplay'));
    expect(fake.paused, 'sigue reproduciendo').toBe(false);
    expect(fake.realPauses).toBe(pausesAfterPause);
  });

  it('un sitio sin esa manía no se ve afectado', async () => {
    const fake = new SiteAutoplayVideo();
    fake.canPlayOnSeek = false;
    const controller = createMediaPlaybackController(() => asVideo(fake), { platform: 'generic' });
    await controller.play();
    const pauses = fake.realPauses;
    controller.pause();
    expect(fake.realPauses, 'la pausa del controlador').toBe(pauses + 1);
    // El sitio vuelve a arrancarlo y aquí NO se reafirma: sin la tabla no se
    // arma nada, porque en sitios sin la manía eso podría pisar al usuario.
    fake.dispatchEvent(new Event('canplay'));
    expect(fake.realPauses).toBe(pauses + 1);
    expect(fake.paused).toBe(false);
  });
});
