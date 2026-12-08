/**
 * Lote 1.5 — the episode facts have TWO sources, and the localized short forms.
 *
 * `[data-uia="video-title"]` only exists while Netflix shows its controls; the
 * moment they auto-hide the heading is gone and `document.title` degrades to
 * "Netflix". The page's own Falcor catalog (the same graph its episode menu is
 * built from) still knows which season, which episode and what the episode is
 * called, so the adapter completes and caches `MediaInfo` from it.
 *
 * Short episode labels are the other half: Netflix and Prime write `T1:E1`
 * (Temporada) and `P1:E1` (Parte/Part) in their own menus, and those used to
 * parse as "no season/episode at all".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CATALOG = vi.hoisted(() => ({
  currentVideoId: '80000003',
  seasons: [
    {
      id: 'season-4',
      number: 4,
      title: 'Temporada 4',
      episodes: [
        { id: '80000003', number: 3, title: 'Chapter Three', current: true },
        { id: '80000004', number: 4, title: 'Chapter Four', current: false },
      ],
    },
  ],
}));

vi.mock('../../src/content/platform-adapters/netflix-main-bridge', async (original) => {
  const real = await original<typeof import('../../src/content/platform-adapters/netflix-main-bridge')>();
  return { ...real, listEpisodesThroughMainWorld: vi.fn(async () => CATALOG) };
});

import { createNetflixAdapter } from '../../src/content/platform-adapters/netflix';
import { parseEpisode } from '../../src/content/platform-adapters/media-info';

/** A watch page whose heading carries NO episode label — the hidden-controls case. */
function mountWatchPage(fields: { title: string; episode?: string }): void {
  document.body.innerHTML = [
    '<div class="watch-video">',
    '<video></video>',
    `<div class="video-title" data-uia="video-title"><h4>${fields.title}</h4>${
      fields.episode ? `<span>${fields.episode}</span>` : ''
    }</div>`,
    '</div>',
  ].join('');
}

beforeEach(() => {
  document.title = 'Watch Mindhunter | Netflix';
  mountWatchPage({ title: 'Mindhunter' });
});

afterEach(() => {
  document.body.innerHTML = '';
  document.title = '';
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('parseEpisode · localized short forms', () => {
  it('reads T1:E1 and T1 E1', () => {
    expect(parseEpisode('T1:E1')).toMatchObject({ season: 1, episode: 1 });
    expect(parseEpisode('T2 E10')).toMatchObject({ season: 2, episode: 10 });
    expect(parseEpisode('Temporada 3 - T3 E07')).toMatchObject({ season: 3, episode: 7 });
  });

  it('reads P1:E1 (Parte / Part)', () => {
    expect(parseEpisode('P1:E1')).toMatchObject({ season: 1, episode: 1 });
    expect(parseEpisode('Parte 2 · P2 E4')).toMatchObject({ season: 2, episode: 4 });
  });

  it('never reads a bare T1 / P2 as an episode', () => {
    expect(parseEpisode('T1')).toBeUndefined();
    expect(parseEpisode('P2 · 4K')).toBeUndefined();
  });
});

describe('the Falcor catalog completes MediaInfo', () => {
  it('fills season/episode while the title is still in the DOM', async () => {
    const adapter = createNetflixAdapter();
    try {
      adapter.getMediaInfo?.(); // asks the graph for the video
      await tick();
      // TWICE in a row: the pair must be idempotent (the odd/even read bug
      // rewrote it back to the series name on every other call).
      for (let read = 0; read < 2; read += 1) {
        expect(adapter.getMediaInfo?.()).toMatchObject({
          series: 'Mindhunter',
          title: 'Chapter Three',
          season: 4,
          episode: 3,
        });
      }
    } finally {
      adapter.destroy?.();
    }
  });

  it('keeps the series title once Netflix unmounts the heading', async () => {
    const adapter = createNetflixAdapter();
    try {
      adapter.getMediaInfo?.();
      await tick();
      // Controls auto-hide: heading gone, document title degrades.
      document.querySelector('[data-uia="video-title"]')?.remove();
      document.title = 'Netflix';

      // TWICE in a row: the pair must be idempotent (the odd/even read bug
      // rewrote it back to the series name on every other call).
      for (let read = 0; read < 2; read += 1) {
        expect(adapter.getMediaInfo?.()).toMatchObject({
          series: 'Mindhunter',
          title: 'Chapter Three',
          season: 4,
          episode: 3,
        });
      }
    } finally {
      adapter.destroy?.();
    }
  });

  it('still prefers the DOM label when the page shows one', async () => {
    mountWatchPage({ title: 'Mindhunter', episode: 'S01 E01' });
    const adapter = createNetflixAdapter();
    try {
      expect(adapter.getMediaInfo?.()).toMatchObject({ season: 1, episode: 1 });
    } finally {
      adapter.destroy?.();
    }
  });
});
