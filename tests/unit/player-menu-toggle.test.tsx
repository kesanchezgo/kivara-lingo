/**
 * The tray's three menus must TOGGLE — open with the trigger, close with the
 * SAME trigger — and close with Escape and with a genuine click outside, while
 * a click INSIDE the menu (or anywhere else in the tray) must never close it
 * behind the user's back.
 *
 * The owner's report: «cuando hago click en el botón de velocidad se abre, pero
 * luego cuando hago click estando abierto, no se cierra, se sigue abriendo».
 *
 * The load-bearing detail is the ORDER Chromium emits a real click in:
 *
 *     pointerdown → mousedown → pointerup → mouseup → click
 *
 * The tray's "click outside" guard listens on `pointerdown` (the tray must
 * yield before the press lands, the mock's own choice). `fireEvent.click`
 * alone dispatches ONLY `click`, so it can never reproduce this defect — the
 * helper below emits the whole sequence, exactly as a mouse does.
 *
 * Root cause (measured, see the git history of `PlayerBar.tsx`): the guard's
 * "inside our chrome" test exempted only `menuAnchorRef` — the tracks/episodes
 * cluster. The speed pill and its list live in the CENTRE capsule, outside it,
 * so a `pointerdown` on the open pill closed the menu and the following `click`
 * re-opened it (never closed). The prototype exempts the WHOLE tray
 * (`.mock/.../PlayerControls.tsx`: `barRef.current.contains(target)`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PlayerBar } from '../../src/content/ui/PlayerBar';
import { t } from '../../src/shared/i18n';

const listEpisodesThroughMainWorld = vi.fn();
const listAudioTracks = vi.fn();
const listSubtitleTracks = vi.fn();
const selectAudioTrackThroughMainWorld = vi.fn(async (_trackId?: string) => ({ applied: true }));
const selectSubtitleTrackByIdThroughMainWorld = vi.fn(async (_trackId?: string | null) => ({ applied: true }));

vi.mock('../../src/content/platform-adapters/netflix-main-bridge', () => ({
  syncNetflixManifestThroughMainWorld: vi.fn(async () => undefined),
  // Deferred on purpose: `vi.mock` is hoisted above the `vi.fn()` consts, so a
  // direct reference would throw before they are initialised.
  listEpisodesThroughMainWorld: (...args: unknown[]) => listEpisodesThroughMainWorld(...args),
  listAudioTracks: (...args: unknown[]) => listAudioTracks(...args),
  listSubtitleTracks: (...args: unknown[]) => listSubtitleTracks(...args),
  selectAudioTrackThroughMainWorld: (trackId: string) => selectAudioTrackThroughMainWorld(trackId),
  selectSubtitleTrackByIdThroughMainWorld: (trackId: string | null) => selectSubtitleTrackByIdThroughMainWorld(trackId),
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

beforeEach(() => {
  listEpisodesThroughMainWorld.mockResolvedValue(CATALOG);
  listAudioTracks.mockResolvedValue({ tracks: [{ trackId: 'A:1', bcp47: 'es', displayName: 'Español', isNative: true }], current: null });
  listSubtitleTracks.mockResolvedValue({ tracks: [{ trackId: 'T:es', bcp47: 'es', displayName: 'Español', rawTrackType: 'SUBTITLES' }], current: null });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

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

/**
 * A REAL mouse click: the whole Chromium sequence, so a `pointerdown`-based
 * outside-click guard is exercised exactly as in the browser.
 */
function realClick(target: Element): void {
  fireEvent.pointerDown(target);
  fireEvent.mouseDown(target);
  fireEvent.pointerUp(target);
  fireEvent.mouseUp(target);
  fireEvent.click(target);
}

const speedPill = () => document.querySelector<HTMLButtonElement>('[data-kvl-speed-pill]')!;
const speedMenu = () => document.querySelector<HTMLElement>('[data-kvl-speed-popover]');
const tracksMenu = () => document.querySelector<HTMLElement>('[data-kvl-track-popover]');
const episodesMenu = () => document.querySelector<HTMLElement>('[data-kvl-episodes-popover]');

/* ── Speed ─────────────────────────────────────────────────────────────── */

describe('the speed menu toggles', () => {
  it('opens on the first press and CLOSES on the second (the owner’s bug)', async () => {
    render(<PlayerBar {...barProps()} />);
    const pill = speedPill();
    expect(pill.getAttribute('aria-expanded')).toBe('false');
    expect(speedMenu()).toBeNull();

    realClick(pill);
    await waitFor(() => expect(speedMenu()).not.toBeNull());
    expect(pill.getAttribute('aria-expanded'), 'the first press opens it').toBe('true');

    realClick(pill);
    expect(speedMenu(), 'the SECOND press on the same pill must close it').toBeNull();
    expect(pill.getAttribute('aria-expanded'), 'and the trigger reports it').toBe('false');
  });

  it('applies a rate from the list and closes (the row click must land)', async () => {
    const onSpeed = vi.fn();
    render(<PlayerBar {...barProps()} onSpeed={onSpeed} />);
    realClick(speedPill());
    await waitFor(() => expect(speedMenu()).not.toBeNull());

    const row = within(speedMenu()!).getByRole('radio', { name: /0\.5×/ });
    realClick(row);
    // The pointerdown on the row must NOT unmount it before its click lands.
    expect(onSpeed, 'the chosen rate reached the player').toHaveBeenCalledWith(0.5);
    expect(speedMenu(), 'choosing closes the list').toBeNull();
  });

  it('a press on another control outside the menu closes it', async () => {
    render(<PlayerBar {...barProps()} />);
    realClick(speedPill());
    await waitFor(() => expect(speedMenu()).not.toBeNull());
    // The play button is outside the open menu: pressing it dismisses the
    // menu and toggles playback, as in any standard media player.
    realClick(screen.getByRole('button', { name: t('player.pause') }));
    expect(speedMenu(), 'the menu closed on the outside press').toBeNull();
  });

  it('a press inside the menu body (not on a row) does not close it', async () => {
    render(<PlayerBar {...barProps()} />);
    realClick(speedPill());
    await waitFor(() => expect(speedMenu()).not.toBeNull());
    const header = speedMenu()!.firstElementChild as HTMLElement;
    realClick(header);
    expect(speedMenu(), 'the header is inside the menu').not.toBeNull();
  });

  it('closes with a genuine click outside', async () => {
    render(<PlayerBar {...barProps()} />);
    realClick(speedPill());
    await waitFor(() => expect(speedMenu()).not.toBeNull());
    realClick(document.body);
    expect(speedMenu()).toBeNull();
  });

  it('closes with Escape', async () => {
    render(<PlayerBar {...barProps()} />);
    realClick(speedPill());
    await waitFor(() => expect(speedMenu()).not.toBeNull());
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }); });
    expect(speedMenu()).toBeNull();
    expect(speedPill().getAttribute('aria-expanded')).toBe('false');
  });
});

/* ── Tracks / Subtitles ────────────────────────────────────────────────── */

describe('the tracks menu toggles', () => {
  const ccButton = () => screen.getByRole('button', { name: t('player.netflixSubtitles') });

  it('opens and closes on the same button', async () => {
    render(<PlayerBar {...barProps()} />);
    realClick(ccButton());
    await waitFor(() => expect(tracksMenu()).not.toBeNull());
    expect(ccButton().getAttribute('aria-expanded')).toBe('true');

    realClick(ccButton());
    expect(tracksMenu(), 'the second press closes it').toBeNull();
    expect(ccButton().getAttribute('aria-expanded')).toBe('false');
  });

  it('a press on its own row does not close it / a press outside does', async () => {
    render(<PlayerBar {...barProps()} />);
    realClick(ccButton());
    await waitFor(() => expect(tracksMenu()).not.toBeNull());
    const audio = screen.getByRole('radiogroup', { name: t('player.audio') });
    realClick(within(audio).getByRole('radio', { name: /Español/ }));
    expect(tracksMenu(), 'a row press stays inside the menu').not.toBeNull();
    realClick(document.body);
    expect(tracksMenu(), 'a page press closes it').toBeNull();
  });

  it('closes with Escape', async () => {
    render(<PlayerBar {...barProps()} />);
    realClick(ccButton());
    await waitFor(() => expect(tracksMenu()).not.toBeNull());
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }); });
    expect(tracksMenu()).toBeNull();
  });
});

/* ── Episodes ──────────────────────────────────────────────────────────── */

describe('the episodes menu toggles', () => {
  const episodesButton = () => screen.getByRole('button', { name: t('player.episodes') });

  it('opens and closes on the same button', async () => {
    render(<PlayerBar {...barProps()} isSeries />);
    realClick(episodesButton());
    await waitFor(() => expect(episodesMenu()).not.toBeNull());
    expect(episodesButton().getAttribute('aria-expanded')).toBe('true');

    realClick(episodesButton());
    expect(episodesMenu(), 'the second press closes it').toBeNull();
    expect(episodesButton().getAttribute('aria-expanded')).toBe('false');
  });

  it('closes when another tray control is pressed', async () => {
    render(<PlayerBar {...barProps()} isSeries />);
    realClick(episodesButton());
    await waitFor(() => expect(episodesMenu()).not.toBeNull());
    realClick(screen.getByRole('button', { name: t('player.pause') }));
    expect(episodesMenu()).toBeNull();
  });

  it('closes with Escape and with a click outside', async () => {
    render(<PlayerBar {...barProps()} isSeries />);
    realClick(episodesButton());
    await waitFor(() => expect(episodesMenu()).not.toBeNull());
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }); });
    expect(episodesMenu()).toBeNull();

    realClick(episodesButton());
    await waitFor(() => expect(episodesMenu()).not.toBeNull());
    realClick(document.body);
    expect(episodesMenu()).toBeNull();
  });
});

/* ── Only one menu at a time, across all three zones ───────────────────── */

describe('the three menus are mutually exclusive', () => {
  it('opening another menu swaps it instead of stacking', async () => {
    render(<PlayerBar {...barProps()} isSeries />);
    realClick(speedPill());
    await waitFor(() => expect(speedMenu()).not.toBeNull());

    realClick(screen.getByRole('button', { name: t('player.netflixSubtitles') }));
    await waitFor(() => expect(tracksMenu()).not.toBeNull());
    expect(speedMenu(), 'the speed menu yielded').toBeNull();
  });
});

describe('R4B.7e platform menu & auto-hide', () => {
  it('a pointerdown inside [data-kvl-platform-menu] does not close it; another bar control does', async () => {
    render(<PlayerBar {...barProps()} platform="mapple" />);
    const trigger = document.querySelector<HTMLElement>('[data-kvl-platform-menu-trigger]');
    expect(trigger, 'mapple has a platform mirror trigger').not.toBeNull();
    realClick(trigger!);
    await waitFor(() => expect(document.querySelector('[data-kvl-platform-menu]')).not.toBeNull());
    const menu = document.querySelector<HTMLElement>('[data-kvl-platform-menu]')!;
    const inner = document.createElement('button');
    inner.textContent = 'Opción del menú';
    menu.appendChild(inner);
    fireEvent.pointerDown(inner);
    expect(document.querySelector('[data-kvl-platform-menu]'), 'menu stayed open on inner press').not.toBeNull();
    realClick(screen.getByRole('button', { name: t('player.pause') }));
    expect(document.querySelector('[data-kvl-platform-menu]'), 'another bar control closed the menu').toBeNull();
  });

  it('re-arms auto-hide after a menu closes while playing, without moving the pointer', () => {
    vi.useFakeTimers();
    try {
      render(<PlayerBar {...barProps()} playing />);
      realClick(speedPill());
      expect(speedMenu()).not.toBeNull();
      realClick(screen.getByRole('button', { name: t('player.pause') }));
      expect(speedMenu()).toBeNull();
      act(() => { vi.advanceTimersByTime(3_100); });
      expect(
        document.querySelector('[data-kvl-player-row]')?.parentElement?.className,
        'bar returned to its hidden opacity after HIDE_AFTER_MS',
      ).toContain('opacity-0');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('R4B.7i stage click dismisses menu without toggling playback', () => {
  it('first click on the video only closes the menu; the next click toggles play', async () => {
    const video = document.createElement('video');
    document.body.appendChild(video);
    const siteToggle = vi.fn();
    video.addEventListener('click', siteToggle);
    const props = { ...barProps(), video };
    render(<PlayerBar {...props} />);
    realClick(speedPill());
    await waitFor(() => expect(speedMenu()).not.toBeNull());

    // First click on the video: dismisses the menu and consumes the gesture.
    fireEvent.pointerDown(video);
    fireEvent.click(video);
    expect(speedMenu(), 'menu closed').toBeNull();
    expect(props.onTogglePlay, 'no play toggle on the dismiss click').not.toHaveBeenCalled();

    // Give the 220 ms double-click guard time to expire, then a real click.
    await new Promise((r) => setTimeout(r, 260));
    fireEvent.pointerDown(video);
    fireEvent.click(video);
    await waitFor(() => expect(props.onTogglePlay).toHaveBeenCalledTimes(1));
    expect(siteToggle).toHaveBeenCalled();
  });
});
