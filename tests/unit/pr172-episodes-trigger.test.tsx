/**
 * PR #172 — the episodes trigger waits for the graph instead of giving up.
 *
 * Netflix hydrates `falcorCache` after the tray mounts, so the first read can
 * legitimately come back empty. Pressing Episodios in that state used to hand
 * the user straight to Netflix's own drawer; it now re-reads the catalog once,
 * on the click, and only then falls back. The native fallback is the last
 * resort, not the first.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PlayerBar } from '../../src/content/ui/PlayerBar';
import { t } from '../../src/shared/i18n';
import { nativePopupOpen } from '../../src/content/ui/cleanup-css';

const listEpisodesThroughMainWorld = vi.fn();

vi.mock('../../src/content/platform-adapters/netflix-main-bridge', () => ({
  syncNetflixManifestThroughMainWorld: vi.fn(async () => undefined),
  listEpisodesThroughMainWorld: () => listEpisodesThroughMainWorld(),
  listAudioTracks: async () => ({ tracks: [], current: null }),
  listSubtitleTracks: async () => ({ tracks: [], current: null }),
  selectAudioTrackThroughMainWorld: async () => ({ applied: true }),
  selectSubtitleTrackByIdThroughMainWorld: async () => ({ applied: true }),
}));

const CATALOG = {
  currentVideoId: '80000002',
  seasons: [
    {
      id: '9001',
      number: 1,
      title: '',
      episodes: [
        { id: '80000001', number: 1, title: 'Chapter One', current: false },
        { id: '80000002', number: 2, title: 'Chapter Two', current: true },
      ],
    },
  ],
};

const barProps = () => ({
  playing: true,
  duration: 3_725_000,
  autoPauseCue: false,
  loopCue: false,
  speed: 1,
  railOpen: false,
  panelOpen: false,
  onTogglePlay: vi.fn(),
  onPrev: vi.fn(),
  onReplay: vi.fn(),
  onReplaySlow: vi.fn(),
  onNext: vi.fn(),
  onToggleAutoPause: vi.fn(),
  onToggleLoop: vi.fn(),
  onSpeed: vi.fn(),
  onToggleRail: vi.fn(),
  onTogglePanel: vi.fn(),
  onSeek: vi.fn(),
  onWakeNative: vi.fn(),
  // La barra decide sus controles por plataforma (tabla `player-controls`).
  platform: 'netflix' as const,
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  listEpisodesThroughMainWorld.mockReset();
  vi.restoreAllMocks();
});

describe('PR #172 · the episodes trigger and a late catalog', () => {
  it('reads the catalog on the click, and opens OUR menu instead of the native one', async () => {
    // The graph is not hydrated yet, but Netflix's own episodes control is on
    // screen: that is what makes our trigger exist in the first place. With no
    // mount-time read (PR #173), the click IS the first look at the graph.
    const native = document.createElement('button');
    native.setAttribute('data-uia', 'control-episodes');
    const nativeClicked = vi.fn();
    native.addEventListener('click', nativeClicked);
    document.body.appendChild(native);

    listEpisodesThroughMainWorld.mockResolvedValueOnce(CATALOG);

    render(<PlayerBar {...barProps()} />);
    expect(document.querySelector('[data-kvl-episodes-popover]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: t('player.episodes') }));
    // The click found the graph and opened OUR menu.
    await waitFor(() => expect(document.querySelector('[data-kvl-episodes-popover]')).not.toBeNull());
    expect(listEpisodesThroughMainWorld, 'one read, not a loop').toHaveBeenCalledTimes(1);
    expect(nativeClicked, 'the user never sees Netflix own drawer').not.toHaveBeenCalled();
    expect(screen.getByText('Chapter Two')).toBeTruthy();
    expect(nativePopupOpen(document), 'our menu is not a native popup').toBe(false);
  });

  it('falls back to the site menu only when the click read is empty too', async () => {
    const native = document.createElement('button');
    native.setAttribute('data-uia', 'control-episodes');
    const nativeClicked = vi.fn();
    native.addEventListener('click', nativeClicked);
    document.body.appendChild(native);

    listEpisodesThroughMainWorld.mockResolvedValue(null);

    render(<PlayerBar {...barProps()} />);
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByRole('button', { name: t('player.episodes') }));
    await waitFor(() => expect(nativeClicked).toHaveBeenCalled());
    expect(document.querySelector('[data-kvl-episodes-popover]'), 'nothing to list').toBeNull();
  });

  it('never reads the catalog on mount; ONE deferred look when the site has no episodes control', async () => {
    // PR #173: Netflix starts the video the moment the tray mounts — walking
    // the falcorCache on frame 0 is the boot stall PR #173 removes.
    vi.useFakeTimers();
    try {
      listEpisodesThroughMainWorld.mockResolvedValue(CATALOG);
      const page = render(<PlayerBar {...barProps()} />);
      await act(async () => { await Promise.resolve(); });
      expect(listEpisodesThroughMainWorld, 'nothing on frame 0').not.toHaveBeenCalled();

      // Without a native control the button cannot exist yet, so ONE look is
      // deferred past the video's start.
      await vi.advanceTimersByTimeAsync(2_600);
      expect(listEpisodesThroughMainWorld, 'one deferred look, not a loop').toHaveBeenCalledTimes(1);
      expect(document.querySelector('[data-kvl-episodes-popover]')).toBeNull();

      // Unmounting cancels whatever is pending: nothing reads after death.
      page.unmount();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(listEpisodesThroughMainWorld).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the deferred look never arms when the site already exposes its control', async () => {
    vi.useFakeTimers();
    try {
      listEpisodesThroughMainWorld.mockResolvedValue(CATALOG);
      // Present BEFORE the mount: `useNativeControl` reads it at init, so the
      // deferred fallback is not needed at all — the click and the hover read
      // the graph on demand instead.
      const native = document.createElement('button');
      native.setAttribute('data-uia', 'control-episodes');
      document.body.appendChild(native);
      const page = render(<PlayerBar {...barProps()} />);
      await act(async () => { await Promise.resolve(); });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(listEpisodesThroughMainWorld, 'the site answered first').not.toHaveBeenCalled();
      page.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
