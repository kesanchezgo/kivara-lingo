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
/**
 * Cuánto se vigila tras un seek hecho en pausa. El arranque del sitio llega con
 * el `canplay` del propio seek (medido en mapple: el mismo turno que `seeked`);
 * la ventana sólo tiene que cubrir un `canplay` tardío por buffer.
 */
const SEEK_PAUSE_HOLD_MS = 1500;
/**
 * Plataformas cuyo reproductor arranca el vídeo en CADA `canplay` (medido).
 *
 * mapple.fun (2026-12-13): pila capturada tras `v.pause(); v.currentTime += 10`
 * → `HTMLMediaElement.play ← onCanPlay (…/_next/static/chunks/2mfu8qjvmy4b4.js)`.
 *
 * Es una tabla y no «para todos» a propósito: la corrección vuelve a pausar un
 * vídeo que el sitio acaba de arrancar, y en un sitio que NO tiene la manía eso
 * podría pisar un play de verdad del usuario durante el buffer de un seek. En
 * los demás sitios no se toca nada; al medir la manía en uno nuevo, se añade
 * aquí (docs/PLATFORM-INTEGRATION.md §6).
 */
const AUTOPLAY_ON_CANPLAY: Partial<Record<PlaybackPlatform, true>> = { mapple: true };

/**
 * ¿Este sitio vuelve a arrancar el vídeo solo en `canplay`?
 *
 * Lo pregunta quien pausa fuera del controlador (el clic en el escenario, donde
 * el sitio pausa primero) para poder reafirmar la pausa igual que el
 * controlador: medido en mapple, pausar y que llegue un `canplay` lo devuelve a
 * reproducción (`onCanPlay` de sus chunks) — «se pausa y se reanuda al
 * instante», lo que reportó el dueño.
 */
export function siteRestartsOnCanPlay(platform: PlaybackPlatform | undefined): boolean {
  return AUTOPLAY_ON_CANPLAY[platform ?? 'generic'] === true;
}

/**
 * Reafirma «en pausa» durante un momento: cada vez que el sitio lo arranque
 * (`canplay`, `play`), se vuelve a pausar. La ventana es corta y termina sola,
 * así que un `play` posterior del usuario nunca se pisa.
 */
export function holdPauseAgainstSiteRestart(
  video: HTMLVideoElement,
  windowMs: number = SEEK_PAUSE_HOLD_MS,
): () => void {
  const until = Date.now() + windowMs;
  const restore = () => {
    if (Date.now() > until) return;
    if (!video.paused) video.pause();
  };
  restore();
  video.addEventListener('canplay', restore);
  video.addEventListener('play', restore);
  /**
   * Cancelar. Hace falta porque el gesto SIGUIENTE del usuario manda: sin esto,
   * pausar dejaba la reafirmación armada y al volver a pulsar para reanudar,
   * ésta lo volvía a pausar — «se despausa y se pausa rápido, tengo que volver a
   * presionar», lo que reportó el dueño.
   */
  const cancel = (): void => {
    video.removeEventListener('canplay', restore);
    video.removeEventListener('play', restore);
    window.clearTimeout(timer);
  };
  const timer = window.setTimeout(cancel, windowMs);
  return cancel;
}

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
  const holdPause = AUTOPLAY_ON_CANPLAY[opts.platform ?? 'generic'] === true;
  /** La reafirmación de pausa viva, para poder cancelarla en cuanto piden play. */
  let cancelPauseHold: (() => void) | null = null;
  /** Sube con cada `play()` pedido A TRAVÉS de este controlador. */
  let playRequests = 0;
  /**
   * Un seek NO cambia el estado de reproducción: en pausa, sigue en pausa.
   *
   * Medido en mapple.fun (2026-12-13): su reproductor tiene un `onCanPlay`
   * que llama a `video.play()` en CADA `canplay`, y todo seek termina en
   * `canplay`. Pila capturada tras `v.pause(); v.currentTime += 10`:
   *   `HTMLMediaElement.play ← onCanPlay (…/_next/static/chunks/2mfu8qjvmy4b4.js)`
   * Con eso, nuestros ±10 s, la línea de tiempo o «frase siguiente» con el
   * vídeo en pausa lo ARRANCABAN — al revés que el prototipo y que Netflix.
   *
   * Si el vídeo estaba en pausa antes del seek y el sitio lo arranca, se
   * vuelve a pausar; pero sólo si nadie pidió `play()` por el controlador
   * desde entonces (el usuario dio play durante el seek, o la app encadenó
   * `seek().then(() => play())`). Sólo en las plataformas de
   * `AUTOPLAY_ON_CANPLAY`: en las demás no se arma nada.
   */
  const holdPauseAfterSeek = (video: HTMLVideoElement, requestAtSeek: number): void => {
    const restore = () => {
      if (playRequests !== requestAtSeek) return;
      if (!video.paused) video.pause();
    };
    restore();
    video.addEventListener('canplay', restore, { once: true });
    window.setTimeout(() => video.removeEventListener('canplay', restore), SEEK_PAUSE_HOLD_MS);
  };
  return {
    async seek(timeMs) {
      const video = getVideo();
      if (!video) throw new Error('no video element');
      const seconds = Math.max(0, timeMs) / 1000;
      const wasPaused = video.paused;
      const requestAtSeek = playRequests;
      await seekElement(video, seconds);
      if (holdPause && wasPaused) holdPauseAfterSeek(video, requestAtSeek);
      else cancelPauseHold?.();
    },
    async play() {
      const video = getVideo();
      if (!video) return;
      playRequests += 1;
      // Pedir reproducir retira cualquier reafirmación de pausa en vuelo.
      cancelPauseHold?.();
      cancelPauseHold = null;
      // OJO: esto resuelve sólo cuando el vídeo ARRANCA de verdad, así que una
      // fuente atascada lo deja pendiente para siempre. Quien lo ESPERE en un
      // camino que el usuario no puede cancelar tiene que acotarlo
      // (`withDeadline`, media-wait.ts; el guardado y el shadowing ya lo hacen).
      // Los avisos y los atajos lo piden con `void … .catch()` a propósito.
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
      // En un sitio que se arranca solo en `canplay`, la pausa se reafirma un
      // momento: si no, el `onCanPlay` del sitio la deshace.
      if (holdPause) {
        cancelPauseHold?.();
        cancelPauseHold = holdPauseAgainstSiteRestart(video);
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
 * How long after OUR play request a `pause` on the element is read as the
 * platform's own revert.
 *
 * Measured on the watch page (Cadmium 6.0066.799.911, 6 cold loads): after the
 * FIRST start out of the autoplay-blocked state — ours (`video.play()`), the
 * platform's OWN button with a real trusted click, or its `videoPlayer.play()`
 * API — Cadmium fires exactly ONE `pause` from
 * `safeVideoElementPause ← syncWithVideoElementInternal`. From OUR click to that
 * `pause`: 0.86–0.97 s (n=6); timed from the media `play` event it is 0.55–0.57 s.
 * The SECOND start sticks.
 *
 * A FIXED timer cannot chase it: at 1.5 s it fired BEFORE the revert in some
 * loads (the element still looked live, so nothing re-requested and the revert
 * then paused it for good) and after it in others, and a previous trace saw the
 * same revert as late as ~1.6 s. So the revert is caught on the EVENT, and this
 * window only bounds how long we keep that listener — comfortably past the
 * slowest measured revert, and short enough that a human's next deliberate
 * gesture is outside it.
 */
const COLD_REVERT_WINDOW_MS = 2_500;

/**
 * Netflix controller. Play/pause and rate stay on the element (Netflix does
 * not fail on those); the seek is the fatal one, so it goes through the
 * player API in MAIN and is never emulated with `currentTime`.
 */
export function createNetflixPlaybackController(
  getVideo: () => HTMLVideoElement | null,
): PlaybackController {
  /**
   * The single pending revert watch (at most one retry per play request).
   * While armed, a `pause` on the element is read as Cadmium reverting our own
   * start — never as a user pause: OUR `pause()` disarms first, so a pause the
   * user asked for can never be undone.
   */
  let watch: { timer: number; detach: () => void } | null = null;
  const disarm = () => {
    if (!watch) return;
    watch.detach();
    if (typeof window !== 'undefined') window.clearTimeout(watch.timer);
    watch = null;
  };
  /** One-shot boot watch for a start Netflix initiated without controller.play(). */
  let boot: { timer: number; detach: () => void } | null = null;
  let bootUsed = false;
  let initialVideo: HTMLVideoElement | null = null;
  let onInitialPlay: (() => void) | null = null;
  const detachBootListeners = () => {
    document.removeEventListener('keydown', onBootKeyDown, true);
    document.removeEventListener('pointerdown', onBootPointerDown, true);
    document.removeEventListener('visibilitychange', onBootVisibility);
  };
  const disarmBoot = () => {
    if (initialVideo && onInitialPlay) initialVideo.removeEventListener('play', onInitialPlay);
    onInitialPlay = null;
    detachBootListeners();
    if (!boot) return;
    boot.detach();
    if (typeof window !== 'undefined') window.clearTimeout(boot.timer);
    boot = null;
  };
  const isPauseKey = (event: KeyboardEvent): boolean => {
    if (event.ctrlKey || event.altKey || event.metaKey) return false;
    const t = event.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return false;
    return [' ', 'k', 'K', 'MediaPlayPause'].includes(event.key) || event.code === 'Space';
  };
  const onBootKeyDown = (event: Event) => {
    if (isPauseKey(event as KeyboardEvent)) disarmBoot();
  };
  const onBootPointerDown = (event: Event) => {
    const target = event.target;
    if (target === initialVideo || (target instanceof Element && target.closest('.watch-video, #kivara-lingo-video-host'))) disarmBoot();
  };
  const onBootVisibility = () => {
    if (document.hidden) disarmBoot();
  };
  const armBootRevert = () => {
    if (typeof document === 'undefined' || typeof window === 'undefined' || bootUsed) return;
    disarmBoot();
    bootUsed = true;
    document.addEventListener('keydown', onBootKeyDown, true);
    document.addEventListener('pointerdown', onBootPointerDown, true);
    document.addEventListener('visibilitychange', onBootVisibility);
    const video = initialVideo ?? getVideo();
    if (!video) { disarmBoot(); return; }
    let retried = false;
    const onPause = () => {
      if (retried) { disarmBoot(); return; }
      retried = true;
      const again = blockedPlayButton();
      if (again) {
        again.click();
        disarmBoot();
        return;
      }
      const target = getVideo();
      if (target) void target.play().catch(() => {});
      // Netflix's cold-load revert can re-enable captions on the retry.
      try {
        if (sessionStorage.getItem('kivara:subtitles-off') === '1') {
          window.postMessage({ source: 'kivara-lingo:reapply-subtitles-off' }, '*');
        }
      } catch { /* best effort */ }
      disarmBoot();
    };
    video.addEventListener('pause', onPause);
    const timer = window.setTimeout(disarmBoot, COLD_REVERT_WINDOW_MS);
    boot = { timer, detach: () => video.removeEventListener('pause', onPause) };
  };
  // Only arm on a video already playing early in a chapter (< 5 s); otherwise
  // wait for the first `play` event on that exact element.
  const initial = typeof document !== 'undefined' ? getVideo() : null;
  if (initial && !initial.paused && initial.currentTime < 5) {
    initialVideo = initial;
    armBootRevert();
  } else if (initial && initial.paused) {
    initialVideo = initial;
    onInitialPlay = () => {
      if (!initial.paused) armBootRevert();
      else disarmBoot();
    };
    initial.addEventListener('play', onInitialPlay, { once: true });
  }
  /**
   * Wait for the platform's one revert and, when it arrives, re-request
   * playback ONCE — over the same route as the original request (the platform
   * button while its layer is still up, otherwise the element). A second
   * `pause` inside the window ends the watch with NO further retry, so it can
   * never loop; a `pause` that never comes just expires the window.
   */
  const armRevertWatch = () => {
    if (typeof window === 'undefined') return;
    disarm();
    const video = getVideo();
    if (!video) return;
    let retried = false;
    const onPause = () => {
      if (retried) {
        disarm();
        return;
      }
      retried = true;
      const again = blockedPlayButton();
      if (again) {
        again.click();
        return;
      }
      const target = getVideo();
      if (target) void target.play().catch(() => {});
    };
    video.addEventListener('pause', onPause);
    const timer = window.setTimeout(disarm, COLD_REVERT_WINDOW_MS);
    watch = { timer, detach: () => video.removeEventListener('pause', onPause) };
  };
  return {
    async seek(timeMs) {
      // A study seek is not a user pause gesture: an in-flight boot revert
      // must not restart the video while the user is reading.
      disarmBoot();
      await seekThroughMainWorld(Math.max(0, timeMs));
    },
    async play() {
      const video = getVideo();
      if (!video) return;
      // A redundant request — the element already plays — must NOT drop the
      // watch a previous start armed: that watch is exactly what catches the
      // platform's revert of THAT start. Only a real (re)start re-arms it, so
      // the early return comes BEFORE the disarm.
      if (!video.paused) return;
      disarmBoot();
      disarm();
      // Cold start with autoplay blocked: Cadmium ignores/reverts an external
      // `play()` and waits for its OWN button, so press that instead of the
      // element. Either way the platform's single revert is caught on the
      // `pause` EVENT below, not by a fixed delay.
      const blocked = blockedPlayButton();
      if (blocked) {
        blocked.click();
        armRevertWatch();
        return;
      }
      armRevertWatch();
      // Mismo aviso que el controlador HTML5: resuelve al ARRANCAR, así que un
      // stream atascado lo deja pendiente. Acótalo en quien lo espere sin
      // salida (`withDeadline`, media-wait.ts).
      await video.play();
    },
    pause() {
      disarm();
      disarmBoot();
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
    destroy() {
      disarm();
      disarmBoot();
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
