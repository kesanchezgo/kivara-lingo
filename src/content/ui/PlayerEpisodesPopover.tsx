/**
 * PR #172 — Kivara's own season/episode picker, drawn the prototype's way.
 *
 * The catalog comes from the page's own graph through the bridge (`cmd:
 * 'episodes'`), the only place Netflix keeps it. A film (or a graph we cannot
 * read) answers `null` and the tray falls back to the site's own button.
 *
 * The layout is the prototype's: the series name with its slate glyph, the
 * season pills on the right, and a list of CARDS — a roundel with the episode
 * number (a play glyph for the one playing), the title with its runtime, the
 * synopsis under it. Ours was a flat `E3  title  45 min` table with a solid
 * indigo season pill.
 */
import { useEffect, useState } from 'react';
import { FilmSlate, Play } from '../../ui/icons';
import { t } from '../../shared/i18n';
import { onRadioKeyDown, radioTabIndex } from '../../ui/primitives/settings-primitives';
import { episodeWatchUrl } from '../platform-adapters/netflix-episodes';
import { navigateEpisodeThroughMainWorld } from '../platform-adapters/netflix-main-bridge';

import type { NetflixEpisodesCatalog, NetflixSeasonItem } from '../platform-adapters/netflix-episodes';

export interface PlayerEpisodesPopoverProps {
  catalog: NetflixEpisodesCatalog;
  onClose: () => void;
  /** Space between the tray's top edge and the player's, for the max height. */
  availableAbovePx?: number;
  /** The series on screen, for the header (the prototype's `seriesTitle`). */
  seriesTitle?: string;
}

/** Only a plain numeric id is a Netflix episode id: nothing else gets a URL. */
export function PlayerEpisodesPopover({ catalog, onClose, availableAbovePx, seriesTitle }: PlayerEpisodesPopoverProps) {
  const playing = catalog.seasons.find((season) => season.episodes.some((episode) => episode.current));
  const [seasonId, setSeasonId] = useState(() => (playing ?? catalog.seasons[0])?.id ?? '');
  const season: NetflixSeasonItem | undefined = catalog.seasons.find((item) => item.id === seasonId) ?? catalog.seasons[0];

  // The catalog can arrive a beat after the panel opens (the game between the
  // graph and the mount): never leave the picker on a season that is gone.
  useEffect(() => {
    if (!catalog.seasons.some((item) => item.id === seasonId)) setSeasonId(catalog.seasons[0]?.id ?? '');
  }, [catalog, seasonId]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };

  const open = (id: string) => {
    const url = episodeWatchUrl(id);
    if (!url) return;
    onClose();
    // R4B.7: try Netflix's SPA route first so the document (and its video
    // element) survives. A full location.assign is a cold load that triggers
    // the autoplay-blocked layer and Cadmium's safeVideoElementPause.
    void navigateEpisodeThroughMainWorld(id).catch(() => {
      if (!(window.location.pathname ?? '').includes(id)) window.location.assign(url);
    });
  };

  return (
    <div
      data-kvl-episodes-popover=""
      data-kivara-hover-zone="true"
      role="dialog"
      aria-modal="false"
      aria-label={t('player.episodes')}
      onKeyDownCapture={onKeyDown}
      className="kvl-ui dark kvl-obsidian-popover kvl-pop-up-end absolute bottom-full right-0 mb-3 w-[min(392px,calc(100vw-32px))] flex flex-col rounded-2xl text-zinc-100 overflow-hidden z-40 pointer-events-auto"
      // The menu is as tall as its content, up to the room the player really
      // has above the tray. The old 380 px cap cut the list — eight episodes
      // need more — and the prototype has no cap at all (its list scrolls at
      // 296 px, which we keep).
      style={{ maxHeight: Math.min(600, Math.max(240, availableAbovePx || 360)) }}
    >
      <header className="shrink-0 border-b border-white/[0.08] px-4 pt-3.5 pb-2.5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <FilmSlate size={15} className="text-indigo-400 shrink-0" />
          <span className="kvl-control-text text-[13.5px] font-semibold text-white truncate">
            {/* `||`, not `??`: the extractor leaves a season title as an EMPTY
                string when the graph carries no label. */}
            {seriesTitle || season?.title || t('player.seasonN', { n: season?.number ?? 1 })}
          </span>
        </div>
        {catalog.seasons.length > 1 && (
          <div
            role="radiogroup"
            aria-label={t('player.seasons')}
            onKeyDown={(event) => onRadioKeyDown(event, catalog.seasons.map((item) => item.id), seasonId, setSeasonId)}
            className="kvl-popover-scroll flex items-center rounded-full bg-white/[0.05] ring-1 ring-inset ring-white/[0.08] p-0.5 shrink-0"
          >
            {catalog.seasons.map((item, index) => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={item.id === seasonId}
                tabIndex={radioTabIndex(item.id === seasonId, index, true)}
                onClick={() => setSeasonId(item.id)}
                className={`kvl-control-text h-6 px-2.5 rounded-full text-[11.5px] font-semibold whitespace-nowrap kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 ${
                  item.id === seasonId
                    ? 'bg-indigo-500/30 text-white ring-1 ring-inset ring-indigo-400/45'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {item.title || t('player.seasonN', { n: item.number })}
              </button>
            ))}
          </div>
        )}
      </header>

      {/* `kvl-scroll` is the prototype's ink; `kvl-popover-scroll` adds
          `overscroll-behavior: contain`, so a flick never chains to the page.
          `key={seasonId}` + `kvl-list-fade` is the prototype's own entrance:
          switching season fades the new list in instead of swapping instantly. */}
      <ul key={seasonId} className="kvl-list-fade kvl-popover-scroll kvl-scroll min-h-0 flex-auto max-h-[296px] overflow-y-auto p-2 space-y-1">
        {(season?.episodes ?? []).map((episode) => (
          <li key={episode.id}>
            <button
              type="button"
              onClick={() => open(episode.id)}
              aria-current={episode.current ? 'true' : undefined}
              className={`w-full text-left rounded-xl px-3 py-2.5 flex items-start gap-3 kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45 ${
                episode.current ? 'bg-indigo-500/[0.14] ring-1 ring-indigo-400/30' : 'hover:bg-white/[0.05]'
              }`}
            >
              {/* The prototype's roundel: number, or play when it is on. */}
              <span
                aria-hidden="true"
                className={`w-7.5 h-7.5 rounded-full shrink-0 flex items-center justify-center text-[12px] font-semibold tabular-nums mt-0.5 ${
                  episode.current ? 'bg-indigo-500 text-white' : 'bg-white/[0.06] text-zinc-400'
                }`}
              >
                {episode.current ? <Play size={12} fill="currentColor" /> : <span className="kvl-num">{episode.number}</span>}
              </span>
              <span className="flex-1 min-w-0">
                <span className="flex items-center justify-between gap-2">
                  <span className={`text-[13px] font-medium truncate ${episode.current ? 'text-white' : 'text-zinc-200'}`}>
                    {episode.title}
                  </span>
                  {episode.durationSec !== undefined && (
                    <span className="kvl-num text-[11px] text-zinc-400 shrink-0">
                      {t('player.durationMin', { m: Math.round(episode.durationSec / 60) })}
                    </span>
                  )}
                </span>
                {episode.synopsis && (
                  <span className="mt-0.5 block text-[11.5px] leading-snug text-zinc-400 line-clamp-2">
                    {episode.synopsis}
                  </span>
                )}
                {/* The prototype's own progress bar: only when the graph gave a
                    bookmark (`(ep.progress ?? 0) > 0`), with the indigo fill and
                    the «Reproduciendo» label on the episode being played. */}
                {(episode.progress ?? 0) > 0 && (
                  <span className="mt-2 flex items-center gap-2">
                    <span className="flex-1 h-1 rounded-full bg-white/[0.10] overflow-hidden">
                      <span
                        data-kvl-ep-progress=""
                        className={`block h-full rounded-full transition-[width] duration-300 ease-[var(--kvl-ease)] ${
                          episode.current ? 'bg-indigo-400' : 'bg-zinc-400'
                        }`}
                        style={{ width: `${episode.progress}%` }}
                      />
                    </span>
                    {episode.current && (
                      <span className="text-[10.5px] font-semibold text-indigo-300">
                        {t('player.nowPlaying')}
                      </span>
                    )}
                  </span>
                )}
                {/* The prototype marks the playing episode with the roundel
                    alone; a screen reader cannot see a glyph. */}
                {episode.current && <span className="sr-only">{t('player.currentEpisode')}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
