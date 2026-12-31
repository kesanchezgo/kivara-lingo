/**
 * PR #172 — Kivara's own Audio / Subtitles / Translation menu.
 *
 * Netflix's own drawer is a full-screen sheet that covers the picture; this is a
 * compact glass panel anchored to our tray. It talks to the player through the
 * Cadmium bridge (the session's own track lists), and every choice is reported
 * to the subtitle watcher so the automatic loop cannot undo what the user just
 * picked.
 *
 * When the player exposes nothing (`applied: false` on every path, or no API at
 * all) the panel says so in one short line and offers the site's own menu — the
 * fallback is a button, never a dead end.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Ear, GraduationCap, Subtitles as SubtitlesIcon, Volume2, Zap } from '../../ui/icons';
import { t } from '../../shared/i18n';
import { useKivaraStore } from '../../shared/use-kivara-store';
import { onRadioKeyDown, radioTabIndex, Toggle } from '../../ui/primitives/settings-primitives';
import {
  listAudioTracks,
  listSubtitleTracks,
  selectAudioTrackThroughMainWorld,
  selectSubtitleTrackByIdThroughMainWorld,
  type NetflixAudioTrackInfo,
} from '../platform-adapters/netflix-main-bridge';
import type { TimedTextTrackInfo } from '../platform-adapters/timed-text';

/** Idle row skin of the track list. */
const SOFT = 'text-zinc-300 hover:bg-white/[0.06] hover:text-white';

const TRANSLATIONS = ['visible', 'blur', 'hidden'] as const;


export interface PlayerTrackPopoverProps {
  onClose: () => void;
  /** Open Netflix's own menu: the fallback when the player exposes nothing. */
  onFallbackNative?: () => void;
  /**
   * The user chose by hand. The watcher marks the episode as decided, so the
   * automatic language switch does not put its track back 2.5 s later.
   */
  onManualChoice?: () => void;
  /** Space between the tray's top edge and the player's, for the max height. */
  availableAbovePx?: number;
}

/** Repeated skin: stated once so the file (and the bundle) carry one copy. */
const ROW1 =
  'flex items-center gap-1.5 px-2 pb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400';
/** Repeated skin: stated once so the file (and the bundle) carry one copy. */
const ROW2 =
  'flex items-center justify-between gap-2';
/** Repeated skin: stated once so the file (and the bundle) carry one copy. */
const ROW3 =
  'h-6 w-7 rounded-full text-[11.5px] font-medium text-zinc-300 hover:text-white hover:bg-white/[0.10] disabled:opacity-40 kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45';
/** The prototype's glass pill: one segmented control per row. */
const GROUP =
  'flex items-center gap-1 rounded-full bg-white/[0.06] ring-1 ring-inset ring-white/[0.06] p-0.5';
const ROW_LABEL = 'text-[12px] font-medium text-zinc-300';

export function PlayerTrackPopover({
  onClose, onFallbackNative, onManualChoice, availableAbovePx,
}: PlayerTrackPopoverProps) {
  const [audio, setAudio] = useState<NetflixAudioTrackInfo[]>([]);
  const [audioCurrent, setAudioCurrent] = useState<string | null>(null);
  const [subtitles, setSubtitles] = useState<TimedTextTrackInfo[]>([]);
  const [subtitleCurrent, setSubtitleCurrent] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const translation = useKivaraStore((state) => state.study.translation);
  const condenseSilences = useKivaraStore((state) => state.study.condenseSilences);
  const listenFirst = useKivaraStore((state) => state.study.listenFirst);
  const mode = useKivaraStore((state) => state.mode);
  const setMode = useKivaraStore((state) => state.setMode);
  const subtitleStyles = useKivaraStore((state) => state.subtitleStyles);
  const setSubtitleStyles = useKivaraStore((state) => state.setSubtitleStyles);
  const setStudy = useKivaraStore((state) => state.setStudy);
  const subtitlesVisible = useKivaraStore((state) => state.subtitlesVisible);
  const setSubtitlesVisible = useKivaraStore((state) => state.setSubtitlesVisible);

  // The player's own lists, read once when the panel opens.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [audioList, subtitleList] = await Promise.all([
        listAudioTracks().catch(() => ({ tracks: [], current: null })),
        listSubtitleTracks().catch(() => ({ tracks: [], current: null })),
      ]);
      if (cancelled) return;
      setAudio(audioList.tracks);
      setAudioCurrent(audioList.current?.trackId ?? null);
      // An "off" pseudo-track is not a list entry: the Off row is ours, always
      // in the same place, and the image-based tracks cannot be learned from.
      setSubtitles(subtitleList.tracks.filter((track) => !track.isNoneTrack && !track.isImageBased));
      setSubtitleCurrent(subtitlesVisible ? (subtitleList.current?.trackId ?? null) : null);
      setLoaded(true);
    })();
    return () => { cancelled = true; };
    // `subtitlesVisible` is read once on open to decide whether the player's
    // current track may mark a row active; re-reading on every toggle would
    // reset the optimistic selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chooseAudio = useCallback((track: NetflixAudioTrackInfo) => {
    // Optimistic: the MAIN-world round trip is a frame behind the click.
    setAudioCurrent(track.trackId);
    void selectAudioTrackThroughMainWorld(track.trackId).catch(() => {});
  }, []);

  const chooseSubtitle = useCallback((rawTrackId: string | null | undefined) => {
    const trackId = rawTrackId ?? null;
    onManualChoice?.();
    setSubtitleCurrent(trackId);
    void selectSubtitleTrackByIdThroughMainWorld(trackId).catch(() => {});
    setSubtitlesVisible(trackId !== null);
  }, [onManualChoice, setSubtitlesVisible]);

  // Escape closes the MENU, not fullscreen: the key is consumed here.
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };

  const empty = loaded && audio.length === 0 && subtitles.length === 0;
  // The room the menu has above the tray, in pixels, and how much of it the
  // settings footer may take.
  //
  // The cap used to be 380 px and the footer's `max-h-[45%]` never applied at
  // all (the popover has `max-height`, not `height`, so a percentage against it
  // resolves to `none`): the footer grew to its own height (~175 px) and cut the
  // audio column — six tracks — with nothing to say it scrolled. Now the menu
  // follows the ROOM, and the footer only yields when the room is genuinely
  // short, keeping the columns' own ~237 px (header + seven rows) for them: at
  // 228 the seventh audio row was cut by 9 px, which is what the owner saw as
  // «se corta y no está completo».
  const roomPx = Math.min(600, Math.max(240, availableAbovePx || 360));
  // The two ceilings ADD UP to the room, so the content always fits inside the
  // menu (`overflow-hidden`: a footer below the box would simply disappear).
  // The footer yields first and the columns keep their whole content — the
  // seven audio tracks the owner saw cut — down to a 297 px room; below that
  // (a toy player) they scroll, which is all that is physically left.
  const footerMaxPx = Math.max(60, roomPx - 237);
  const columnsMaxPx = roomPx - footerMaxPx;

  return (
    <div
      ref={panelRef}
      data-kvl-track-popover=""
      data-kivara-hover-zone="true"
      role="dialog"
      aria-modal="false"
      aria-label={t('player.audioAndSubtitles')}
      onKeyDownCapture={onKeyDown}
      className="kvl-ui dark kvl-obsidian-popover kvl-pop-up-end absolute bottom-full right-0 mb-3 w-[min(384px,calc(100vw-32px))] flex flex-col rounded-2xl text-zinc-100 overflow-hidden z-40 pointer-events-auto"
      style={{ maxHeight: roomPx }}
    >
      {empty ? (
        <div className="px-3.5 py-4 flex flex-col gap-3">
          <p className="text-[12px] text-zinc-400">{t('player.tracksUnavailable')}</p>
          {onFallbackNative && (
            <button
              type="button"
              onClick={onFallbackNative}
              className="self-start h-8 px-3 rounded-full bg-white/[0.08] hover:bg-white/[0.15] text-[12px] font-medium kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
            >
              {t('player.openNativeMenu')}
            </button>
          )}
        </div>
      ) : (
        /* `shrink-0`: the columns take their content and are not shrunk — with
           a flexible basis the flexbox sized this box up to 9 px short of its
           own content and cut the seventh audio track («se corta y no está
           completo»). A short room makes the FOOTER yield and scroll. */
        /* ONE scroll per COLUMN, not one for the pair. The wrapper used to be
           the only `overflow-y-auto`, so dragging the audio list moved the
           subtitles list too. Each column now is a flex column capped at
           `columnsMaxPx` with its own `kvl-scroll` list, so the section header
           (shrink-0) and the footer stay put and only the track list moves.
           The wrapper keeps the cap for the layout test that reads it, and the
           columns repeat it because `max-height` on a grid item's ancestor does
           not constrain the item: it is the column's own cap that gives the
           `flex-1` list a definite box to scroll inside. */
        <div className="min-h-0 shrink-0 grid grid-cols-2 divide-x divide-white/[0.08]" style={{ maxHeight: columnsMaxPx }}>
          {/* ── Audio ─────────────────────────────────────────────────── */}
          {/* Radio rows need a radiogroup PARENT: inside a plain section
              axe reports aria-required-parent on every row. */}
          <div role="radiogroup" className="flex flex-col min-h-0 p-3" style={{ maxHeight: columnsMaxPx }} aria-label={t('player.audio')}>
            <p className={`${ROW1} shrink-0`}>
              <Volume2 size={13} /> {t('player.audio')}
            </p>
            <div className="kvl-scroll min-h-0 flex-1 overflow-y-auto">
            {audio.map((track) => {
              const active = track.trackId === audioCurrent;
              return (
                <button
                  key={track.trackId}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => chooseAudio(track)}
                  className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-left text-[12.5px] kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45 ${
                    active ? 'bg-indigo-500/[0.16] text-white font-medium' : SOFT
                  }`}
                >
                  <span className="w-4 h-4 flex items-center justify-center shrink-0">{active && <Check size={13} weight="bold" className="text-indigo-400" />}</span>
                  <span className="truncate">{track.displayName ?? track.bcp47 ?? track.trackId}</span>
                  {track.isNative && <span className={BADGE}>{t('player.originalAudio')}</span>}
                  {track.trackType === 'ASSISTIVE' && <span className={BADGE}>AD</span>}
                </button>
              );
            })}
            </div>
          </div>

          {/* ── Subtitles ─────────────────────────────────────────────── */}
          <div role="radiogroup" className="flex flex-col min-h-0 p-3" style={{ maxHeight: columnsMaxPx }} aria-label={t('player.subtitles')}>
            <p className={`${ROW1} shrink-0`}>
              <SubtitlesIcon size={13} /> {t('player.subtitles')}
            </p>
            <div className="kvl-scroll min-h-0 flex-1 overflow-y-auto">
            <button
              type="button"
              role="radio"
              aria-checked={!subtitlesVisible}
              onClick={() => chooseSubtitle(null)}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-left text-[12.5px] kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45 ${
                !subtitlesVisible ? 'bg-indigo-500/[0.16] text-white font-medium' : SOFT
              }`}
            >
              <span className="w-4 h-4 shrink-0 flex items-center justify-center">{!subtitlesVisible && <Check size={13} weight="bold" className="text-indigo-400" />}</span>
              <span className="truncate">{t('player.subtitlesOff')}</span>
            </button>
            {subtitles.map((track) => {
              const active = subtitlesVisible && track.trackId === subtitleCurrent;
              const cc = track.rawTrackType === 'CLOSEDCAPTIONS' || track.trackType === 'ASSISTIVE';
              return (
                <button
                  key={track.trackId}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => chooseSubtitle(track.trackId ?? null)}
                  className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-left text-[12.5px] kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45 ${
                    active ? 'bg-indigo-500/[0.16] text-white font-medium' : SOFT
                  }`}
                >
                  <span className="w-4 h-4 shrink-0 flex items-center justify-center">{active && <Check size={13} weight="bold" className="text-indigo-400" />}</span>
                  <span className="truncate">{track.displayName ?? track.bcp47 ?? track.trackId}</span>
                  {cc && <span className={BADGE}>CC</span>}
                </button>
              );
            })}
            </div>
          </div>
        </div>
      )}

      {/* ── Settings footer: capped so the columns keep real room ── */}
      <div className="min-h-0 flex-auto overflow-y-auto kvl-scroll border-t border-white/[0.07] bg-white/[0.02] px-4 py-3 space-y-2.5" style={{ maxHeight: footerMaxPx }}>
      {/* The prototype's own order: the translation segmented control first,
          the font size second, then the three study toggles. */}
      <div className={ROW2}>
        <span className={ROW_LABEL}>{t('tr.title')}</span>
        <div
          role="radiogroup"
          aria-label={t('tr.title')}
          className={GROUP}
          onKeyDown={(event) => onRadioKeyDown(event, TRANSLATIONS, translation, (value) => setStudy((prev) => ({ ...prev, translation: value })))}
        >
          {TRANSLATIONS.map((value, index) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={translation === value}
              tabIndex={radioTabIndex(translation === value, index, true)}
              onClick={() => setStudy((prev) => ({ ...prev, translation: value }))}
              className={`h-6 px-2.5 rounded-full text-[11.5px] font-medium kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45 ${
                translation === value ? 'bg-white/[0.15] text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {t(value === 'visible' ? 'tr.visible' : value === 'blur' ? 'tr.blur' : 'tr.hidden')}
            </button>
          ))}
        </div>
      </div>
      <div className={ROW2}>
        <span className={ROW_LABEL}>{t('player.fontSize')}</span>
        <span className={GROUP}>
          <button
            type="button"
            title={t('player.fontSmaller')}
            disabled={subtitleStyles.fontSize <= 20}
            onClick={() => setSubtitleStyles((prev) => ({
              ...prev, fontSize: Math.max(20, prev.fontSize - 2),
            }))}
            className={ROW3}
          >
            <span>A−</span>{' '}
            <span className="sr-only">{t('player.fontSmaller')}</span>
          </button>
          <span className="kvl-num min-w-[42px] text-center text-[11.5px] font-medium text-zinc-200">{subtitleStyles.fontSize} px</span>
          <button
            type="button"
            title={t('player.fontLarger')}
            disabled={subtitleStyles.fontSize >= 52}
            onClick={() => setSubtitleStyles((prev) => ({
              ...prev, fontSize: Math.min(52, prev.fontSize + 2),
            }))}
            className={ROW3}
          >
            <span>A+</span>{' '}
            <span className="sr-only">{t('player.fontLarger')}</span>
          </button>
        </span>
      </div>
      <div className="pt-2 border-t border-white/[0.06] space-y-2">
        {([
          ['listen', t('listen.title'), <Ear size={14} className="text-zinc-400" />, listenFirst,
            () => setStudy((prev) => ({ ...prev, listenFirst: !prev.listenFirst }))],
          ['condense', t('condense.title'), <Zap size={14} className="text-zinc-400" />, condenseSilences,
            () => setStudy((prev) => ({ ...prev, condenseSilences: !prev.condenseSilences }))],
          ['reading', t('set.readingMode'), <GraduationCap size={14} className="text-zinc-400" />, mode === 'reading',
            () => setMode(mode === 'reading' ? 'learning' : 'reading')],
        ] as const).map(([key, label, icon, on, toggle]) => (
          <div key={key} className={ROW2}>
            <span className="flex items-center gap-2 text-[12px] text-zinc-300">
              {icon}
              <span>{label}</span>
            </span>
            <Toggle on={on} onChange={toggle} ariaLabel={label} />
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}

const BADGE = 'shrink-0 rounded bg-white/[0.1] px-1 py-0.5 text-[10px] font-medium text-zinc-300';
