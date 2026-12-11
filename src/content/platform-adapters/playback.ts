/**
 * PlaybackController implementations (docs/REDESIGN-V2.md §4.5, §3 H2).
 *
 * Two shapes:
 *  - `createMediaPlaybackController`: the HTML5 path. YouTube, Max, Prime,
 *    Disney+ and the generic adapter tolerate `video.currentTime` assignments
 *    for a seek (verified only against a local HTML5 player — see the F6
 *    report); rate, pause and play also live on the element.
 *  - `createNetflixPlaybackController`: seeks cross into the MAIN world and
 *    call `netflix.appContext.state.playerApp.getAPI().videoPlayer`. Writing
 *    `currentTime` on Netflix interrupts playback (error M7375), so this
 *    controller NEVER touches it: an unavailable player API makes `seek`
 *    reject, and the UI reports the line as not seekable instead of breaking
 *    the stream.
 *
 * Both take a getter instead of the element: streaming players replace their
 * `<video>` on SPA navigation, and a captured element would go stale.
 */
import type { PlaybackController, SubtitleSource } from './types';

/** Platform tags the HTML5 controller understands. */
type PlaybackPlatform = SubtitleSource['platform'];
import { muteThroughMainWorld, rateThroughMainWorld, seekThroughMainWorld, volumeThroughMainWorld } from './netflix-main-bridge';

/**
 * Study speeds. The prototype's own ladder (`lib/playback.ts`): the owned bar's
 * pill + popover offer all of them, and the keyboard/wheel helpers step through
 * the whole list — not just the three quick presets.
 */
export const PLAYBACK_SPEEDS: readonly number[] = [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5];
/** Three essential speeds for the COMPACT selector (the rail's footer and the
 *  floating study capsule), exactly as the prototype splits them. */
export const QUICK_SPEEDS: readonly number[] = [0.75, 1, 1.25];
/** `1.25x` → `1.25×`; the prototype's one formatting rule for a rate. */
export const fmtSpeed = (value: number): string => `${value}×`;
/** One pass of the active cue at this rate; the general speed is untouched. */
export const SLOW_REPLAY_RATE = 0.75;
const MIN_RATE = 0.25;
const MAX_RATE = 4;
const SEEK_TIMEOUT_MS = 1200;

export const clampRate = (rate: number): number => {
  if (!Number.isFinite(rate)) return 1;
  return Math.min(MAX_RATE, Math.max(MIN_RATE, rate));
};

/** Resolve once the element reports `seeked`, or after a short timeout for
 *  players that move the playhead without emitting it (some MSE builds). */
function seekElement(video: HTMLVideoElement, seconds: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener('seeked', finish);
      resolve();
    };
    video.addEventListener('seeked', finish, { once: true });
    try {
      video.currentTime = seconds;
    } catch {
      finish();
      return;
    }
    window.setTimeout(finish, SEEK_TIMEOUT_MS);
  });
}

/**
 * HTML5 controller. `getVideo()` is read on every call, never captured.
 *
 * `platform` decides HOW the rate is applied: only YouTube (and Netflix, in
 * its own controller) exposes a speed API worth a MAIN-world round trip. On
 * Disney+, Max, Prime and generic hosts that bridge could never succeed — no
 * player API exists there — so the rate is written straight to the element,
 * with no microtask between the click and the new speed.
 */
export function createMediaPlaybackController(
  getVideo: () => HTMLVideoElement | null,
  opts: { platform?: PlaybackPlatform } = {},
): PlaybackController {
  const useRateBridge = opts.platform === 'youtube';
  return {
    async seek(timeMs) {
      const video = getVideo();
      if (!video) throw new Error('no video element');
      const seconds = Math.max(0, timeMs) / 1000;
      await seekElement(video, seconds);
    },
    async play() {
      const video = getVideo();
      if (!video) return;
      await video.play();
    },
    pause() {
      const video = getVideo();
      if (!video) return;
      try {
        video.pause();
      } catch {
        /* a detached element throws; nothing to pause */
      }
    },
    getRate() {
      return getVideo()?.playbackRate ?? 1;
    },
    setRate(rate) {
      const video = getVideo();
      if (!video) return;
      const next = clampRate(rate);
      if (!useRateBridge) {
        try {
          video.playbackRate = next;
        } catch {
          /* the platform may freeze playbackRate; keep the old one */
        }
        return;
      }
      // YouTube: `movie_player.setPlaybackRate` keeps the native speed menu in
      // sync, so the API goes first and the element is the safety net.
      rateThroughMainWorld(next)
        .then(() => {
          try {
            video.playbackRate = next;
          } catch {
            /* the API already did it */
          }
        })
        .catch(() => {
          try {
            video.playbackRate = next;
          } catch {
            /* the platform may freeze playbackRate; keep the old one */
          }
        });
    },
    isPaused() {
      return getVideo()?.paused ?? true;
    },
    currentTimeMs() {
      return (getVideo()?.currentTime ?? 0) * 1000;
    },
  };
}

/**
 * Netflix paints this layer while it waits for the browser to release autoplay
 * on a cold load (F5 / first navigation). Its button is a `BUTTON` with a
 * stable `data-uia`; `cleanup-css.ts` deliberately leaves it VISIBLE (it hides
 * only the layer's title and the "back to browse" line), because it is the one
 * control Cadmium listens to in that state.
 */
const BLOCKED_LAYER_SELECTOR = '.watch-video--autoplay-blocked';
const BLOCKED_PLAY_SELECTOR = '[data-uia="player-blocked-play"]';

/**
 * The platform's own play button, but ONLY while its autoplay-blocked layer is
 * up (a stale node outside the layer is not a play control).
 */
export function blockedPlayButton(): HTMLButtonElement | null {
  if (typeof document === 'undefined' || typeof HTMLButtonElement === 'undefined') return null;
  const layer = document.querySelector(BLOCKED_LAYER_SELECTOR);
  if (!layer) return null;
  const button = layer.querySelector(BLOCKED_PLAY_SELECTOR);
  return button instanceof HTMLButtonElement ? button : null;
}

/**
 * How long after our delegated press Cadmium's own start is reverted.
 *
 * Measured on the watch page (Cadmium 6.0066.799.911): after ANY first play out
 * of the blocked state — ours (`video.play()`), the platform's OWN button with a
 * real trusted click, or its `videoPlayer.play()` API — Cadmium fires a single
 * `pause` from `syncWithVideoElement` 0.9–1.2 s later (`safeVideoElementPause`),
 * and the SECOND play then sticks. A `pause` the user (or we) asked for clears
 * the recovery below; this delay only has to outlast the platform's revert.
 */
const COLD_START_RETRY_MS = 1_500;

/**
 * Netflix controller. Play/pause and rate stay on the element (Netflix does
 * not fail on those); the seek is the fatal one, so it goes through the
 * player API in MAIN and is never emulated with `currentTime`.
 */
export function createNetflixPlaybackController(
  getVideo: () => HTMLVideoElement | null,
): PlaybackController {
  // One pending cold-start recovery per controller. Cleared by any pause WE
  // request (a real user pause must never be undone) and by a fresh play.
  let coldRecovery: number | null = null;
  const clearColdRecovery = () => {
    if (coldRecovery !== null && typeof window !== 'undefined') {
      window.clearTimeout(coldRecovery);
    }
    coldRecovery = null;
  };
  /**
   * The user's own workaround, once: measured, the first play out of the
   * blocked state is reverted by Cadmium and pressing play again works. Rather
   * than leave the video stopped after one press, re-request playback a beat
   * after that single revert. Never arms when the video is already playing, so
   * it cannot fight an active playback.
   */
  const armColdRecovery = () => {
    if (typeof window === 'undefined') return;
    clearColdRecovery();
    coldRecovery = window.setTimeout(() => {
      coldRecovery = null;
      const video = getVideo();
      if (!video || !video.paused) return;
      const again = blockedPlayButton();
      if (again) {
        again.click();
        return;
      }
      void video.play().catch(() => {});
    }, COLD_START_RETRY_MS);
  };
  return {
    async seek(timeMs) {
      await seekThroughMainWorld(Math.max(0, timeMs));
    },
    async play() {
      const video = getVideo();
      if (!video) return;
      clearColdRecovery();
      if (!video.paused) return;
      // Cold start with autoplay blocked: Cadmium ignores/reverts an external
      // `play()` and waits for its OWN button, so press that instead of the
      // element (the measured 0.9 s revert below is what follows).
      const blocked = blockedPlayButton();
      if (blocked) {
        blocked.click();
        armColdRecovery();
        return;
      }
      await video.play();
    },
    pause() {
      clearColdRecovery();
      const video = getVideo();
      if (!video) return;
      try {
        video.pause();
      } catch {
        /* detached element */
      }
    },
    getRate() {
      return getVideo()?.playbackRate ?? 1;
    },
    setRate(rate) {
      const video = getVideo();
      if (!video) return;
      const next = clampRate(rate);
      rateThroughMainWorld(next)
        .then(() => {
          try {
            video.playbackRate = next;
          } catch {
            /* the API already did it */
          }
        })
        .catch(() => {
          try {
            video.playbackRate = next;
          } catch {
            /* frozen playbackRate */
          }
        });
    },
    isPaused() {
      return getVideo()?.paused ?? true;
    },
    currentTimeMs() {
      return (getVideo()?.currentTime ?? 0) * 1000;
    },
    getVolume() {
      return getVideo()?.volume ?? 1;
    },
    isMuted() {
      return getVideo()?.muted ?? false;
    },
    setVolume(volume) {
      const video = getVideo();
      const next = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
      // Netflix keeps the level on the Cadmium session player: the `<video>`
      // is replaced on every episode and audio-track switch, so a write on
      // the element alone would be lost. The element is the fallback.
      volumeThroughMainWorld(next)
        .then(() => {
          if (video) video.volume = next;
        })
        .catch(() => {
          if (video) video.volume = next;
        });
    },
    setMuted(muted) {
      const video = getVideo();
      muteThroughMainWorld(muted)
        .then(() => {
          if (video) video.muted = muted;
        })
        .catch(() => {
          if (video) video.muted = muted;
        });
    },
  };
}


/**
 * Point 3: keeps Kivara's speed and the player's real rate in step.
 *
 *  -  — call right before handing  to the controller:
 *    the next  within the echo window is OUR apply echoing back.
 *  - A  that disagrees with what we just applied is a platform
 *    revert: re-apply ONCE, and if it reverts again accept the platform's
 *    rate (no fight) — reported through .
 *  - A  outside the echo window is the user moving the NATIVE
 *    menu: Kivara's speed follows it through .
 */
interface RateSyncHandlers {
  apply(rate: number): void;
  accept(rate: number): void;
  onPlatformRevert?(rate: number): void;
}

export function createRateSync(
  video: HTMLVideoElement,
  handlers: RateSyncHandlers,
  opts: { echoMs?: number; shouldAccept?: (rate: number) => boolean } = {},
): { applied(rate: number): void; detach(): void } {
  const echoMs = opts.echoMs ?? 600;
  let lastApplied: number | null = null;
  let appliedAt = 0;
  let retried = false;
  const onChange = () => {
    const actual = video.playbackRate;
    if (lastApplied !== null && Date.now() - appliedAt < echoMs) {
      if (Math.abs(actual - lastApplied) < 0.01) return; // our own echo
      if (!retried) {
        retried = true;
        appliedAt = Date.now();
        handlers.apply(lastApplied);
        return;
      }
      // It reverted again: the platform wins, no loop.
      lastApplied = null;
      if (opts.shouldAccept?.(actual) ?? true) handlers.accept(actual);
      handlers.onPlatformRevert?.(actual);
      return;
    }
    lastApplied = null;
    if (opts.shouldAccept?.(actual) ?? true) handlers.accept(actual);
  };
  video.addEventListener('ratechange', onChange);
  return {
    applied(rate: number) {
      lastApplied = rate;
      appliedAt = Date.now();
      retried = false;
    },
    detach() {
      video.removeEventListener('ratechange', onChange);
    },
  };
}
