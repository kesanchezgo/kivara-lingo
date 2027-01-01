/**
 * Kivara-owned player bar (PR #171): the cinematic band.
 *
 * A dock that replaces Netflix's own chrome entirely — edge to edge
 * (`inset-x-0 bottom-0`) over the prototype's own upward fade — with the three
 * balanced zones the mock draws: video controls on the left, the Kivara study
 * capsule in the middle, tracks / columns / fullscreen on the right.
 *
 * Progress, volume and seek are REAL: seek always goes through the adapter /
 * MAIN-world Cadmium bridge (Netflix M7375 forbids direct `currentTime` writes),
 * volume rides the same path, and fullscreen is requested synchronously inside
 * the user's gesture so Chromium keeps its user activation.
 */
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AlignLeft, Cast, ChevronLeft, ChevronRight, Flag, Layers, Maximize, Pause,
  PictureInPicture, Play, RefreshCw, Repeat, RotateCcw, Settings, SkipForward,
  Subtitles, Volume1, Volume2, VolumeX,
} from '../../ui/icons';
import { BrandGlyph } from '../../ui/BrandGlyph';
import { t } from '../../shared/i18n';
import { useLongPress } from '../../ui/hooks/useLongPress';
import { fmtSpeed, holdPauseAgainstSiteRestart, PLAYBACK_SPEEDS, siteRestartsOnCanPlay, SLOW_REPLAY_RATE } from '../platform-adapters/playback';
import { cueIndexAt, mergeDialogueBands, type TimelineCue } from './timeline-model';
import { useKivaraStore } from '../../shared/use-kivara-store';
import { nativePopupOpen } from './cleanup-css';
import { resolvePlayerRoot } from './native-bar-slot';
import { NATIVE_BRIDGES, bridgeSelector, hasOwnControl, platformMenu } from './player-controls';
import type { NativeControlId } from './player-controls';
import type { NativeMenuKind } from '../platform-adapters/native-menus';
import { comboOf, withCombo } from './combo-hints';
import { readPlaybackTimeMs, usePlaybackTimeMs } from './useStudyPlayback';
import { onDomChanged } from './dom-observer';
import { nativeClick, useStickyNativeControl, nativeControlResetKey } from './native-controls';
/** Both menus only render after their trigger is pressed, so they arrive as
 *  their own chunks (§8): the bar carries neither until then. */
const PlayerTrackPopover = lazy(() => import('./PlayerTrackPopover').then((m) => ({ default: m.PlayerTrackPopover })));
/** The list is only ever rendered after a click, so it is imported then too
 *  (§8): the bar itself never carries it. */
const PlayerSpeedPopover = lazy(() => import('./PlayerSpeedPopover').then((m) => ({ default: m.PlayerSpeedPopover })));
const PlayerEpisodesPopover = lazy(() => import('./PlayerEpisodesPopover').then((m) => ({ default: m.PlayerEpisodesPopover })));
/** El espejo de los menús del sitio (fuentes, ajustes, episodios) sólo entra
 *  cuando se abre (§8), como los demás popovers. */
const PlatformMenuPopover = lazy(() => import('./PlatformMenuPopover').then((m) => ({ default: m.PlatformMenuPopover })));
import { episodeWatchUrl } from '../platform-adapters/netflix-episodes';
import { listEpisodesThroughMainWorld } from '../platform-adapters/netflix-main-bridge';
import type { NetflixEpisodesCatalog } from '../platform-adapters/netflix-episodes';
import type { MediaPlatform } from '../../shared/types';

interface PlayerBarProps {
  playing: boolean;
  duration: number;
  video?: HTMLVideoElement | null;
  autoPauseCue: boolean;
  loopCue: boolean;
  speed: number;
  railOpen: boolean;
  panelOpen: boolean;
  /** A clean capture is running: the bar must not dirty the frame. */
  capturing?: boolean;
  onTogglePlay: () => void;
  onPrev: () => void;
  onReplay: () => void;
  onReplaySlow: () => void;
  /**
   * The prototype's cue-nav HUD: a transient label over the video when an
   * action changes what you are listening to (`−10 s`, the previous line, the
   * new speed…). It lives in the player, so the bar just reports it.
   */
  onCueNav?: (label: string) => void;
  onNext: () => void;
  onToggleAutoPause: () => void;
  onToggleLoop: () => void;
  /** Clear an active multi-line A-B loop (the chip mirrors the rail). */
  onClearLoopRange?: () => void;
  onSpeed: (value: number) => void;
  onToggleRail: () => void;
  onTogglePanel: () => void;
  /** Pointer/focus is on the panel button: warm its lazy tab chunk. */
  onPanelHover?: () => void;
  /** ALWAYS the adapter/controller seek — Netflix M7375 forbids direct currentTime writes. */
  onSeek: (timeMs: number) => void;
  /** Bring Netflix's detached native row back before forwarding a native action. */
  onWakeNative: () => void;
  /**
   * Volume/mute go through the platform controller (MAIN-world Cadmium on
   * Netflix) so the level survives episode and audio-track switches. Absent,
   * the element is the fallback.
   */
  onSetVolume?: (volume: number) => void;
  onSetMuted?: (muted: boolean) => void;
  /**
   * Auto-hide state and measured height, so the caption can lift clear of the
   * bar. Fires on every visibility flip and every resize. The height is this
   * element's OWN border box. The band sits flush with the frame's bottom
   * edge, so no extra gap is added on top of it.
   */
  onVisibilityChange?: (visible: boolean, heightPx: number) => void;
  /**
   * A native popup (the CC list, the episodes drawer) is open, so the tray
   * has yielded the pointer. The other pieces of our chrome need it too:
   * the top bar must not cover the menu and the skip pill has no business
   * offering a button while a native list owns the screen.
   */
  onPopupChange?: (open: boolean) => void;
  /** The subtitle watcher must not undo a choice made in OUR menu. */
  onManualSubtitleChoice?: () => void;
  /** Kivara's subtitles are on: the tray's CC dot mirrors the store. */
  subtitlesVisible?: boolean;
  /**
   * La plataforma del adaptador: decide QUÉ controles nativos ofrece esta
   * barra (tabla `player-controls`). Antes se deducía del id de la hoja de
   * estilos (`kivara-owned-bar-netflix`), que sólo sabía decir «netflix».
   */
  platform?: MediaPlatform;
  /** PR #176: the media reports a season/series — enough to offer Episodios. */
  isSeries?: boolean;
  /** The series on screen: the episodes menu headers itself with it, next to
   *  its slate glyph, exactly as the prototype does. */
  seriesTitle?: string | null;
  /**
   * The multi-line A–B loop, already mapped to VIDEO milliseconds by `App`
   * (it owns the cues). Drawn as a band over the progress surface.
   */
  loopRangeMs?: { start: number; end: number } | null;
  /** The real A–B cue indices, so the label never suffers an off-by-one. */
  loopRangeCueIndices?: { start: number; end: number } | null;
  /** The episode cues the timeline paints (density bands, hover pill). */
  timelineCues?: TimelineCue[];
  /** Cue indices with exactly one new lemma (i+1). */
  iPlusOneCueIndices?: number[];
  /** Cue indices with a saved card. */
  savedCueIndices?: number[];
}

/**
 * Leaving fullscreen needs an icon the set does not ship (the project has only
 * `Maximize`): the classic four inward arrows, drawn here with the same 1.5
 * stroke weight the rest of the chrome uses. Inline on purpose — the icon
 * builder is a generated file and a new dependency is not allowed.
 */
function ExitFullscreenIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 4v5H4" />
      <path d="M15 4v5h5" />
      <path d="M9 20v-5H4" />
      <path d="M15 20v-5h5" />
    </svg>
  );
}

/** The band sits flush with the frame's bottom edge: no gap under it. Kept as
 *  a named export because `App` adds it to the caption lift. */
export const OWNED_BAR_BOTTOM_OFFSET_PX = 0;

/**
 * El icono de cada control de la tabla. Los tres primeros (episodios, pistas,
 * siguiente) se pintan a mano arriba porque tienen menú propio o respaldo por
 * catálogo; el resto los pinta el bucle de la tabla.
 */
const BRIDGE_ICONS: Record<NativeControlId, typeof Layers> = {
  episodes: Layers,
  tracks: Subtitles,
  nextEpisode: SkipForward,
  settings: Settings,
  sources: RefreshCw,
  cast: Cast,
  fullscreen: Maximize,
  report: Flag,
};

/** Los que NO se pintan a mano: los que la tabla añade a la barra. */
/**
 * Los puentes que la barra ya pinta a mano (su botón propio, con su icono y su
 * sitio): el bucle de `extraBridges` no los repite. `fullscreen` es nuestro
 * botón de pantalla completa, cuyo RESPALDO es el control del sitio.
 */
const HAND_WIRED_BRIDGES = new Set<NativeControlId>(['episodes', 'tracks', 'nextEpisode', 'fullscreen', 'report']);

/**
 * Imagen en imagen: la pide el navegador, no el sitio, así que la barra puede
 * ofrecerla en cualquier plataforma cuyo reproductor la tenga (`OWN_CONTROLS`).
 * El estado sale del DOM (`document.pictureInPictureElement`), que es quien
 * manda: el usuario puede cerrar la ventana flotante sin tocar nuestro botón.
 */
function usePictureInPicture(video?: HTMLVideoElement | null): [boolean, () => void] {
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!video) return;
    const sync = () => setActive(document.pictureInPictureElement === video);
    sync();
    video.addEventListener('enterpictureinpicture', sync);
    video.addEventListener('leavepictureinpicture', sync);
    return () => {
      video.removeEventListener('enterpictureinpicture', sync);
      video.removeEventListener('leavepictureinpicture', sync);
    };
  }, [video]);
  const toggle = useCallback(() => {
    if (!video) return;
    if (document.pictureInPictureElement === video) {
      void document.exitPictureInPicture?.().catch(() => {});
      return;
    }
    // Dentro del gesto del usuario: Chromium exige activación para PiP.
    void video.requestPictureInPicture?.().catch(() => {});
  }, [video]);
  return [active, toggle];
}

/** The study capsule's own navigation: the prototype's `pillIconBtn` — a
 *  slightly softer ink than the stage buttons, because it sits ON the glass
 *  pill, and the indigo focus ring that belongs to its surface. */
const NAV = 'w-7.5 h-7.5 rounded-full flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/[0.08] kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50';
/** The prototype's `pillModeBtn`: a translucent indigo with a ring when the
 *  mode is on, zinc when it is off. */
const chip = (on: boolean) => `kvl-control-text h-7.5 px-2.5 rounded-full flex items-center gap-1.5 text-[12px] font-medium whitespace-nowrap kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 ${on ? 'bg-indigo-500/[0.24] text-white ring-1 ring-inset ring-indigo-400/40' : 'text-zinc-300 hover:text-white hover:bg-white/[0.06]'}`;
const SMALL = 'w-9 h-9 rounded-full flex items-center justify-center text-white/85 hover:text-white hover:bg-white/[0.08] kvl-press outline-none focus-visible:ring-2 focus-visible:ring-white/40';
/** The prototype's own active states: the rail/panel toggles wear indigo, every
 *  other stage button simply brightens. */
const SMALL_ON = `${SMALL} bg-indigo-500/[0.24] text-indigo-200 ring-1 ring-inset ring-indigo-400/40`;
const SMALL_ACTIVE = `${SMALL} bg-white/[0.15] text-white`;
const HIDE_AFTER_MS = 3000;
const TEN_SECONDS_MS = 10_000;
/**
 * A stage click waits this long before it flips playback, so the two clicks of
 * a double click (fullscreen) do not also toggle play/pause. The prototype's
 * `onClick` + `onDoubleClick` net out to the same observable result.
 */
const DOUBLE_CLICK_GUARD_MS = 220;

/**
 * `M:SS` up to an hour, `H:MM:SS` past it. A 62-minute episode reading "62:15"
 * is the kind of thing a video player never does.
 */
/**
 * ±10 — the prototype's own glyph: one open arc, the arrowhead at its head, and
 * the count on tabular figures inside. A single path plus a mirror for the
 * forward direction: the old rotated `RotateCcw` kept turning counter-clockwise
 * and collided with the digits.
 */
function SeekStep10Glyph({ forward = false }: { forward?: boolean }) {
  return (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <g transform={forward ? 'translate(24) scale(-1 1)' : undefined}>
        <path
          d="M12 4.2A8.1 8.1 0 1 1 3.9 12.3M12 1.8L9.1 4.2 12 6.6"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
      <text x="12" y="15.2" textAnchor="middle" fill="currentColor" className="text-[7.8px] font-semibold tabular-nums">
        10
      </text>
    </svg>
  );
}

function fmtTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const totalSeconds = Math.floor(ms / 1000);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const mm = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes);
  return `${hours > 0 ? `${hours}:` : ''}${mm}:${String(seconds).padStart(2, '0')}`;
}

/**
 * The time the SEEK surfaces read while a gesture or an in-flight seek owns
 * them: the point that was ASKED for, not the media clock that has not moved
 * yet.
 *
 * The prototype's clock IS its seek — `PlayerTimeline`'s pointer handler calls
 * `onSeekTime`, which writes `playbackClock` synchronously — so its numbers and
 * its thumb can never disagree. Ours cannot be that: the clock is the real
 * `<video>`'s and Netflix's seek is asynchronous (MAIN-world bridge), so
 * without this the thumb sat at 80 % while the clock still read `0:03`. A
 * module store (not lifted state) keeps the shared value out of the tray's
 * render path: only the two leaves that paint it re-render.
 *
 * `null` means "no gesture in flight — read the media clock".
 */
let seekDisplayMs: number | null = null;
const seekDisplayListeners = new Set<() => void>();
function publishSeekDisplay(ms: number | null): void {
  if (ms === seekDisplayMs) return;
  seekDisplayMs = ms;
  seekDisplayListeners.forEach((listener) => listener());
}
function useSeekDisplayMs(): number | null {
  return useSyncExternalStore(
    (listener) => {
      seekDisplayListeners.add(listener);
      return () => { seekDisplayListeners.delete(listener); };
    },
    () => seekDisplayMs,
    () => seekDisplayMs,
  );
}

function SeekBar({ duration, onSeek, interactive, video, visible, loopRangeMs = null, timelineCues = [], iPlusOneCueIndices = [], savedCueIndices = [], timeLeft = null, timeRight = null }: {
  duration: number;
  /** Fixed readings flanking the track (prototype: elapsed … total). */
  timeLeft?: React.ReactNode;
  timeRight?: React.ReactNode;
  onSeek: (ms: number) => void;
  /** The bar is on screen and no native popup owns the pointer. */
  interactive: boolean;
  video?: HTMLVideoElement | null;
  /** PR #174: an auto-hidden bar renders nothing — its leaves unsubscribe. */
  visible: boolean;
  /** Multi-line A–B loop bounds, in ms. */
  loopRangeMs?: { start: number; end: number } | null;
  timelineCues?: TimelineCue[];
  iPlusOneCueIndices?: number[];
  savedCueIndices?: number[];
}) {
  const time = usePlaybackTimeMs(visible);
  const densityBands = useMemo(() => mergeDialogueBands(timelineCues), [timelineCues]);
  const iPlusOneSet = useMemo(() => new Set(iPlusOneCueIndices), [iPlusOneCueIndices]);
  const savedSet = useMemo(() => new Set(savedCueIndices), [savedCueIndices]);
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragMs, setDragMs] = useState<number | null>(null);
  /**
   * The committed seek target, held on screen until the MEDIA arrives there.
   *
   * Without it the indicator snapped straight back to the OLD time on
   * mouseup (`dragMs` cleared, but the 10 Hz clock and the async MAIN-world
   * seek had not moved yet) and only jumped forward when the seek landed — the
   * "marks, returns, then repaints" the owner measured. The prototype keeps the
   * drag authoritative until the gesture ends (its clock IS the seek); a real
   * player must keep it until the seek's own answer does.
   */
  const [pendingMs, setPendingMs] = useState<number | null>(null);
  const [hoverMs, setHoverMs] = useState<number | null>(null);
  const [bufferedMs, setBufferedMs] = useState(0);
  const shown = dragMs ?? pendingMs ?? time;
  /** How close the real clock must land before the pinned value yields. */
  const SEEK_ARRIVAL_MS = 500;
  /** Nothing arrived in this long: stop pinning (an unseekable target). */
  const SEEK_SETTLE_TIMEOUT_MS = 5_000;
  const pct = duration > 0 ? Math.min(100, Math.max(0, (shown / duration) * 100)) : 0;
  /** Far from the dialogue, the prototype offers the way back (its
   *  `outsideScene`: 2 s before the first cue, 2.5 s after the last one). */
  const outsideDialogue = (() => {
    if (duration <= 0 || timelineCues.length === 0) return false;
    const first = timelineCues[0].start / 1000 - 0.5;
    const last = timelineCues[timelineCues.length - 1].end / 1000 + 0.5;
    const now = shown / 1000;
    return now < first - 2 || now > last + 2.5;
  })();
  /** Where the pointer is, as a rail percentage (the ghost fill's edge). */
  const hoverPct = hoverMs !== null && duration > 0 ? Math.max(0, Math.min(100, (hoverMs / duration) * 100)) : 0;
  const bufferPct = duration > 0 ? Math.min(100, Math.max(0, (bufferedMs / duration) * 100)) : 0;
  // The global listeners of an in-flight drag, so an unmount mid-drag cannot
  // leave them attached to `window` (they would keep seeking a dead bar).
  const dragCleanup = useRef<(() => void) | null>(null);
  /**
   * The rail's box, measured ONCE per gesture (or hover entry) and reused by
   * every `mousemove`. `getBoundingClientRect` inside a pointer handler forces
   * a synchronous layout on each move — the practice the owner caught stalling
   * the machine. The cache is dropped on resize/scroll (a flag, never a
   * measure there) and taken again when the next gesture/hover begins.
   */
  const rectRef = useRef<{ left: number; width: number } | null>(null);
  /** `setGliding` runs for 320 ms after a timed-out pin so the release is a
   *  glide back to the clock, not a teleport (see the effect below). */
  const [gliding, setGliding] = useState(false);
  const glideTimer = useRef<number | null>(null);
  const measureRect = useCallback(() => {
    const rect = trackRef.current?.getBoundingClientRect();
    rectRef.current = rect && rect.width > 0 ? { left: rect.left, width: rect.width } : null;
  }, []);

  useEffect(() => {
    // Only a FLAG is cleared here: reading geometry inside `resize`/`scroll`
    // would be the same hot-path measure in a different handler.
    const drop = () => { rectRef.current = null; };
    window.addEventListener('resize', drop);
    window.addEventListener('scroll', drop, { passive: true });
    return () => {
      window.removeEventListener('resize', drop);
      window.removeEventListener('scroll', drop);
    };
  }, []);

  // The loaded ranges, so the bar shows what is actually seekable instead of a
  // flat track. `buffered` is a TimeRanges: its END is what a player paints.
  //
  // PR #173 kept this off the per-frame time event; the seek's OWN events are
  // added on top of `progress` so the fill is repainted at the JUMP and at the
  // LANDING too. A destination the loaded range already covers must read as
  // ready the instant the gesture ends — not wait for the next `progress` and
  // look like a hang.
  useEffect(() => {
    if (!video) return;
    const sync = () => {
      const ranges = video.buffered;
      setBufferedMs(ranges && ranges.length > 0 ? ranges.end(ranges.length - 1) * 1000 : 0);
    };
    video.addEventListener('progress', sync);
    video.addEventListener('loadedmetadata', sync);
    video.addEventListener('seeking', sync);
    video.addEventListener('seeked', sync);
    sync();
    return () => {
      video.removeEventListener('progress', sync);
      video.removeEventListener('loadedmetadata', sync);
      video.removeEventListener('seeking', sync);
      video.removeEventListener('seeked', sync);
    };
  }, [video]);

  const fromClientX = (clientX: number): number => {
    // A cache miss (first move before any hover entry) takes the measurement
    // once; every other move reuses it.
    if (!rectRef.current) measureRect();
    const rect = rectRef.current;
    if (!rect || duration <= 0) return 0;
    return Math.max(0, Math.min(duration, Math.round(((clientX - rect.left) / rect.width) * duration)));
  };

  const commit = useCallback((value: number) => {
    setDragMs(null);
    // Hold the requested point until the playhead really reaches it, so the
    // indicator never flicks back to where the video still is.
    setPendingMs(value);
    onSeek(value);
  }, [onSeek]);

  // The reading the rail and the clock share: the requested point while a
  // gesture or an in-flight seek owns them, the media clock otherwise. Written
  // from an effect so the two leaves land in the same commit.
  useEffect(() => { publishSeekDisplay(dragMs ?? pendingMs); }, [dragMs, pendingMs]);

  // Drop the pinned value once the real clock arrives (or the seek never lands).
  useEffect(() => {
    if (pendingMs === null) return;
    if (dragMs !== null) return;
    if (Math.abs(time - pendingMs) <= SEEK_ARRIVAL_MS) {
      setPendingMs(null);
      return;
    }
    // An unseekable target: let go, but GLIDE back to the clock instead of
    // teleporting — the pinned value is up to 5 s of time, and a hard jump
    // reads as a glitch.
    const handle = window.setTimeout(() => {
      setGliding(true);
      setPendingMs(null);
      glideTimer.current = window.setTimeout(() => setGliding(false), 320);
    }, SEEK_SETTLE_TIMEOUT_MS);
    return () => window.clearTimeout(handle);
  }, [time, pendingMs, dragMs]);

  useEffect(() => () => {
    dragCleanup.current?.();
    if (glideTimer.current !== null) window.clearTimeout(glideTimer.current);
    publishSeekDisplay(null);
  }, []);

  return (
    // The prototype's own timeline row (`relative flex items-center gap-3.5
    // select-none`): the two clock readings and the rail share one flex row.
    // The seek surface is the RAIL'S OWN 20 px row (`flex-1 h-5`) and not the
    // whole line — the prototype's `group/seek` wraps the track alone, so
    // clicking the clock toggles the reading instead of seeking.
    <div className="relative flex items-center gap-3.5 select-none">
      {timeLeft}
      <div
        ref={trackRef}
        data-kvl-seek-hit=""
        role="slider"
        aria-label={t('player.seek')}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(shown)}
        aria-valuetext={fmtTime(shown)}
        tabIndex={interactive ? 0 : -1}
        className={`group/seek relative flex-1 h-5 flex items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 ${
          interactive ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none'
        }`}
        onMouseEnter={() => { if (interactive) measureRect(); }}
        onMouseMove={(e) => { if (interactive) setHoverMs(fromClientX(e.clientX)); }}
        onMouseLeave={() => setHoverMs(null)}
        onMouseDown={(e) => {
          if (!interactive) return;
          // A lost `mouseup` (released outside the window) would leave the
          // previous drag's `window` listeners attached — the next gesture
          // would then commit TWICE and seek twice. Drop them first.
          dragCleanup.current?.();
          // Measure the rail once, here — the drag's own moves only read it.
          measureRect();
          const value = fromClientX(e.clientX);
          setDragMs(value);
          const move = (ev: MouseEvent) => setDragMs(fromClientX(ev.clientX));
          const up = (ev: MouseEvent) => {
            const finalValue = fromClientX(ev.clientX);
            dragCleanup.current?.();
            commit(finalValue);
          };
          dragCleanup.current = () => {
            window.removeEventListener('mousemove', move);
            window.removeEventListener('mouseup', up);
            dragCleanup.current = null;
          };
          window.addEventListener('mousemove', move);
          window.addEventListener('mouseup', up);
        }}
        onKeyDown={(e) => {
          if (!interactive) return;
          const delta = e.key === 'ArrowRight' ? 5_000 : e.key === 'ArrowLeft' ? -5_000
            : e.key === 'PageUp' ? 10_000 : e.key === 'PageDown' ? -10_000 : 0;
          if (e.key === 'Home') { e.preventDefault(); commit(0); return; }
          if (e.key === 'End') { e.preventDefault(); commit(duration); return; }
          if (!delta) return;
          e.preventDefault();
          e.stopPropagation();
          commit(Math.max(0, Math.min(duration, Math.round(time + delta))));
        }}
      >
      <div
        className={`relative w-full rounded-full bg-white/[0.18] overflow-visible transition-[height] duration-150 ${
          dragMs !== null ? 'h-[5px]' : 'h-[3px] group-hover/seek:h-[5px]'
        }`}
      >
        {/* What is loaded, behind the head. */}
        <div
          data-kvl-seek-buffer=""
          className="absolute top-0 left-0 h-full bg-white/[0.22] rounded-full pointer-events-none"
          style={{ width: `${bufferPct}%` }}
        />
        {/* Dialogue density: the prototype's continuous spoken block, with its
            exact colour, 0.26 opacity and 0.35 % minimum width. The merge is
            scene-level (cues ≤8 s apart read as one; see `timeline-model`) —
            real SDH sentences sit ~2.6 s apart, so the prototype's 1.4 s left a
            dashed line of 213 slivers where the mock shows one solid band. */}
        {duration > 0 && densityBands.map((band) => {
          const left = Math.max(0, Math.min(100, (band.start / duration) * 100));
          const width = Math.max(0.35, Math.min(100 - left, ((band.end - band.start) / duration) * 100));
          return (
            <span
              key={`density-${band.start}`}
              data-kvl-density-band=""
              aria-hidden="true"
              className="absolute inset-y-0 rounded-full bg-indigo-300/[0.26] pointer-events-none"
              style={{ left: `${left}%`, width: `${width}%` }}
            />
          );
        })}
        {/* The prototype previews the jump: the whole run up to the pointer
            lightens — not the segment between the playhead and the pointer —
            and it is painted UNDER the played run (the mock's own DOM order),
            so the white progress stays white and only the unplayed part to the
            pointer lightens. */}
        {interactive && hoverMs !== null && duration > 0 && (
          <div
            data-kvl-seek-ghost=""
            aria-hidden="true"
            className="absolute inset-y-0 left-0 bg-white/[0.28] rounded-full pointer-events-none"
            style={{ width: `${hoverPct}%` }}
          />
        )}
        <div
          data-kvl-seek-progress=""
          className={`absolute top-0 left-0 h-full bg-white rounded-full pointer-events-none${
            gliding ? ' transition-[width] duration-300 ease-out' : ''
          }`}
          style={{ width: `${pct}%` }}
        />
        {loopRangeMs && duration > 0 && loopRangeMs.end > loopRangeMs.start && (() => {
          const left = Math.max(0, Math.min(100, (loopRangeMs.start / duration) * 100));
          const width = Math.max(0.4, Math.min(100 - left, ((loopRangeMs.end - loopRangeMs.start) / duration) * 100));
          return (
            <span
              data-kvl-loop-range=""
              aria-hidden="true"
              className="absolute -inset-y-[1px] rounded-full bg-indigo-400/45 ring-1 ring-indigo-300/70 z-10 pointer-events-none"
              style={{ left: `${left}%`, width: `${width}%` }}
            />
          );
        })()}
        {/* Saved-card cues and i+1 cues, by CUE INDEX (same lemma rule as the rail). */}
        {duration > 0 && savedCueIndices.map((index) => {
          const cue = timelineCues[index];
          if (!cue) return null;
          return (
            <span
              key={`saved-${index}`}
              data-kvl-saved-dot=""
              aria-hidden="true"
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-emerald-400 ring-1 ring-black/60 pointer-events-none"
              style={{ left: `${Math.max(0, Math.min(100, (((cue.start + cue.end) / 2) / duration) * 100))}%` }}
            />
          );
        })}
        {duration > 0 && iPlusOneCueIndices.map((index) => {
          const cue = timelineCues[index];
          if (!cue) return null;
          return (
            <span
              key={`i1-${index}`}
              data-kvl-i1-dot=""
              aria-hidden="true"
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-sky-400 ring-1 ring-black/60 pointer-events-none"
              style={{ left: `${Math.max(0, Math.min(100, (((cue.start + cue.end) / 2) / duration) * 100))}%` }}
            />
          );
        })}
        <div
          className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 rounded-full bg-white shadow-[0_1px_6px_rgba(0,0,0,0.75)] pointer-events-none ${
            gliding ? 'transition-[left,transform] duration-300 ease-out' : 'transition-transform'
          } ${
            dragMs !== null
              ? 'w-3.5 h-3.5 scale-110'
              : 'w-3 h-3 scale-0 group-hover/seek:scale-100 group-focus-within/seek:scale-100'
          }`}
          style={{ left: `${pct}%` }}
        />
        {hoverMs !== null && duration > 0 && (() => {
          const index = cueIndexAt(timelineCues, hoverMs);
          const cue = index >= 0 ? timelineCues[index] : null;
          const left = Math.max(7, Math.min(93, (hoverMs / duration) * 100));
          return (
            <div
              data-kvl-timeline-pill=""
              className="kvl-obsidian-popover kvl-pop-up-center absolute bottom-full mb-2 z-20 -translate-x-1/2 w-max max-w-[268px] rounded-xl px-3 py-1.5 flex flex-col items-center gap-1 pointer-events-none"
              style={{ left: `${left}%` }}
            >
              {cue && (
                <div className="max-w-[244px] truncate text-[11.5px] font-medium leading-snug text-zinc-100">
                  {cue.text}
                </div>
              )}
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-300">
                <TimeCode value={fmtTime(hoverMs)} />
                {cue && (
                  <span className="kvl-num rounded-full bg-indigo-500/20 px-2 py-0.5 text-[10px] font-medium text-indigo-300 ring-1 ring-inset ring-indigo-400/30">
                    {t('player.cueBadge', { i: index + 1, n: timelineCues.length })}
                  </span>
                )}
                {cue && iPlusOneSet.has(index) && !savedSet.has(index) && (
                  <span
                    title={t('player.iPlusOneHint')}
                    className="kvl-num rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300 ring-1 ring-inset ring-sky-400/35"
                  >
                    {t('player.iPlusOneBadge')}
                  </span>
                )}
              </div>
            </div>
          );
        })()}
      </div>
      </div>
      {/* Quick return when the playhead is far from the dialogue: the
          prototype's own chip, one click back to the first cue. */}
      {outsideDialogue && (
        <button
          type="button"
          data-kvl-return-dialogue=""
          onClick={() => commit(timelineCues[0].start)}
          className="kvl-control-text h-6 px-2.5 rounded-full bg-white/[0.12] hover:bg-white/[0.18] text-white text-[11px] font-medium flex items-center gap-1.5 shrink-0 kvl-press pointer-events-auto outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
        >
          <RotateCcw size={11} weight="bold" />
          <span className="kvl-num">{t('player.returnDialogue', { time: fmtTime(timelineCues[0].start) })}</span>
        </button>
      )}
      {timeRight}
    </div>
  );
}

/**
 * One reading of the clock. The prototype knocks the colon back
 * (`opacity-45 mx-[1px]`) and keeps the digits on the tabular grid, so a
 * counting clock never shifts the numbers beside it.
 */
function TimeCode({ value }: { value: string }) {
  // Only the SIGN is knocked back — the prototype's `prefix` (`−` for «time
  // left») — never the digits: dimming `head` faded the minutes of `12:34`.
  const neg = value.startsWith('−');
  const clean = neg ? value.slice(1) : value;
  const [head, ...rest] = clean.split(':');
  return (
    <span className="kvl-num tabular-nums inline-flex items-baseline">
      {neg && <span className="mr-[1px] opacity-75">−</span>}
      <span>{head}</span>
      {/* Indexed keys: `1:00:00` splits into two identical `00` groups, and
          `key={part}` collided on them. */}
      {rest.map((part, i) => (
        <React.Fragment key={i}>
          <span className="opacity-45 mx-[1px]">:</span>
          {part}
        </React.Fragment>
      ))}
    </span>
  );
}

/**
 * The clock, and the total/remaining switch Netflix has: one click flips
 * between "how long is this" and "how much is left".
 */
/**
 * The clock. `variant` decides WHICH reading it shows:
 *   - 'elapsed' / 'total' — the two fixed ends of the timeline, as in the
 *     prototype (left: where we are, right: how long the episode is);
 *   - 'toggle' (default) — the old single readout that flips between
 *     `0:00 / 1:02:05` and `0:00 · -1:02:05` on click.
 */
function TimeReadout({ duration, variant, visible = true }: { duration: number; variant: 'elapsed' | 'total'; visible?: boolean }) {
  const [showLeft, setShowLeft] = useState(false);
  // `variant="total"` at rest shows the DURATION: subscribing it to a 10 Hz
  // clock would re-render the tray over the DRM plane for a number that does
  // not change. It only follows the playhead once the user asks for `−mm:ss`.
  const clock = usePlaybackTimeMs(visible && (variant === 'elapsed' || showLeft));
  // The requested point wins while a gesture/seek owns the reading, so a thumb
  // at 80 % is never labelled `0:03` (see `seekDisplayMs`). The hook above is
  // still called unconditionally: this is a preference between two values, not
  // a hook that comes and goes.
  const time = useSeekDisplayMs() ?? clock;
  const remaining = Math.max(0, duration - time);
  const elapsed = fmtTime(time);
  // Left end: the fixed elapsed reading. Right end: the prototype's toggle —
  // total duration ⇄ `−mm:ss` of what is left (PlayerTimeline.tsx, 343-352).
  if (variant === 'elapsed') {
    return (
      <span data-kvl-time-readout="" data-kvl-time="elapsed" aria-label={t('player.elapsed')}
        className="text-[12px] font-normal text-white/85 min-w-[34px] text-left whitespace-nowrap">
        <TimeCode value={elapsed} />
      </span>
    );
  }
  const text = showLeft ? `−${fmtTime(remaining)}` : fmtTime(duration);
  return (
    <button
      type="button"
      data-kvl-time-readout=""
      data-kvl-time="total"
      onClick={() => setShowLeft((value) => !value)}
      title={showLeft ? t('player.total') : t('player.timeLeft')}
      aria-label={`${text} · ${showLeft ? t('player.timeLeft') : t('player.total')}`}
      className="text-[12px] font-normal text-white/55 hover:text-white/90 min-w-[40px] text-right whitespace-nowrap kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 rounded px-1 py-0.5"
    >
      <TimeCode value={text} />
    </button>
  );
}

function VolumeControl({ video, onSetVolume, onSetMuted }: {
  video?: HTMLVideoElement | null;
  onSetVolume?: (volume: number) => void;
  onSetMuted?: (muted: boolean) => void;
}) {
  const [muted, setMutedState] = useState(() => video?.muted ?? false);
  const [volume, setVolumeState] = useState(() => video?.volume ?? 1);
  // The element is the READ side even when the write goes through Cadmium:
  // `volumechange` is what the platform emits after either path applies.
  useEffect(() => {
    if (!video) return;
    const sync = () => { setMutedState(video.muted); setVolumeState(video.volume); };
    video.addEventListener('volumechange', sync);
    sync();
    return () => video.removeEventListener('volumechange', sync);
  }, [video]);
  // The level to come back to when the user unmutes at 0. Seeded from the
  // element so a profile that starts at 40 % restores 40 %, not 100 %.
  const lastNonZeroVolumeRef = useRef(
    video?.volume && video.volume > 0 ? video.volume : 1,
  );
  const applyVolume = (value: number) => {
    if (onSetVolume) onSetVolume(value);
    else if (video) video.volume = value;
  };
  const applyMuted = (value: boolean) => {
    if (onSetMuted) onSetMuted(value);
    else if (video) video.muted = value;
  };
  const toggleMute = () => {
    // `volume === 0` is "effectively muted" even when the flag is false: the
    // old code unmuted silently and left the button reading "Activar sonido".
    const wasMuted = muted || volume === 0;
    const nowMuted = !wasMuted;
    // Optimistic UI: the MAIN-world round trip is async and the platform's
    // echo may be late on an audio-track switch.
    setMutedState(nowMuted);
    if (nowMuted) {
      applyMuted(true);
      return;
    }
    // Coming back from silence: restore a real level, not zero.
    if (volume === 0) {
      const restored = lastNonZeroVolumeRef.current || 1;
      setVolumeState(restored);
      applyVolume(restored);
    }
    applyMuted(false);
  };
  const change = (value: number) => {
    if (value > 0) lastNonZeroVolumeRef.current = value;
    setVolumeState(value);
    setMutedState(value === 0);
    applyVolume(value);
    // Raising the slider out of silence must also clear the mute flag on the
    // platform, or Cadmium stays muted while the UI shows a level.
    if (value > 0 && (muted || video?.muted)) applyMuted(false);
    else if (value === 0) applyMuted(true);
  };
  const level = muted ? 0 : volume;
  /** Wheel over the control steps the level by 5 %, the prototype's notch. */
  const onVolumeWheel = (event: React.WheelEvent) => {
    event.stopPropagation();
    const next = Math.max(0, Math.min(1, Math.round((level + (event.deltaY < 0 ? 0.05 : -0.05)) * 100) / 100));
    if (next !== level) change(next);
  };
  // Three glyphs, not two: a speaker with an X reads as SILENT, the low-wave
  // speaker as quiet, the high-wave one as loud. `key` re-mounts the span so
  // `kvl-icon-morph` animates the swap instead of repainting in place.
  const glyphKey = level === 0 ? 'mute' : level < 0.5 ? 'low' : 'high';
  return (
    // The prototype's own control: a bare round button whose slider slides out
    // beside it, over a REAL range input (keyboard, screen readers and the
    // `fireEvent.change` the specs drive) painted by the platform's accent.
    <div data-wheel-control="" className="flex items-center group/vol" onWheel={onVolumeWheel}>
      <button
        type="button"
        onClick={toggleMute}
        aria-label={level === 0 ? t('player.unmute') : t('player.mute')}
        className={SMALL}
      >
        <span key={glyphKey} className="kvl-icon-morph inline-flex items-center justify-center">
          {level === 0 ? <VolumeX size={19} /> : level < 0.5 ? <Volume1 size={19} /> : <Volume2 size={19} />}
        </span>
      </button>
      <div className="w-0 overflow-hidden group-hover/vol:w-[72px] group-focus-within/vol:w-[72px] transition-[width] duration-150 flex items-center pr-0 group-hover/vol:pr-2 group-focus-within/vol:pr-2">
        <input
          type="range" min={0} max={100} step={1} value={Math.round(level * 100)}
          aria-label={t('player.volume')}
          onChange={(e) => change(Number(e.target.value) / 100)}
          className="w-16 h-1 accent-white bg-white/25 rounded-full cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50"
        />
      </div>
    </div>
  );
}

/**
 * Whether a native popup is open. The selector list is the ONE canonical one
 * from `cleanup-css` (the sheet that hides the native row exempts exactly
 * these); the generic menu/dialog selectors are scoped to the player root
 * there, so a page-level dialog never makes the bar yield.
 */
function popupOpenNow(platform?: MediaPlatform): boolean {
  const root = platform
    ? resolvePlayerRoot(platform, document.querySelector<HTMLVideoElement>('video'))
    : null;
  return nativePopupOpen(root ?? document.body);
}


export function PlayerBar({
  playing, duration: durationProp, video, autoPauseCue, loopCue, speed, railOpen, panelOpen, loopRangeCueIndices = null,
  capturing = false,
  onTogglePlay, onPrev, onReplay, onReplaySlow, onNext, onCueNav,
  onToggleAutoPause, onToggleLoop, onClearLoopRange, onSpeed, onToggleRail, onTogglePanel, onPanelHover,
  onSeek, onWakeNative, onSetVolume, onSetMuted, onVisibilityChange, onPopupChange,
  onManualSubtitleChoice, subtitlesVisible = true,
  platform,
  isSeries = false, seriesTitle = null, loopRangeMs = null, timelineCues = [], iPlusOneCueIndices = [], savedCueIndices = [],
}: PlayerBarProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const speedRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(Infinity);
  const [height, setHeight] = useState(0);
  const [visible, setVisible] = useState(true);
  // The prototype prints the CUE numbers of the range on the loop button, not
  // «A–B»: the button then reads like the rail's own chip (rail.loopRange).
  const loopCues = loopRangeCueIndices
    ? { a: loopRangeCueIndices.start + 1, b: loopRangeCueIndices.end + 1 }
    : loopRangeMs && timelineCues.length
      ? { a: cueIndexAt(timelineCues, loopRangeMs.start) + 1, b: cueIndexAt(timelineCues, loopRangeMs.end) + 1 }
      : null;
  const [popupOpen, setPopupOpen] = useState(false);
  // El pulso HUD (play/pausa) del escenario: `seq` re-monta el nodo con `key`
  // para que la animación `kvl-hud-pop` se re-dispare en cada alternancia.
  const [hudPulse, setHudPulse] = useState<{ kind: 'play' | 'pause'; seq: number } | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const hideTimer = useRef<number | null>(null);
  // The duration the element reports. A `<video>` that mounts before metadata
  // answers `NaN`; reading it once at render left the bar at `0:00 / 0:00`
  // for the whole episode because the element reference never changed.
  const [liveDurationMs, setLiveDurationMs] = useState<number | null>(null);
  useEffect(() => {
    if (!video) return;
    const sync = () => {
      setLiveDurationMs(
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration * 1000 : null,
      );
    };
    video.addEventListener('loadedmetadata', sync);
    video.addEventListener('durationchange', sync);
    sync();
    return () => {
      video.removeEventListener('loadedmetadata', sync);
      video.removeEventListener('durationchange', sync);
    };
  }, [video]);
  const duration = liveDurationMs ?? durationProp;
  useEffect(() => {
    const el = barRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    // TWO measurements, on purpose. The breakpoints read the prototype's own
    // number: it observes its bar and takes `contentRect.width`, the row INSIDE
    // the `px-6` padding. The HEIGHT App lifts the caption by is the BORDER
    // box, because the caption has to clear the whole band.
    const observer = new ResizeObserver(([entry]) => {
      const border = entry.borderBoxSize?.[0];
      setWidth(Math.round(entry.contentRect.width));
      setHeight(Math.round(border ? border.blockSize : entry.contentRect.height));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const wake = () => {
      setVisible(true);
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      if (!playing || openPopoverRef.current !== null) return;
      hideTimer.current = window.setTimeout(() => {
        hideTimer.current = null;
        setVisible(false);
      }, HIDE_AFTER_MS);
    };
    wake();
    window.addEventListener('pointermove', wake, true);
    window.addEventListener('mousemove', wake, true);
    return () => {
      window.removeEventListener('pointermove', wake, true);
      window.removeEventListener('mousemove', wake, true);
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    };
  }, [playing]);
  // A native Netflix popup (CC list, episodes drawer) sits in the page, BELOW
  // our closed root. While it is open the row must yield pointer events or the
  // user's click lands on our transparent chrome instead of the menu.
  useEffect(() => {
    const check = () => setPopupOpen(popupOpenNow(platform));
    check();
    // PR #173: same shared observer as the control probes — one sweep, one
    // React render per coalesced batch.
    return onDomChanged(check);
  }, [platform]);
  // The icon follows the real state, which the browser owns, not us.
  useEffect(() => {
    const sync = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', sync);
    sync();
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  // A clean capture takes the frame: our chrome (and the caption's lift) must
  // not be in it, so the bar reports itself hidden for the whole capture.
  const reportedVisible = visible && !capturing;
  // ONE flag for "the user can touch this bar": on screen AND not yielding to
  // a native popup. Both children derive their pointer-events from it.
  const interactive = reportedVisible && !popupOpen;
  useEffect(() => {
    onVisibilityChange?.(reportedVisible, height);
  }, [onVisibilityChange, reportedVisible, height]);
  useEffect(() => {
    onPopupChange?.(popupOpen);
  }, [onPopupChange, popupOpen]);
  // Keyboard entry re-arms the auto-hide instead of leaving an inert bar: a
  // Tab into `opacity: 0` chrome used to focus controls nobody could see.
  const wakeOnFocus = useCallback(() => {
    if (capturing) return;
    setVisible(true);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    if (!playing) return;
    hideTimer.current = window.setTimeout(() => setVisible(false), HIDE_AFTER_MS);
  }, [capturing, playing]);
  // The prototype's own thresholds (PlayerControls.tsx:229-232), from the
  // measured width of the bar — not one «compact» flag that turned everything
  // off at once.
  const showTimeLabels = width >= 540;
  const showSkip10 = width >= 640;
  const showChipLabels = width >= 720;
  const useCenteredGrid = width >= 760;
  // Wheel over the speed control steps it, like the mock. The listener is
  // native and non-passive: React's onWheel cannot preventDefault.
  useEffect(() => {
    const el = speedRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      const delta = event.deltaY || event.deltaX;
      if (!delta) return;
      event.preventDefault();
      const index = Math.max(0, PLAYBACK_SPEEDS.indexOf(speed));
      // The prototype's OWN direction (PlayerControls.tsx:245): a wheel UP goes
      // FASTER. The app had it the other way round, so the pill answered
      // backwards to the gesture the prototype documents.
      const next = Math.min(PLAYBACK_SPEEDS.length - 1, Math.max(0, index + (delta < 0 ? 1 : -1)));
      if (next !== index) {
        onSpeed(PLAYBACK_SPEEDS[next]);
        onCueNav?.(t('player.speedNow', { speed: fmtSpeed(PLAYBACK_SPEEDS[next]) }));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [speed, onSpeed, onCueNav]);
  // The bar-level guard the prototype also keeps: a wheel over ANY of its wheel
  // controls must not scroll the page under it (YouTube scrolls the document
  // when a video's own controls swallow nothing). React registers `onWheel` as
  // passive, so this is a native, non-passive listener on the bar itself.
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const guard = (event: WheelEvent) => {
      if ((event.target as HTMLElement | null)?.closest('[data-wheel-control]')) event.preventDefault();
    };
    el.addEventListener('wheel', guard, { passive: false });
    return () => el.removeEventListener('wheel', guard);
  }, []);
  // Long press = the slow pass. Both report the HUD label the mock does.
  const replay = useLongPress(
    () => { onReplay(); onCueNav?.(t('shortcut.replay')); },
    () => { onReplaySlow(); onCueNav?.(t('player.slowReplay', { speed: fmtSpeed(SLOW_REPLAY_RATE) })); },
  );
  // Shortcut hints, exactly like StudyBar: the user's live combo, formatted
  // by the one helper so both bars read the same.
  const shortcuts = useKivaraStore((state) => state.shortcuts);
  // The CC dot's ink depends on the study modes, exactly like the prototype's
  // (indigo while the line is being listened to or read, white otherwise).
  const listenFirst = useKivaraStore((state) => state.study.listenFirst);
  const reading = useKivaraStore((state) => state.mode === 'reading');
  const combo = (id: string) => comboOf(shortcuts, id);
  const speedTitle = [t('rail.speed'), [combo('slower'), combo('faster')].filter(Boolean).join(' / ')]
    .filter(Boolean)
    .join(' · ');
  // PR #172: OUR menus. One at a time, and the tray stays on screen while one
  // is open — a menu that fades out with its own sheet is unusable.
  const [openPopover, setOpenPopover] = useState<'tracks' | 'episodes' | 'speed' | 'platform' | null>(null);
  // Qué menú del SITIO está abierto en el espejo (fuentes, ajustes, episodios).
  const [platformKind, setPlatformKind] = useState<NativeMenuKind | null>(null);
  const [catalog, setCatalog] = useState<NetflixEpisodesCatalog | null>(null);
  // The auto-hide listener lives in an effect that must not re-subscribe on
  // every menu toggle, so it reads the menu state through a ref.
  const openPopoverRef = useRef<'tracks' | 'episodes' | 'speed' | 'platform' | null>(null);
  openPopoverRef.current = openPopover;
  // The stage listener (below) must not re-subscribe on every render —
  // `toggleFullscreen` and the props are fresh closures each time — so the
  // latest values travel in refs.
  const capturingRef = useRef(capturing);
  capturingRef.current = capturing;
  const popupOpenRef = useRef(popupOpen);
  popupOpenRef.current = popupOpen;
  const onTogglePlayRef = useRef(onTogglePlay);
  onTogglePlayRef.current = onTogglePlay;
  // El gesto del escenario decide el `kind` del pulso a partir del estado que
  // tenía el vídeo ANTES de alternar; el `playing` del cierre quedaría obsoleto
  // porque el listener se enlaza una sola vez.
  const playingRef = useRef(playing);
  playingRef.current = playing;
  // PR #176: the combined selector covers both the modern and the legacy
  // Netflix control names, and the sticky answer survives the native bar's
  // idle teardown within one episode (resetKey = route + media source).
  // El nombre del control por plataforma vive en la TABLA (`player-controls`):
  // mapple llama «Episodios» a su botón y Netflix `control-episodes-selector`.
  const EPISODES_SELECTOR = bridgeSelector(platform, 'episodes');
  const stickyResetKey = nativeControlResetKey(video);
  const episodes = useStickyNativeControl(EPISODES_SELECTOR, stickyResetKey);
  // How much room is there REALLY above the tray? The tray's own height (~86px)
  // said nothing about the player: every menu was clamped to its 180px floor on
  // any screen. Measured from the tray's top edge up to the box it is positioned
  // in, and re-measured on resize.
  const [availableAbovePx, setAvailableAbovePx] = useState(360);
  const measureAvailableAbove = useCallback(() => {
    const barRect = barRef.current?.getBoundingClientRect();
    const rootRect = (barRef.current?.offsetParent as HTMLElement | null)?.getBoundingClientRect();
    setAvailableAbovePx(
      barRect && rootRect && barRect.top > rootRect.top
        ? Math.round(barRect.top - rootRect.top - 24)
        : 360,
    );
  }, []);
  useEffect(() => {
    if (openPopover === null) return;
    measureAvailableAbove();
    window.addEventListener('resize', measureAvailableAbove);
    return () => window.removeEventListener('resize', measureAvailableAbove);
  }, [openPopover, measureAvailableAbove]);
  // The catalog belongs to the VIDEO, and the graph may hydrate late: it is
  // re-read on every video change and once more when the user reaches for the
  // menu with nothing cached.
  //
  // El catálogo es NETFLIX: lo lee el puente MAIN-world de falcorCache. En
  // mapple (o cualquier otro sitio) no hay nada que leer, así que el botón
  // «Episodios» va directo al menú de la plataforma en vez de pedirle datos a
  // un reproductor que no está.
  const hasCatalog = platform === 'netflix';
  const refreshCatalog = useCallback(async (): Promise<NetflixEpisodesCatalog | null> => {
    if (!hasCatalog) return null;
    try {
      const next = await listEpisodesThroughMainWorld();
      setCatalog(next);
      return next;
    } catch {
      setCatalog(null);
      return null;
    }
  }, [hasCatalog]);
  // PR #173: the catalog is read ON DEMAND — a click (or hover) on Episodios
  // asks the graph then. Netflix starts the video the moment the tray mounts,
  // and walking a real falcorCache on that frame stole time from the decoder:
  // the boot stall this PR fixes. Compat: when the site mounts NO episodes
  // control (a film hides it too), ONE deferred look after 2.5 s decides
  // whether the button exists at all; it is cancelled on unmount and never
  // runs on frame 0.
  const deferredCatalogTried = useRef(false);
  useEffect(() => {
    if (!hasCatalog || episodes || deferredCatalogTried.current) return;
    const handle = window.setTimeout(() => {
      deferredCatalogTried.current = true;
      void refreshCatalog();
    }, 2500);
    return () => window.clearTimeout(handle);
  }, [hasCatalog, episodes, refreshCatalog]);
  // The tray holds still while a menu is open, and any interruption (a capture,
  // a native popup) closes it: its anchors move under those conditions.
  useEffect(() => {
    if (openPopover !== null && (capturing || popupOpen)) setOpenPopover(null);
  }, [openPopover, capturing, popupOpen]);
  // Opening a menu cancels a hide timer that was ALREADY armed (the pointer
  // armed one up to 3s before the click): otherwise the tray — and the menu it
  // anchors — fade out while the user is reading it.
  useEffect(() => {
    if (openPopover === null) {
      // Closing a menu must re-arm the idle timer even if the pointer does not
      // move again: otherwise the tray stays stuck on screen for the rest of
      // the video until a mouse twitch (the "bottom bar stays forever" bug).
      if (playing && hideTimer.current === null) {
        hideTimer.current = window.setTimeout(() => {
          hideTimer.current = null;
          setVisible(false);
        }, HIDE_AFTER_MS);
      }
      return;
    }
    if (hideTimer.current !== null) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }, [openPopover, playing]);
  useEffect(() => {
    if (openPopover === null) return;
    // No 150 ms expiry: the latch stays up while the menu is open and is
    // removed once it closes, so a slow click on the stage (or a child of
    // `.watch-video`) dismisses the menu without toggling Netflix playback.
    document.documentElement.setAttribute('data-kivara-stage-dismiss', '1');
    const onMenuClosed = () => document.documentElement.removeAttribute('data-kivara-stage-dismiss');
    // The outside-click listener closes the menu on pointerdown; our own
    // capture listener runs BEFORE React commits that state, while the latch
    // is still '1', so the following click is consumed by the MAIN world.
    const onOutsideDown = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('[data-kvl-player-bar]')) return;
      onMenuClosed();
    };
    window.addEventListener('pointerdown', onOutsideDown, true);
    return () => {
      window.removeEventListener('pointerdown', onOutsideDown, true);
      onMenuClosed();
    };
  }, [openPopover]);
  useEffect(() => {
    if (openPopover === null) return;
    const close = () => setOpenPopover(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Escape closes the MENU, not fullscreen: consume it before the player.
      event.preventDefault();
      event.stopPropagation();
      const closing = openPopover;
      close();
      // Focus goes back to the button that OPENED the menu, not to whichever
      // button happens to be first in the strip.
      barRef.current
        ?.querySelector<HTMLElement>(`[data-kvl-trigger="${closing}"]`)
        ?.focus();
    };
    // The tray is ONE hit region — the prototype's own rule: its outside-click
    // guard exempts `barRef.current.contains(target)`. Every one of our controls
    // AND the open menu live inside the tray, so a press on any of them must
    // never count as "outside": the speed pill sits in the CENTRE capsule and
    // its list hangs from it, and reading those as outside closed the menu on
    // `pointerdown` so the following `click` re-opened it (the pill never
    // closed) and swallowed a row's click before it landed. Only a press
    // elsewhere — the page, or one of our overlays outside the tray — closes.
    //
    // Two listeners, because a CLOSED root hides its inner nodes from a
    // page-side event: Chromium retargets the press to our HOST before the
    // window sees it, so the page check can only read the id; the root's own
    // capture listener sees the real node. Where nothing is retargeted (tests,
    // or a host that mounts us openly) both apply the same `insideTray` rule.
    const root = barRef.current?.getRootNode() as (ParentNode & EventTarget) | null;
    const MENU_SEL = '[data-kvl-track-popover], [data-kvl-episodes-popover], [data-kvl-speed-popover], [data-kvl-platform-menu]';
    const TRIGGER_SEL = '[data-kvl-trigger], [data-kvl-platform-menu-trigger]';
    const insideMenu = (target: Node | null): boolean => {
      const el = target instanceof Element ? target : target?.parentElement ?? null;
      return !!el && (el.closest(MENU_SEL) != null || el.closest(TRIGGER_SEL) != null);
    };
    const onInside = (event: Event) => {
      if (insideMenu(event.target as Node | null)) return;
      close();
    };
    const onPage = (event: Event) => {
      const target = event.target as HTMLElement | null;
      // A press retargeted to our shadow host is inside our chrome: the
      // root's capture listener sees the real node and decides.
      if (target?.id?.startsWith('kivara-lingo')) return;
      if (insideMenu(target)) return;
      close();
    };
    window.addEventListener('keydown', onKey, true);
    root?.addEventListener('pointerdown', onInside, true);
    window.addEventListener('pointerdown', onPage, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      root?.removeEventListener('pointerdown', onInside, true);
      window.removeEventListener('pointerdown', onPage, true);
    };
  }, [openPopover]);
  /**
   * Abre un menú del sitio EN NUESTRO DISEÑO si la plataforma lo declara
   * (`PLATFORM_MENUS`); si no, devuelve `false` y el llamador usa el puente
   * nativo. Un solo menú abierto a la vez, como el resto de la barra.
   */
  const openMirror = useCallback((kind: NativeMenuKind): boolean => {
    if (!platformMenu(platform, kind)) return false;
    setPlatformKind(kind);
    setOpenPopover('platform');
    return true;
  }, [platform]);

  const NEXT_EPISODE_SELECTOR = bridgeSelector(platform, 'nextEpisode');
  const nextEpisode = useStickyNativeControl(NEXT_EPISODE_SELECTOR, stickyResetKey);
  // Los controles que la TABLA añade a la barra para esta plataforma (hoy:
  // ajustes de vídeo, fuentes y enviar a dispositivo en mapple). Los tres que
  // se pintan a mano quedan fuera.
  //
  // Sin umbral de ancho: medido en mapple estrechando la barra en el DOM, la
  // fila se queda en los mismos 6 px de residuo (los márgenes negativos) con y
  // sin estos botones a 1000, 950, 900 y 800 px —así que no hay nada que
  // recortar— y el grupo de la derecha nunca llega a tocar la cápsula
  // (medido: 12 px de aire a 900, 8 px a 800).
  const extraBridges = (NATIVE_BRIDGES[platform ?? 'generic'] ?? [])
    .filter((bridge) => !HAND_WIRED_BRIDGES.has(bridge.id));
  const [pipActive, togglePip] = usePictureInPicture(hasOwnControl(platform, 'pip') ? video : null);
  // PR #176: the next episode of the SAME season, or the first episode of the
  // next one once the current season runs out. From the catalog the bus read —
  // no guessing, no scraping.
  const nextEpisodeId = useMemo(() => {
    if (!catalog?.currentVideoId) return null;
    const seasons = catalog.seasons;
    for (let index = 0; index < seasons.length; index += 1) {
      const list = seasons[index].episodes;
      const at = list.findIndex((episode) => episode.id === catalog.currentVideoId);
      if (at < 0) continue;
      if (at < list.length - 1) return list[at + 1].id;
      const following = seasons[index + 1]?.episodes;
      return following && following.length > 0 ? following[0].id : null;
    }
    return null;
  }, [catalog]);
  // PR #177: NO synthetic wake. The old mount-time `onWakeNative()` injected
  // pointer activity over `.watch-video` while Netflix's player was still
  // booting — the video-load stall on this machine. `isSeries` + the catalog +
  // the sticky probes keep the controls visible; when the user moves the REAL
  // mouse, the row remounts and the probes follow.

  // Rapid ±10 s clicks accumulate on the pending destination while the async
  // Netflix seek is still in flight: without this, the second click read the
  // OLD media clock and both sought to nearly the same point.
  const pendingSeekByRef = useRef<{ at: number; targetMs: number } | null>(null);
  const seekBy = (deltaMs: number) => {
    const now = Date.now();
    const pending = pendingSeekByRef.current;
    const base = pending && now - pending.at < 1_500
      ? pending.targetMs
      : readPlaybackTimeMs();
    const target = Math.max(0, duration > 0 ? Math.min(duration, base + deltaMs) : base + deltaMs);
    pendingSeekByRef.current = { at: now, targetMs: target };
    // Through the adapter, never the element: Netflix rejects direct writes
    // (M7375) and the controller is what keeps seeking alive across episodes.
    onSeek(target);
  };

  /**
   * Fullscreen, synchronously: Chromium only honours `requestFullscreen` inside
   * the user's gesture, so a `setTimeout` (what `nativeClick` needs for the
   * native row) would lose the activation and silently do nothing.
   */
  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {});
      return;
    }
    // El elemento y el respaldo salen de la TABLA por plataforma: antes estaban
    // fijos a Netflix (`resolvePlayerRoot('netflix', …)` y
    // `[data-uia^="control-fullscreen-"]`), así que en mapple el botón pedía la
    // pantalla completa al elemento equivocado y su respaldo pulsaba un nodo que
    // allí no existe: no hacía NADA (lo que el dueño ve como «se bugea»).
    const root = resolvePlayerRoot(platform ?? 'generic', video ?? null) as unknown as { requestFullscreen?: () => Promise<void> } | null;
    const fallback = () => nativeClick(bridgeSelector(platform, 'fullscreen'), onWakeNative);
    if (root && typeof root.requestFullscreen === 'function') {
      void root.requestFullscreen().catch(fallback);
      return;
    }
    fallback();
  };
  // The stage listener closes over `toggleFullscreen` (a fresh closure each
  // render); keep the latest one in a ref so the listener is bound once.
  const toggleFullscreenRef = useRef(toggleFullscreen);
  toggleFullscreenRef.current = toggleFullscreen;

  /**
   * The stage: one click on the video toggles play/pause, a double click asks
   * for fullscreen — the prototype's `handleStageClick` /
   * `handleStageDoubleClick` (`VideoPlayer.tsx`).
   *
   * It listens on the `<video>` ELEMENT, so only a click whose topmost element
   * IS the stage reaches it: the caption plate, the word card, the tray and the
   * menus all paint above the video and own their clicks, so nothing of ours is
   * stolen. The two clicks of a double click are coalesced so the gesture does
   * not also flip playback.
   */
  useEffect(() => {
    if (!video) return;
    let timer: number | null = null;
    /**
     * El estado de reproducción en el momento de PULSAR.
     *
     * Hace falta porque el reproductor del sitio también escucha el clic en SU
     * vídeo: medido en mapple, su `pause()` llega en el mismo clic
     * (`/_next/static/chunks/1gouhts1_17c6.js`) y nuestro volcado —que espera
     * 220 ms para no pisar el doble clic— leía ya el estado cambiado y volvía a
     * arrancarlo. Resultado: «pausa y reanuda al instante», lo que reportó el
     * dueño. Si al llegar nuestro turno el estado NO es el que había al pulsar,
     * ese clic ya lo atendió el sitio y aquí no se toca nada.
     */
    let pressedPaused: boolean | null = null;
    /** La reafirmación de pausa viva de este escenario (ver `holdPause…`). */
    let cancelPauseHold: (() => void) | null = null;
    const cancel = () => {
      if (timer !== null) { window.clearTimeout(timer); timer = null; }
    };
    const onPointerDown = () => {
      pressedPaused = video.paused;
      // Un gesto nuevo manda: la reafirmación de la pausa anterior se retira
      // aquí, o al volver a pulsar para reanudar lo pausaría otra vez.
      cancelPauseHold?.();
      cancelPauseHold = null;
    };
    const onClick = () => {
      // A menu, a capture or a native popup owns the frame: the stage is inert
      // (the prototype returns early for `openMenu` / `capture`).
      if (capturingRef.current || openPopoverRef.current !== null || popupOpenRef.current) return;
      // Second click of a double click: drop the pending toggle; `dblclick`
      // handles the gesture.
      if (timer !== null) { cancel(); return; }
      timer = window.setTimeout(() => {
        timer = null;
        const pressed = pressedPaused;
        pressedPaused = null;
        if (pressed !== null && video.paused !== pressed) {
          // Ese clic ya lo atendió el sitio. Se decide por la INTENCIÓN: venía
          // reproduciendo ⇒ el usuario pedía PAUSA, y en un reproductor que se
          // arranca solo en `canplay` (mapple) esa pausa rebotaría — se
          // reafirma. Si venía en pausa, pedía reproducir: su play se respeta.
          if (!pressed && siteRestartsOnCanPlay(platform)) {
            cancelPauseHold?.();
            cancelPauseHold = holdPauseAgainstSiteRestart(video);
          }
          return;
        }
        // El pulso acompaña al GESTO del escenario (no a todo cambio de estado):
        // mismo `kind` derivado del estado previo que el prototipo.
        const next = !playingRef.current;
        setHudPulse((prev) => ({ kind: next ? 'play' : 'pause', seq: (prev?.seq ?? 0) + 1 }));
        onTogglePlayRef.current();
      }, DOUBLE_CLICK_GUARD_MS);
    };
    const onDblClick = () => { cancel(); toggleFullscreenRef.current(); };
    video.addEventListener('pointerdown', onPointerDown, true);
    video.addEventListener('click', onClick);
    video.addEventListener('dblclick', onDblClick);
    return () => {
      cancel();
      cancelPauseHold?.();
      video.removeEventListener('pointerdown', onPointerDown, true);
      video.removeEventListener('click', onClick);
      video.removeEventListener('dblclick', onDblClick);
    };
  }, [video, platform]);

  return (
    <>
      {/* El pulso HUD centrado del prototipo (VideoPlayer.tsx): aparece con el
          clic en el escenario y nunca durante una captura limpia. `key={seq}`
          re-monta el nodo para re-disparar `kvl-hud-pop` en cada alternancia; el
          contenedor es `pointer-events-none` y se apaga solo (`forwards`). */}
      {hudPulse && !capturing && (
        <div
          key={hudPulse.seq}
          aria-hidden="true"
          data-chrome=""
          data-kvl-hud={hudPulse.kind}
          className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center"
        >
          <div className="kvl-hud-pop w-16 h-16 rounded-full bg-[#0d0d13]/[0.92] ring-1 ring-white/[0.14] shadow-[0_18px_44px_-8px_rgba(0,0,0,0.85)] flex items-center justify-center text-white">
            {hudPulse.kind === 'play' ? <Play size={26} fill="currentColor" className="ml-0.5" /> : <Pause size={26} fill="currentColor" />}
          </div>
        </div>
      )}
      <div
        ref={barRef}
        data-kvl-player-bar=""
      // The E2E bridge and the hit map read this: a hidden bar must publish
      // no boxes and no clickable controls.
      data-kvl-bar-hidden={reportedVisible ? undefined : ''}
      data-chrome=""
      role="toolbar"
      aria-label={t('rail.title')}
      onFocusCapture={wakeOnFocus}
      // `z-[45]` while one of OUR menus is open: the caption layer rises to
      // `z-35` the moment the pointer touches it (the word card belongs above
      // the tray), and the tray's own `z-20` put the OPEN MENU under the
      // caption — a click on a row landed on the subtitle instead of the row.
      className={`kvl-ui absolute inset-x-0 bottom-0 px-6 pb-5 ${openPopover ? 'z-[45]' : 'z-20'} flex flex-col gap-3 transition-opacity duration-300 pointer-events-none focus-within:opacity-100 [@media(hover:none)]:opacity-100 ${
        reportedVisible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      {/* The cinematic fade lives in its OWN layer: it grows upward past the
          controls and takes no space in the box `barRef` measures — the box is
          what `availableAbovePx` and `captionLiftPx` read, so painting the
          gradient here must not eat the menu's room. The stops are the
          prototype's own (`rgba(3,3,6,·)`), and the band it fills is as tall as
          the prototype's `pt-16` above the controls. */}
      <span
        aria-hidden="true"
        className="absolute inset-x-0 -top-16 bottom-0 pointer-events-none"
        style={{ background: 'linear-gradient(to top, rgba(3,3,6,0.92) 0%, rgba(3,3,6,0.58) 48%, rgba(3,3,6,0) 100%)' }}
      />
      <SeekBar duration={duration} onSeek={onSeek} interactive={interactive} video={video} visible={reportedVisible} loopRangeMs={loopRangeMs} timelineCues={timelineCues} iPlusOneCueIndices={iPlusOneCueIndices} savedCueIndices={savedCueIndices}
        // The clock hides on its own too, at the prototype's own threshold.
        timeLeft={showTimeLabels ? <TimeReadout duration={duration} variant="elapsed" visible={reportedVisible} /> : null}
        timeRight={showTimeLabels ? <TimeReadout duration={duration} variant="total" visible={reportedVisible} /> : null} />
      <div
        data-kvl-player-row=""
        className={`${useCenteredGrid ? 'grid grid-cols-[1fr_auto_1fr] items-center gap-3' : 'flex items-center justify-between gap-2'} text-white ${interactive ? 'pointer-events-auto' : 'pointer-events-none'}`}
      >
        {/* ── Left: the video itself ─────────────────────────────────────── */}
        {/* The prototype's transport cluster. `-ml-1.5` pays back the first
            button's padding on the left edge; `shrink-0` keeps the 36 px hit
            areas at 36 px in a narrow row (without it the glyphs ran into each
            other, squeezed to their own width). */}
        <div className="flex items-center gap-1 -ml-1.5 shrink-0 justify-self-start">
          <button type="button" onClick={onTogglePlay} title={playing ? t('player.pause') : t('player.play')}
            aria-label={playing ? t('player.pause') : t('player.play')}
            className={SMALL}>
            <span key={playing ? 'pause' : 'play'} className="kvl-icon-morph inline-flex items-center justify-center">
              {playing ? <Pause size={21} fill="currentColor" /> : <Play size={21} fill="currentColor" className="ml-0.5" />}
            </span>
          </button>
          {showSkip10 && (
            <>
              <button type="button" onClick={() => { seekBy(-TEN_SECONDS_MS); onCueNav?.('−10 s'); }} aria-label={t('player.back10')} title={t('player.back10')} className={SMALL}>
                <SeekStep10Glyph />
              </button>
              <button type="button" onClick={() => { seekBy(TEN_SECONDS_MS); onCueNav?.('+10 s'); }} aria-label={t('player.forward10')} title={t('player.forward10')} className={SMALL}>
                <SeekStep10Glyph forward />
              </button>
            </>
          )}
          {(nextEpisode || nextEpisodeId !== null) && (
            <button type="button"
              data-kvl-bridge={NEXT_EPISODE_SELECTOR ? 'nextEpisode' : undefined}
              onClick={() => {
                nativeClick(NEXT_EPISODE_SELECTOR, onWakeNative);
                // PR #176: when the native node is gone (or the click was
                // swallowed by the idle teardown), the catalog knows the id:
                // navigate after a beat unless the player already did it.
                const target = nextEpisodeId ? episodeWatchUrl(nextEpisodeId) : null;
                if (target) {
                  window.setTimeout(() => {
                    if (!window.location.pathname.includes(nextEpisodeId!)) window.location.assign(target);
                  }, 180);
                }
              }}
              aria-label={t('player.nextEpisode')} title={t('player.nextEpisode')} className={SMALL}>
              <SkipForward size={19} fill="currentColor" />
            </button>
          )}
          <VolumeControl video={video} onSetVolume={onSetVolume} onSetMuted={onSetMuted} />
        </div>

        {/* ── Centre: the Kivara study capsule ───────────────────────────── */}
        <div
          data-kvl-study-capsule=""
          className="kvl-cinema-pill relative justify-self-center flex items-center gap-1 rounded-full px-1.5 py-1 shrink-0"
        >
          {/* The three cue controls are their own tighter group (`gap-0.5`): the
              pill's own `gap-1` belongs to the separators between groups. */}
          <div className="flex items-center gap-0.5">
            <button type="button" onClick={() => { onPrev(); onCueNav?.(t('shortcut.prev')); }} title={withCombo(t('shortcut.prev'), combo('prev'))} aria-label={t('shortcut.prev')} className={NAV}>
              <ChevronLeft size={14} weight="bold" />
            </button>
            <button type="button" {...replay} title={`${withCombo(t('shortcut.replay'), combo('replay'))}
${withCombo(t('player.holdSlower'), combo('replaySlow'))}`} aria-label={t('shortcut.replay')} className={NAV}>
              <RotateCcw size={14} weight="bold" />
            </button>
            <button type="button" onClick={() => { onNext(); onCueNav?.(t('shortcut.next')); }} title={withCombo(t('shortcut.next'), combo('next'))} aria-label={t('shortcut.next')} className={NAV}>
              <ChevronRight size={14} weight="bold" />
            </button>
          </div>
          <span className="w-px h-3.5 bg-white/[0.1] mx-0.5" />
          <button type="button" onClick={onToggleAutoPause} title={withCombo(t('rail.autoPause'), combo('autoPause'))} aria-label={t('rail.autoPause')} aria-pressed={autoPauseCue} className={chip(autoPauseCue)}>
            <Pause size={11.5} fill="currentColor" className={autoPauseCue ? 'text-indigo-300' : 'text-zinc-400'} />{showChipLabels && t('rail.autoPauseShort')}
          </button>
          <button
            type="button"
            onClick={loopRangeMs && onClearLoopRange ? onClearLoopRange : onToggleLoop}
            title={loopCues ? t('rail.loopRangeClear', loopCues) : withCombo(t('shortcut.loop'), combo('loop'))}
            aria-label={loopCues ? t('rail.loopRange', loopCues) : t('shortcut.loop')}
            aria-pressed={loopCue || Boolean(loopRangeMs)}
            className={chip(loopCue || Boolean(loopRangeMs))}
          >
            <Repeat size={12.5} weight="bold" className={loopCue || loopRangeMs ? 'text-indigo-300' : 'text-zinc-400'} />{showChipLabels && (loopCues ? t('rail.loopRange', loopCues) : t('rail.loop'))}
          </button>
          <span className="w-px h-3.5 bg-white/[0.1] mx-0.5" />
          {/* The prototype's single speed pill + its precision popover: the
              wheel steps through the ladder, the pill opens the list. */}
          <div ref={speedRef} className="relative">
            <button
              type="button"
              data-wheel-control
              data-kvl-speed-pill=""
              // Same anchor contract as the tracks/episodes triggers: Escape
              // can hand the focus back to the button that opened the menu.
              data-kvl-trigger="speed"
              onClick={() => setOpenPopover((open) => (open === 'speed' ? null : 'speed'))}
              aria-expanded={openPopover === 'speed'}
              // WCAG 2.5.3: the visible text (the rate) has to be part of the
              // accessible name — «Velocidad» alone does not contain «1×».
              aria-label={`${fmtSpeed(speed)} · ${t('rail.speed')}`}
              title={speedTitle}
              className={`kvl-num h-7.5 min-w-[40px] px-2.5 rounded-full text-[12px] font-medium flex items-center justify-center kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 ${
                speed !== 1 || openPopover === 'speed'
                  ? 'bg-white/[0.14] text-white'
                  : 'text-zinc-300 hover:text-white hover:bg-white/[0.07]'
              }`}
            >
              {fmtSpeed(speed)}
            </button>
            {openPopover === 'speed' && (
              <Suspense fallback={null}>
                <PlayerSpeedPopover
                  open
                  onClose={() => setOpenPopover(null)}
                  speed={speed}
                  onSpeed={(value) => {
                    onSpeed(value);
                    onCueNav?.(t('player.speedNow', { speed: fmtSpeed(value) }));
                  }}
                  shortcutHint={[combo('slower'), combo('faster')].filter(Boolean).join(' / ')}
                />
              </Suspense>
            )}
          </div>
        </div>

        {/* ── Right: tracks, columns, fullscreen ─────────────────────────── */}
        {/* The prototype's five icons in one cluster: `gap-1`, the same paid-back
            negative margin on the right edge, and NO divider between the site's
            own menus and the study views — the prototype draws the separator
            only inside the pill. */}
        <div className="relative flex items-center gap-1 -mr-1.5 shrink-0 justify-self-end">
          <div className="relative flex items-center gap-1">
            <button type="button"
              data-kvl-trigger="tracks"
              // El menú es NUESTRO (con respaldo en el del sitio, si lo tiene):
              // la marca sólo dice qué control de la plataforma hace de puente.
              data-kvl-bridge={bridgeSelector(platform, 'tracks') ? 'tracks' : undefined}
              onClick={() => setOpenPopover((open) => (open === 'tracks' ? null : 'tracks'))}
              aria-label={t('player.netflixSubtitles')} title={t('player.netflixSubtitles')}
              aria-haspopup="dialog" aria-expanded={openPopover === 'tracks'}
              className={`${openPopover === 'tracks' ? SMALL_ACTIVE : SMALL} relative`}>
              <Subtitles size={19} />
              {/* The dot means Kivara's subtitles are ON (the store's flag). */}
              {subtitlesVisible && (
                <span
                  aria-hidden="true"
                  className={`absolute -bottom-1 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full pointer-events-none ${
                    listenFirst || reading ? 'bg-indigo-400' : 'bg-white'
                  }`}
                />
              )}
            </button>
            {/* El botón se pinta cuando HAY algo detrás: nuestro catálogo
                (Netflix) o el control de episodios del sitio. Sin ninguno de
                los dos sería un botón muerto. */}
            {((catalog?.seasons.length ?? 0) > 0 || (isSeries && EPISODES_SELECTOR !== null) || (EPISODES_SELECTOR !== null && episodes)) && (
              <button type="button"
                data-kvl-trigger="episodes"
                data-kvl-bridge={EPISODES_SELECTOR ? 'episodes' : undefined}
                // Reaching for the button is the moment the graph is worth
                // reading: a prefetch that costs nothing when it is cached.
                onPointerEnter={() => { if (!catalog) void refreshCatalog(); }}
                onClick={() => {
                  if ((catalog?.seasons.length ?? 0) > 0) {
                    setOpenPopover((open) => (open === 'episodes' ? null : 'episodes'));
                    return;
                  }
                  // Sin catálogo propio (mapple), el menú del sitio es el menú:
                  // se pulsa su botón, que es el que tiene las viñetas, la
                  // sinopsis y el progreso de cada episodio.
                  if (!hasCatalog) {
                    // mapple: la lista del sitio (con su buscador y su
                    // temporada) dibujada con nuestras clases.
                    if (openMirror('episodes')) return;
                    nativeClick(EPISODES_SELECTOR, onWakeNative);
                    return;
                  }
                  // The graph can hydrate after the mount: one more look before
                  // handing the user to the site's own menu.
                  void refreshCatalog().then((next) => {
                    if ((next?.seasons.length ?? 0) > 0) setOpenPopover('episodes');
                    else nativeClick(EPISODES_SELECTOR, onWakeNative);
                  });
                }}
                aria-label={t('player.episodes')} title={t('player.episodes')}
                aria-haspopup="dialog" aria-expanded={openPopover === 'episodes'}
                className={openPopover === 'episodes' ? SMALL_ACTIVE : SMALL}>
                <Layers size={19} />
              </button>
            )}
            {/* ── Controles de la plataforma que la barra no reimplementa ──
                Tabla `player-controls`: sólo se pinta lo que ESTA plataforma
                declara (ajustes de vídeo, fuentes, enviar a dispositivo…), y el
                botón abre el menú real del sitio. Episodios, pistas y siguiente
                van arriba porque tienen menú propio o respaldo por catálogo. */}
            {extraBridges.map((bridge) => {
              const Icon = BRIDGE_ICONS[bridge.id];
              return (
                <button
                  key={bridge.id}
                  type="button"
                  data-kvl-bridge={bridge.id}
                  // Abre un menú espejo: el cierre «al pulsar fuera» no debe
                  // cerrarlo antes de que este botón lo alterne.
                  data-kvl-platform-menu-trigger=""

                  onClick={() => {
                    if (openMirror(bridge.id as NativeMenuKind)) return;
                    nativeClick(bridgeSelector(platform, bridge.id), onWakeNative);
                  }}
                  aria-label={t(bridge.labelKey)} title={t(bridge.labelKey)}
                  className={SMALL}
                >
                  <Icon size={19} />
                </button>
              );
            })}
            {hasOwnControl(platform, 'pip') && (
              <button type="button"
                data-kvl-own="pip"
                onClick={togglePip}
                aria-label={pipActive ? t('player.pipExit') : t('player.pip')}
                title={pipActive ? t('player.pipExit') : t('player.pip')}
                className={pipActive ? SMALL_ON : SMALL}>
                <PictureInPicture size={19} />
              </button>
            )}
            {openPopover === 'tracks' && (
              <Suspense fallback={null}>
              <PlayerTrackPopover
                onClose={() => setOpenPopover(null)}
                onManualChoice={onManualSubtitleChoice}
                onFallbackNative={() => nativeClick(bridgeSelector(platform, 'tracks'), onWakeNative)}
                availableAbovePx={availableAbovePx}
              />
              </Suspense>
            )}
            {openPopover === 'platform' && platformKind && (
              <Suspense fallback={null}>
                <PlatformMenuPopover
                  open
                  kind={platformKind}
                  platform={platform}
                  placement="above"
                  onClose={() => { setOpenPopover(null); setPlatformKind(null); }}
                />
              </Suspense>
            )}
            {openPopover === 'episodes' && catalog && catalog.seasons.length > 0 && (
              <Suspense fallback={null}>
              <PlayerEpisodesPopover
                catalog={catalog}
                seriesTitle={seriesTitle ?? undefined}
                onClose={() => setOpenPopover(null)}
                availableAbovePx={availableAbovePx}
              />
              </Suspense>
            )}
          </div>
          <button type="button" onClick={onToggleRail} aria-pressed={railOpen} title={withCombo(t('rail.toggle'), combo('rail'))}
            aria-label={t('rail.toggle')}
            className={railOpen ? SMALL_ON : SMALL}>
            <AlignLeft size={19} />
          </button>
          <button type="button" onClick={onTogglePanel} onPointerEnter={onPanelHover} onFocus={onPanelHover} aria-pressed={panelOpen} title={withCombo(t('app.panelToggle'), combo('panel'))}
            aria-label={t('app.panelToggle')}
            className={panelOpen ? SMALL_ON : SMALL}>
            <BrandGlyph size={18} />
          </button>
          <button type="button" onClick={toggleFullscreen}
            title={isFullscreen ? t('player.exitFullscreen') : t('player.fullscreen')}
            aria-label={isFullscreen ? t('player.exitFullscreen') : t('player.fullscreen')} className={SMALL}>
            {isFullscreen ? <ExitFullscreenIcon size={19} /> : <Maximize size={19} />}
          </button>
        </div>
      </div>
    </div>
    </>
  );
}
