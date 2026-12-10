/**
 * PR #179 — the episode catalog from the player API, not Falcor.
 *
 * The owner's live /watch/80077375 page carried a `falcorCache` with NO
 * `videos`/`seasons` branch (only `profilesList`, `profiles`, `avatars`,
 * `socialLinks`, `sessionContext`) — the old walk answered `null` and the
 * Episodes button had nothing to open. The very same metadata is served by the
 * player API the MAIN world already talks to:
 * `playerApp.getAPI().getVideoMetadataByVideoId(currentId)`, whose
 * `_video._video` is the SHOW with a `seasons` array. These cases pin that
 * shape (copied from the live page) and the wrapper variant (`_seasons`).
 */
import { describe, expect, it } from 'vitest';
import { extractNetflixEpisodesCatalog } from '../../src/content/platform-adapters/netflix-episodes';

/** The live shape: `_video._video` is the show, with a flat `seasons` array. */
function showMetadata() {
  return {
    _video: {
      _video: {
        id: 80057281,
        type: 'show',
        currentEpisode: 80077375,
        seasons: [
          {
            id: 80077209,
            seq: 1,
            title: 'Stranger Things',
            year: 2016,
            episodes: [
              { id: 80077368, episodeId: 80077368, title: 'Chapter One', seq: 1, runtime: 2976, synopsis: 'Un pueblo, una desaparición.' },
              { id: 80077375, episodeId: 80077375, title: 'Chapter Eight', seq: 8, runtime: 3000 },
            ],
          },
          {
            id: 80117715,
            seq: 2,
            title: 'Stranger Things 2',
            year: 2017,
            episodes: [{ id: 80117716, episodeId: 80117716, title: 'Chapter One (S2)', seq: 1, runtime: 3000 }],
          },
        ],
      },
    },
  };
}

/** The player's own wrapper variant: `_seasons: [{ _season, _episodes }]`. */
function wrappedMetadata() {
  return {
    _video: {
      _video: { id: 700, type: 'show', currentEpisode: 702 },
    },
    _seasons: [
      {
        _season: { id: 9001, seq: 1, title: 'Temporada uno' },
        _episodes: [
          { _video: { id: 701, episodeId: 701, title: 'Uno', seq: 1, runtime: 2_820 } },
          { _video: { id: 702, episodeId: 702, title: 'Dos', seq: 2, runtime: 2_940 } },
        ],
      },
    ],
  };
}

function winWithApi(getVideoMetadataByVideoId: (id: string) => unknown) {
  return {
    netflix: {
      appContext: { state: { playerApp: { getAPI: () => ({ getVideoMetadataByVideoId }) } } },
      // The dead source, present but empty — exactly the live page.
      falcorCache: { profilesList: {}, profiles: {}, avatars: {}, socialLinks: {}, sessionContext: {} },
    },
  };
}

describe('PR #179 · the player-API episodes source', () => {
  it('reads the show seasons and marks the episode on screen', () => {
    const catalog = extractNetflixEpisodesCatalog(winWithApi(() => showMetadata()), '80077375');
    expect(catalog).not.toBeNull();
    expect(catalog!.currentVideoId).toBe('80077375');
    expect(catalog!.seasons.map((season) => season.number)).toEqual([1, 2]);
    // The season label is localised by the UI (the prototype's "Temporada {n}").
    expect(catalog!.seasons[0].title).toBe('');
    expect(catalog!.seasons[0].episodes.map((episode) => episode.number)).toEqual([1, 8]);
    expect(catalog!.seasons[0].episodes.map((episode) => episode.title)).toEqual(['Chapter One', 'Chapter Eight']);
    const playing = catalog!.seasons.flatMap((season) => season.episodes).filter((episode) => episode.current);
    expect(playing).toHaveLength(1);
    expect(playing[0].id).toBe('80077375');
    // Seconds, not milliseconds, and the synopsis rides along.
    expect(catalog!.seasons[0].episodes[0].durationSec).toBe(2976);
    expect(catalog!.seasons[0].episodes[0].synopsis).toContain('desaparición');
  });

  it('reads the player wrapper shape (_season / _episodes) too', () => {
    const catalog = extractNetflixEpisodesCatalog(winWithApi(() => wrappedMetadata()), '702');
    expect(catalog!.seasons[0].episodes.map((episode) => episode.title)).toEqual(['Uno', 'Dos']);
    expect(catalog!.seasons[0].episodes[1].current).toBe(true);
  });

  it('answers null for a film, a throwing API and a missing one', () => {
    const movie = { _video: { _video: { id: 1, type: 'movie' } } };
    expect(extractNetflixEpisodesCatalog(winWithApi(() => movie), '1')).toBeNull();
    expect(extractNetflixEpisodesCatalog(winWithApi(() => { throw new Error('boom'); }), '1')).toBeNull();
    // No appContext at all: the legacy Falcor walk still has its chance.
    expect(extractNetflixEpisodesCatalog({ netflix: { falcorCache: { videos: {} } } }, '1')).toBeNull();
  });
});
