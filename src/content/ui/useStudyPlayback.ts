/**
 * Study playback (F6): auto-pause, loop, previous/next line, replay, slow
 * repeat and speed, on top of the platform PlaybackController
 * (docs/REDESIGN-V2.md §7 F6, §4.5).
 *
 * Every jump and rate change goes through the controller; nothing here reads
 * or writes `video.currentTime`. The behaviours mirror the prototype
 * (`kvl:autoPauseCue` becomes `store.study.autoPauseCue`; loop and speed are
 * per-device UI state, so they live in `chrome.storage.local`).
 *
 * Pause ownership is the repo's rule (`kivaraPausedRef`): only a pause Kivara
 * requested is a pause Kivara may undo. A user gesture (play button, line
 * click, previous/next) resumes unconditionally — that is what they asked for.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
} from 'react';
import { useKivaraStore } from '../../shared/use-kivara-store';
import { dbg } from '../../shared/logger';
import { createChromeLocalStore } from '../../shared/chrome-local-store';
import { useChromeLocal } from '../../ui/hooks/useChromeLocal';
import type { PlaybackController, SubtitleCue } from '../platform-adapters/types';
import { clampRate, createRateSync, PLAYBACK_SPEEDS, SLOW_REPLAY_RATE } from '../platform-adapters/playback';

/* ── Clock, outside React ────────────────────────────────────────────────
 * The transcript's per-line progress bar is the only surface that follows the
 * playhead; keeping the time in a module store means App re-renders on cue
 * boundaries only, not at 10 Hz.
 */
let clockMs = 0;
const clockListeners = new Set<() => void>();

let clockNotifications = 0;

function publishTime(ms: number): void {
  // PR #174: a PAUSED video re-publishes the same millisecond every 100 ms;
  // notifying identical values re-rendered the subscribed leaves ten times a
  // second while nothing moved.
  if (ms === clockMs) return;
  clockMs = ms;
  clockNotifications += 1;
  clockListeners.forEach((listener) => listener());
}

function subscribeClock(listener: () => void): () => void {
  clockListeners.add(listener);
  return () => clockListeners.delete(listener);
}

/** The subscription that never subscribes: for surfaces that are OFF screen. */
const subscribeClockIdle = (): (() => void) => () => {};

/**
 * Live playhead, ms. Re-renders the caller on every tick: use it in leaves
 * only. `enabled === false` (PR #174) reads the clock WITHOUT subscribing —
 * a hidden tray must hold zero render surfaces, because an idle headless
 * compositor turns every needless 10 Hz render into GPU work.
 */
export function usePlaybackTimeMs(enabled = true): number {
  return useSyncExternalStore(enabled ? subscribeClock : subscribeClockIdle, () => clockMs, () => clockMs);
}

/**
 * PR #173: the same playhead WITHOUT subscribing. Event handlers and seek
 * math (the ±10 s buttons) read it synchronously — a subscriber re-renders at
 * the tick rate, and the tray's owner must not be a 10 Hz render surface.
 */
export function readPlaybackTimeMs(): number {
  return clockMs;
}

/** Test seam (pr173): drive the clock exactly the way a tick does. */
export function __publishPlaybackTimeForTests(ms: number): void {
  publishTime(ms);
}

/** Test seam (pr173): how many surfaces subscribe to the clock right now. */
export function __playbackClockListenerCount(): number {
  return clockListeners.size;
}

/** Test seam (pr174): how many times the clock actually notified anyone. */
export function __playbackClockNotificationCount(): number {
  return clockNotifications;
}

/** Playhead polling period, ms. */
const TICK_MS = 100;
/**
 * Video may run this far ahead of wall-clock × rate before a tick counts as a
 * jump. It absorbs timer coalescing and keyframe rounding; a real scrub moves
 * the playhead by seconds while the clock barely moves.
 */
const JUMP_MARGIN_MS = 250;

const loopStore = createChromeLocalStore<boolean>('kvl:study.loop', false);
const speedStore = createChromeLocalStore<number>('kvl:study.speed', 1, (raw) =>
  typeof raw === 'number' && Number.isFinite(raw) ? clampRate(raw) : 1,
);

export type PauseOwner = 'none' | 'lookup' | 'auto-cue' | 'explain' | 'manual' | 'capture';

export interface StudyPlaybackOptions {
  controller: PlaybackController | null;
  cues: readonly SubtitleCue[];
  /** The element, so a platform-initiated play clears our auto-pause state. */
  video?: HTMLVideoElement | null;
  /** The owner's pause flag (App's `kivaraPausedRef`). */
  pausedByKivara: MutableRefObject<boolean>;
  /** The owner's pause-ownership ref (App's `pauseOwnerRef`). */
  pauseOwner?: MutableRefObject<PauseOwner> | null;
  /** True while a capture is recording: no loop, no auto-pause, speed 1×. */
  suspended?: boolean;
  /** True while the extension is switched off: freezes and releases heldCue. */
  disabled?: boolean;
  /** True during a temporary capture: freezes but keeps heldCue. */
  capturing?: boolean;
  /**
   * Multi-line A–B loop, as cue indices. When set, crossing the END of the
   * range's last cue jumps back to its first one; the single-cue loop is
   * ignored for as long as the range exists.
   */
  loopRange?: { start: number; end: number } | null;
  /** Optional owner setter for `loopRange` (App owns the state). */
  setLoopRange?: ((range: { start: number; end: number } | null) => void) | null;
}

export interface StudyPlayback {
  /** Index of the cue under the playhead right now (read live, not rendered). */
  getActiveIndex(): number;
  /** Jump to a cue. `play` defaults to true (a line click starts playing). */
  seekCue(index: number, play?: boolean): void;
  prev(): void;
  next(): void;
  replay(): void;
  /**
   * One pass of a cue at 0.75×, ending paused; the general rate is restored.
   * Pass the cue index to replay THAT line (the rail's per-row button and the
   * explain card), or nothing for the active one.
   */
  replaySlow(cueIndex?: number): void;
  togglePlay(): void;
  /** Pause that Kivara owns (auto-pause, explain, lookup). Safe to resume later. */
  pauseForStudy(): void;
  /** Resume only when Kivara is the one that paused (with an explicit owner). */
  resumeIfKivaraPaused(owner?: PauseOwner): void;
  /** Tag the current Kivara pause with its owner. */
  markPauseOwner(owner: PauseOwner): void;
  /** Current pause owner, for surfaces sharing `pausedByKivara`. */
  pauseOwner(): PauseOwner;
  /** Cancel any in-flight seek / stale `.then(play())` (owned scrub, pause gesture). */
  cancelInFlightSeek(): void;
  clearIntendedCue(): void;
  releaseSlowOnce(): void;
  clearHeld(): void;
  markAutoPaused(value: boolean): void;
  resume(): void;
  loop: boolean;
  setLoop(value: boolean): void;
  /** Set/clear the A–B range, disabling simple loop while it is active. */
  setLoopRange(range: { start: number; end: number } | null): void;
  speed: number;
  setSpeed(value: number): void;
  stepSpeed(direction: 1 | -1): number;
  /** True when the last pause came from the end-of-cue auto-pause. */
  autoPaused: boolean;
  /** The same flag as a ref, for listeners that must not re-subscribe. */
  autoPausedRef: MutableRefObject<boolean>;
  /**
   * Snapshot of the exact cue whose end triggered AutoPause/replaySlow.
   * Published as the single source of truth while the pause is held so the
   * plate never vanishes or jumps to cue B during the 50 ms adapter race.
   */
  heldCue: SubtitleCue | null;
  /** Exact index of `heldCue` in `cues` (for rail active row/peek/next/prev). */
  heldCueIndex: number | null;
  /** Same cue snapshot as a ref, for long-lived listeners. */
  heldCueRef: MutableRefObject<SubtitleCue | null>;
}

/**
 * PR #170: the rate the MEDIA must be at after a suspension change.
 *
 * Suspension (a card capture, or the extension switched off) pins 1× so the
 * platform is left as it was; when it lifts with the extension still on, the
 * user's own study speed comes back — otherwise the next cue plays at 1× and
 * the speed control looks broken. Pure, so the 1.25× case is pinned by a test
 * instead of by a chrome.storage round trip.
 */
export function rateOnSuspensionChange(suspended: boolean, userSpeed: number): number {
  return suspended ? 1 : userSpeed;
}

export function useStudyPlayback({
  controller,
  cues,
  video = null,
  pausedByKivara,
  pauseOwner = null,
  suspended = false,
  disabled = false,
  capturing = false,
  loopRange = null,
  setLoopRange: setLoopRangeProp = null,
}: StudyPlaybackOptions): StudyPlayback {
  const frozen = disabled || capturing || suspended;
  const autoPause = useKivaraStore((state) => state.study.autoPauseCue);
  const loop = useChromeLocal(loopStore);
  const speed = useChromeLocal(speedStore);
  const [autoPaused, setAutoPaused] = useState(false);
  const autoPausedRef = useRef(false);
  const [heldCue, setHeldCue] = useState<SubtitleCue | null>(null);
  const [heldCueIndex, setHeldCueIndex] = useState<number | null>(null);
  const heldCueRef = useRef<SubtitleCue | null>(null);
  const heldCueIndexRef = useRef<number | null>(null);

  /** Single place that keeps the state and the ref in step. */
  const markAutoPaused = useCallback((value: boolean) => {
    autoPausedRef.current = value;
    setAutoPaused(value);
  }, []);
  const holdCue = useCallback((cue: SubtitleCue | null, index: number | null) => {
    heldCueRef.current = cue;
    heldCueIndexRef.current = index;
    setHeldCue(cue);
    setHeldCueIndex(index);
  }, []);
  const clearHeld = useCallback(() => {
    if (heldCueRef.current === null && heldCueIndexRef.current === null) return;
    holdCue(null, null);
  }, [holdCue]);

  // Latest values for the interval, which is created once per controller.
  const cuesRef = useRef(cues);
  cuesRef.current = cues;
  const loopRef = useRef(loop);
  loopRef.current = loop;
  const loopRangeRef = useRef(loopRange);
  loopRangeRef.current = loopRange;
  const speedRef = useRef(speed);
  speedRef.current = speed;

  // Point 3: every rate Kivara writes is MARKED, so a ratechange within the
  // echo window is ours, and one that disagrees is the platform reverting —
  // retried once, then the platform's rate is accepted (no fight). A
  // ratechange outside any armed window is the user on the NATIVE menu, and
  // Kivara's speed follows it through the store.
  const rateSyncRef = useRef<ReturnType<typeof createRateSync> | null>(null);
  const applyRateRef = useRef((_rate: number) => {});
  applyRateRef.current = (rate: number) => {
    rateSyncRef.current?.applied(rate);
    controller?.setRate(rate);
  };
  const autoPauseRef = useRef(autoPause);
  autoPauseRef.current = autoPause;
  const suspendedRef = useRef(frozen);
  suspendedRef.current = frozen;
  // PR #170: suspension (a capture, or the extension switched off) has to
  // leave the MEDIA as the platform had it — the tick below already stops
  // crossing cue ends, but a rate we applied used to outlive us: Netflix kept
  // playing at 0.75× after "apagar" and nothing put it back. And when the
  // suspension ENDS with the extension still on (a card capture finished) the
  // user's own study speed must come back, or the next cue plays at 1×.
  const wasSuspendedRef = useRef(frozen);
  useEffect(() => {
    const was = wasSuspendedRef.current;
    wasSuspendedRef.current = frozen;
    if (was === frozen) return;
    applyRateRef.current(rateOnSuspensionChange(frozen, speedRef.current));
  }, [frozen]);
  const slowOnceRef = useRef(false);
  const lastTimeRef = useRef(0);
  /** Wall clock at the previous tick. The jump guard compares the video
   * advance against the REAL elapsed time, so a hidden tab that coalesces
   * ticks into one-per-second does not look like a scrub. */
  const lastNowRef = useRef(0);
  /** The cue that contained the previous tick. Contiguous VTT cues start
   * exactly where the previous one ends, so at the crossing tick the cue
   * under the playhead is ALREADY the next one — the end that was crossed
   * belongs to this one. Comparing against the current cue never fires. */
  const activeCueRef = useRef<SubtitleCue | null>(null);
  const activeIndexRef = useRef<number>(-1);
  const controllerRef = useRef(controller);
  controllerRef.current = controller;

  /**
   * Un seek intencional a un cue (o al inicio de un bucle) fija un margen de
   * entrada: si MSE aterriza en un keyframe anterior (`target.start - 20..500
   * ms`), el playhead está todavía en la línea PREVIA. Durante ese margen no
   * se dispara fin de cue / loop / auto-pausa / fin de pasada lenta de la línea
   * anterior, y `getActiveIndex()` / `replay()` apuntan al cue pedido.
   * Se limpia en cuanto el playhead entra en `target` o avanza claramente más
   * allá del destino (un scrub del usuario).
   */
  const intendedCueRef = useRef<{ index: number; startMs: number; targetMs: number } | null>(null);
  const clearIntendedCue = useCallback(() => { intendedCueRef.current = null; }, []);
  const ENTRY_MARGIN_MS = 650;
  /** True only while the playhead is BEFORE the intended cue's start (the
   *  keyframe-rounding window). Once we enter the cue, normal crossing rules
   *  apply — a slow pass must still end at that cue's end. */
  const inPreEntry = useCallback((timeMs: number): boolean => {
    const intended = intendedCueRef.current;
    if (!intended) return false;
    const target = cuesRef.current[intended.index];
    if (!target) { intendedCueRef.current = null; return false; }
    if (timeMs >= target.start || timeMs < target.start - ENTRY_MARGIN_MS) {
      intendedCueRef.current = null;
      return false;
    }
    return true;
  }, []);
  const intendedActiveIndex = useCallback((timeMs: number): number => {
    const intended = intendedCueRef.current;
    if (!intended || !inPreEntry(timeMs)) return -1;
    return intended.index;
  }, [inPreEntry]);

  const getActiveIndex = useCallback((): number => {
    const active = controllerRef.current;
    if (!active) return -1;
    const time = active.currentTimeMs();
    const intentional = intendedActiveIndex(time);
    if (intentional >= 0) return intentional;
    return cueIndexAt(cuesRef.current, time);
  }, [intendedActiveIndex]);

  /**
   * Point the crossing bookkeeping at the cue under `timeMs`, without treating
   * the move that got us there as playback.
   *
   * A SEEK is a jump, not a tick: the playhead skips a span of time, so the
   * previous/current pair says nothing about the cue having played out. Both
   * halves must be re-anchored at the DESTINATION, exactly as `seekCue` always
   * did — otherwise a forward jump looks like crossing the end of the cue we
   * left (loop yanks the user back, or auto-pause fires mid-cue) and a
   * backward jump leaves `activeCueRef` pointing at a cue the playhead is no
   * longer near.
   */
  const anchorAt = useCallback((timeMs: number): void => {
    const list = cuesRef.current;
    const index = cueIndexAt(list, timeMs);
    lastTimeRef.current = timeMs;
    activeCueRef.current = index >= 0 ? list[index] : null;
    activeIndexRef.current = index;
  }, []);

  // ── Seek generation / in-flight target ────────────────────────────────
  // Netflix's MAIN-world seek is asynchronous: the bridge answers once the
  // player API accepts the command, and the `<video>` may still be at the OLD
  // time for hundreds of ms while ticks continue at 100 ms. A generation token
  // makes every pending `.then(...)` answer to the LATEST intent, so a user
  // pause or a newer seek cancels a stale `play()`, and `tick()` never reads
  // pre-seek time as a cue crossing or re-anchors the active cue to it.
  const seekGenRef = useRef(0);
  const inFlightSeekRef = useRef<{ gen: number; targetMs: number } | null>(null);
  const studySeekRef = useRef<{ gen: number; targetMs: number } | null>(null);
  const beginStudySeek = useCallback((targetMs: number, cueIndex: number | null = null): number => {
    seekGenRef.current += 1;
    const gen = seekGenRef.current;
    inFlightSeekRef.current = { gen, targetMs };
    studySeekRef.current = { gen, targetMs };
    slowOnceRef.current = false;
    clearHeld();
    markAutoPaused(false);
    if (cueIndex !== null) {
      const target = cuesRef.current[cueIndex];
      intendedCueRef.current = target ? { index: cueIndex, startMs: target.start, targetMs } : null;
    } else {
      intendedCueRef.current = null;
    }
    return gen;
  }, [clearHeld, markAutoPaused]);
  const cancelInFlightSeek = useCallback((): void => {
    seekGenRef.current += 1;
    inFlightSeekRef.current = null;
  }, []);
  useEffect(() => {
    if (!controller) return;
    let disposed = false;
    const tick = () => {
      if (disposed) return;
      const nowMs = performance.now();
      const elapsedMs = Math.max(0, nowMs - lastNowRef.current);
      lastNowRef.current = nowMs;
      const time = controller.currentTimeMs();
      publishTime(time);
      const list = cuesRef.current;
      const inFlight = inFlightSeekRef.current;
      if (inFlight && time >= inFlight.targetMs - 600) inFlightSeekRef.current = null;
      const preEntry = inPreEntry(time);
      const preEntryIndex = preEntry ? intendedCueRef.current!.index : -1;
      // Mientras el seek en vuelo no ha llegado, el reloj sigue en la posición
      // anterior: NO puede re-anchorar ni disparar un cruce de cue.
      if (inFlight && Math.abs(time - inFlight.targetMs) > 600) return;
      // En la ventana previa al keyframe, el reloj del crossing bookkeeping es
      // el CUE PEDIDO (el anterior ya se reprodujo antes del seek), y la
      // posición de referencia para el cruce es el inicio de ese cue.
      const index = preEntry ? preEntryIndex : cueIndexAt(list, time);
      const cue = index >= 0 ? list[index] : null;
      const previous = lastTimeRef.current;
      lastTimeRef.current = time;
      const endedCue = activeCueRef.current;
      const endedIndex = activeIndexRef.current;
      activeCueRef.current = cue;
      activeIndexRef.current = index;
      if (suspendedRef.current) {
        slowOnceRef.current = false;
        return;
      }
      // Mientras el playhead está en el margen de entrada de un seek pedido,
      // la línea ANTERIOR no puede agotarse (no se la ha oído): ni loop
      // simple, ni auto-pausa, ni fin de pasada lenta, ni A–B.
      const rate = controller.getRate();
      const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
      const expectedAdvanceMs = elapsedMs * safeRate;
      const normalCrossing = time - previous <= expectedAdvanceMs + JUMP_MARGIN_MS
        && endedCue !== null
        && previous < endedCue.end
        && time >= endedCue.end;
      const crossed = normalCrossing;
      // Condensar silencios: sólo mientras se reproduce, nunca dentro de un
      // cue activo ni con bucle, A–B, pasada lenta o seek en vuelo. El umbral
      // de 800 ms deja intactos los silencios cortos entre líneas.
      const activeCue = cue && time <= cue.end + 180 ? cue : null;
      const nextCue = list.find((c) => c.start > time + 200);
      const canCondense = useKivaraStore.getState().study.condenseSilences
        && !controller.isPaused()
        && !activeCue
        && !!nextCue
        && nextCue.start - time > 800
        && !loopRef.current
        && !loopRangeRef.current
        && !slowOnceRef.current
        && !inFlight
        && time > previous + 50;
      if (canCondense && nextCue) {
        const targetMs = Math.max(0, nextCue.start - 150);
        anchorAt(targetMs);
        void controller.seek(targetMs).catch(() => {});
        return;
      }
      if (!crossed) return;
      const endedSlow = slowOnceRef.current;
      slowOnceRef.current = false;
      if (endedSlow) {
        pausedByKivara.current = true;
        if (pauseOwner) pauseOwner.current = 'auto-cue';
        controller.pause();
        markAutoPaused(true);
        holdCue(endedCue, endedIndex >= 0 ? endedIndex : list.indexOf(endedCue));
        return;
      }
      // Multi-line A–B loop: A–B manda desde el principio hasta el final del
      // rango; las líneas intermedias NO disparan ni bucle simple ni auto-pausa.
      // Se compara por índice/id/tiempo, nunca por identidad de referencia.
      const range = loopRangeRef.current;
      if (range && range.start >= 0 && range.end >= range.start && list[range.start] && list[range.end]) {
        // Antes de entrar en el rango, el A–B todavía no gobierna: dejar que
        // la reproducción avance sin bucle simple ni auto-pausa.
        if (endedIndex >= 0 && endedIndex < range.start) return;
        const endCue = list[range.end];
        const isRangeEnd = endedIndex === range.end
          || (endedCue !== null && (
            endedCue.id === endCue.id
            || (endedCue.start === endCue.start && endedCue.end === endCue.end)
          ));
        if (isRangeEnd) {
          const startMs = Math.max(0, list[range.start].start + 10);
          const gen = beginStudySeek(startMs, range.start);
          inFlightSeekRef.current = null;
          void controller
            .seek(startMs)
            .then(() => {
              if (disposed || gen !== seekGenRef.current) return;
              anchorAt(startMs);
              void controller.play().catch(() => {});
            })
            .catch(() => {});
          return;
        }
        // Dentro del rango (o antes de él): ni bucle simple ni auto-pausa.
        return;
      }
      if (loopRef.current) {
        const start = endedCue.start;
        const gen = beginStudySeek(start + 10, endedIndex >= 0 ? endedIndex : list.indexOf(endedCue));
        inFlightSeekRef.current = null;
        void controller
          .seek(start + 10)
          .then(() => {
            if (disposed || gen !== seekGenRef.current) return;
            anchorAt(start + 10);
            void controller.play().catch(() => {});
          })
          .catch(() => {});
        return;
      }
      if (autoPauseRef.current) {
        pausedByKivara.current = true;
        if (pauseOwner) pauseOwner.current = 'auto-cue';
        controller.pause();
        markAutoPaused(true);
        holdCue(endedCue, endedIndex >= 0 ? endedIndex : list.indexOf(endedCue));
      }
    };
    const handle = window.setInterval(tick, TICK_MS);
    lastNowRef.current = performance.now();
    tick();
    return () => {
      disposed = true;
      window.clearInterval(handle);
    };
  }, [controller, pausedByKivara, pauseOwner, anchorAt, holdCue, inPreEntry, intendedActiveIndex, beginStudySeek, markAutoPaused]);

  /**
   * Seek listeners: a user scrub, the platform's own controls, or anything
   * else that moves the media element re-anchors the crossing bookkeeping at
   * the destination. Without this, the first tick after a forward jump sees
   * `previous` inside the old cue and `time` past its end — indistinguishable
   * from the cue having played out.
   */
  useEffect(() => {
    if (!video) return;
    const onSeek = () => {
      const ms = video.currentTime * 1000;
      if (pauseOwner) pauseOwner.current = 'none';
      const own = studySeekRef.current;
      // Nuestro propio seek: el hilo de `seek().then(play())` sigue vivo y
      // re-anchorará al aterrizar; no lo cancelamos con el `seeked` del vídeo.
      if (own && Math.abs(ms - own.targetMs) <= 700) {
        if (ms >= own.targetMs - 600) inFlightSeekRef.current = null;
        anchorAt(ms);
        // Un seekOwned / scrub también cancela la pasada lenta y restaura la
        // velocidad general, exactamente como el `seekTime` del mock.
        slowOnceRef.current = false;
        const controller = controllerRef.current;
        if (controller && Math.abs(controller.getRate() - speedRef.current) > 0.01) {
          applyRateRef.current(speedRef.current);
        }
        return;
      }
      // Un seek del propio sitio / scrub del usuario cancela cualquier
      // `seek().then(play())` en vuelo, y limpia el estado de estudio.
      studySeekRef.current = null;
      cancelInFlightSeek();
      clearIntendedCue();
      slowOnceRef.current = false;
      clearHeld();
      markAutoPaused(false);
      const controller = controllerRef.current;
      if (controller && Math.abs(controller.getRate() - speedRef.current) > 0.01) {
        applyRateRef.current(speedRef.current);
      }
      anchorAt(ms);
    };
    video.addEventListener('seeking', onSeek);
    video.addEventListener('seeked', onSeek);
    return () => {
      video.removeEventListener('seeking', onSeek);
      video.removeEventListener('seeked', onSeek);
    };
  }, [video, anchorAt, clearHeld, clearIntendedCue, cancelInFlightSeek, markAutoPaused, pauseOwner]);

  // A platform- or user-initiated play means the auto-pause is over, so the
  // hover-resume watchdog must stop treating the pause as ours.
  useEffect(() => {
    if (!video) return;
    const onPlay = () => {
      autoPausedRef.current = false;
      setAutoPaused(false);
      clearHeld();
    };
    video.addEventListener('play', onPlay);
    return () => video.removeEventListener('play', onPlay);
  }, [video, clearHeld, markAutoPaused, pauseOwner]);
  // A different video always starts with no held phrase. A new cues array
  // alone (segmented HLS/DASH tracks append a segment while paused) keeps the
  // held phrase when it is still present; a completely different track clears
  // it. Switching the extension off releases it too; a temporary capture only
  // freezes the ticks/rate so the AutoPause phrase survives saving a card.
  useEffect(() => {
    clearHeld();
  }, [video, clearHeld]);
  useEffect(() => {
    const held = heldCueRef.current;
    if (!held) return;
    const nextIndex = cues.findIndex((cue) => (
      cue.id === held.id
      || (cue.start === held.start && cue.end === held.end && cue.text === held.text)
    ));
    if (nextIndex < 0) {
      clearHeld();
      return;
    }
    if (heldCueIndexRef.current !== nextIndex) {
      heldCueIndexRef.current = nextIndex;
      setHeldCueIndex(nextIndex);
    }
  }, [cues, clearHeld]);
  useEffect(() => {
    if (disabled) clearHeld();
  }, [disabled, clearHeld]);

  // Switching the study speed sets the live rate, except during a slow pass.
  // On mount a default 1x already matches the element: skip the redundant
  // bridge command so Netflix's Cadmium sees zero traffic at t = 0.
  useEffect(() => {
    if (!controller || slowOnceRef.current) return;
    if (Math.abs(controller.getRate() - speed) < 0.01) return;
    applyRateRef.current(speed);
  }, [controller, speed]);

  // Point 3: hear the player's own rate. Kivara's setRate goes through the
  // platform API (the bridge), so the native speed menu reflects ours; when
  // the NATIVE menu moves instead, the store follows it here.
  const videoForRate = video;
  useEffect(() => {
    if (!videoForRate) return;
    const sync = createRateSync(videoForRate, {
      apply: (rate) => applyRateRef.current(rate),
      accept: (rate) => {
        if (suspendedRef.current) return; // a capture pins 1x: no sync
        speedStore.set(clampRate(rate));
      },
      onPlatformRevert: (rate) => {
        dbg('[Kivara Lingo] the platform reverted our playback rate; accepted', rate);
      },
    }, {
      shouldAccept: (rate) => rate >= 0.25 && rate <= 4,
    });
    rateSyncRef.current = sync;
    return () => sync.detach();
  }, [videoForRate]);

  const seekCue = useCallback(
    (index: number, play = true) => {
      if (!controller) return;
      const list = cuesRef.current;
      if (list.length === 0) return;
      const safe = Math.max(0, Math.min(list.length - 1, index));
      const target = list[safe];
      const targetMs = target.start + 10;
      const gen = beginStudySeek(targetMs, safe);
      anchorAt(targetMs);
      void controller
        .seek(targetMs)
        .then(() => {
          if (gen !== seekGenRef.current) return;
          inFlightSeekRef.current = null;
          anchorAt(targetMs);
          if (play) {
            pausedByKivara.current = false;
            void controller.play().catch(() => {});
          }
        })
        .catch(() => {
          // Netflix without its player API: the line is not seekable. Nothing
          // is written to the element, so playback just keeps going.
          if (gen === seekGenRef.current) inFlightSeekRef.current = null;
        });
    },
    [controller, pausedByKivara, anchorAt, beginStudySeek],
  );

  const prev = useCallback(() => {
    const held = heldCueIndexRef.current;
    seekCue((held ?? getActiveIndex()) - 1);
  }, [getActiveIndex, seekCue]);
  const next = useCallback(() => {
    const held = heldCueIndexRef.current;
    seekCue((held ?? getActiveIndex()) + 1);
  }, [getActiveIndex, seekCue]);
  const replay = useCallback(() => {
    const held = heldCueIndexRef.current;
    seekCue(held ?? getActiveIndex());
  }, [getActiveIndex, seekCue]);

  const replaySlow = useCallback((cueIndex?: number) => {
    if (!controller) return;
    // `typeof === 'number'`: the prop is handed to `onClick` in places, and a
    // MouseEvent must not be read as an index.
    const index = typeof cueIndex === 'number' ? cueIndex : (heldCueIndexRef.current ?? getActiveIndex());
    if (index < 0) return;
    seekCue(index);
    // seekCue restores the general rate (and clears the one-shot flag) in its
    // synchronous body; arm the slow pass AFTER it so the next crossing ends
    // paused on THIS cue and then restores the user's normal speed.
    slowOnceRef.current = true;
    applyRateRef.current(SLOW_REPLAY_RATE);
  }, [controller, getActiveIndex, seekCue]);

  const togglePlay = useCallback(() => {
    if (!controller) return;
    if (controller.isPaused()) {
      cancelInFlightSeek();
      studySeekRef.current = null;
      clearIntendedCue();
      clearHeld();
      pausedByKivara.current = false;
      markAutoPaused(false);
      void controller.play().catch(() => {});
    } else {
      cancelInFlightSeek();
      studySeekRef.current = null;
      clearIntendedCue();
      pausedByKivara.current = false;
      controller.pause();
    }
  }, [controller, pausedByKivara, clearHeld, clearIntendedCue, cancelInFlightSeek, markAutoPaused]);

  const pauseForStudy = useCallback(() => {
    if (!controller) return;
    if (controller.isPaused()) return;
    cancelInFlightSeek();
    studySeekRef.current = null;
    pausedByKivara.current = true;
    if (pauseOwner) pauseOwner.current = 'explain';
    controller.pause();
  }, [controller, pausedByKivara, pauseOwner, cancelInFlightSeek]);

  const resume = useCallback(() => {
    if (!controller) return;
    cancelInFlightSeek();
    studySeekRef.current = null;
    clearHeld();
    markAutoPaused(false);
    pausedByKivara.current = false;
    if (pauseOwner) pauseOwner.current = 'none';
    void controller.play().catch(() => {});
  }, [controller, pausedByKivara, pauseOwner, clearHeld, cancelInFlightSeek, markAutoPaused]);

  const markPauseOwner = useCallback((owner: PauseOwner) => {
    if (pauseOwner) pauseOwner.current = owner;
  }, [pauseOwner]);
  const pauseOwnerNow = useCallback((): PauseOwner => (pauseOwner ? pauseOwner.current : 'none'), [pauseOwner]);
  const resumeIfKivaraPaused = useCallback((owner?: PauseOwner) => {
    if (!controller || !pausedByKivara.current) return;
    // Closing an AI Explain card must not undo Auto-pause, and leaving a word
    // hover must not undo an Explain pause: each resume may only release its
    // own owner.
    if (owner && pauseOwner && pauseOwner.current !== owner) return;
    cancelInFlightSeek();
    studySeekRef.current = null;
    clearHeld();
    markAutoPaused(false);
    pausedByKivara.current = false;
    if (pauseOwner) pauseOwner.current = 'none';
    void controller.play().catch(() => {});
  }, [controller, pausedByKivara, pauseOwner, clearHeld, cancelInFlightSeek, markAutoPaused]);

  /**
   * A–B manda: activar un rango (Shift+click) desactiva el bucle simple, como
   * `updateLoopRange` del mock. Al quitar el rango el bucle simple sigue
   * apagado hasta que el usuario lo vuelva a encender.
   */
  const setLoopRange = useCallback((value: { start: number; end: number } | null) => {
    if (value) loopStore.set(false);
    setLoopRangeProp?.(value);
  }, [setLoopRangeProp]);
  const setLoop = useCallback((value: boolean) => {
    if (value) setLoopRangeProp?.(null);
    loopStore.set(value);
  }, [setLoopRangeProp]);
  const setSpeed = useCallback((value: number) => {
    if (!PLAYBACK_SPEEDS.includes(value)) return;
    speedStore.set(value);
  }, []);

  const stepSpeed = useCallback(
    (direction: 1 | -1): number => {
      const current = speedRef.current;
      const index = PLAYBACK_SPEEDS.indexOf(current);
      const base = index < 0 ? PLAYBACK_SPEEDS.indexOf(1) : index;
      const target = PLAYBACK_SPEEDS[Math.max(0, Math.min(PLAYBACK_SPEEDS.length - 1, base + direction))];
      if (target !== current) setSpeed(target);
      return target;
    },
    [setSpeed],
  );

  return {
    getActiveIndex,
    seekCue,
    prev,
    next,
    replay,
    replaySlow,
    togglePlay,
    pauseForStudy,
    resumeIfKivaraPaused,
    markPauseOwner,
    pauseOwner: pauseOwnerNow,
    cancelInFlightSeek,
    clearIntendedCue,
    releaseSlowOnce: useCallback(() => { slowOnceRef.current = false; }, []),
    clearHeld,
    markAutoPaused,
    resume,
    loop,
    setLoop,
    setLoopRange,
    speed,
    setSpeed,
    stepSpeed,
    autoPaused,
    autoPausedRef,
    heldCue,
    heldCueIndex,
    heldCueRef,
  };
}

/** Index of the cue under `timeMs`, or -1 before the first cue. */
export function cueIndexAt(cues: readonly SubtitleCue[], timeMs: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= timeMs) {
      if (timeMs <= cues[mid].end) return mid;
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  // Between cues: keep the line just passed (the prototype does the same), so
  // auto-pause has an end to compare against and the rail has an active row.
  return found;
}

/** Exposed for the study bar's speed readout. */
