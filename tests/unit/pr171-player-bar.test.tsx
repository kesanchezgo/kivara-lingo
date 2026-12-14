/**
 * PR #171 · 3 — the modern PlayerBar: floating tray, three zones, a real seek
 * bar, Kivara volume, ±10 s, hours and fullscreen.
 *
 * Every contract the earlier PRs pinned is preserved on purpose: the hidden
 * `role="slider"` volume input (`fireEvent.change`), the measured height the
 * caption lifts by, the auto-hide and the native-popup yield.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { OWNED_BAR_BOTTOM_OFFSET_PX, PlayerBar } from '../../src/content/ui/PlayerBar';
import { t } from '../../src/shared/i18n';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const barProps = () => ({
  playing: true,
  duration: 3_725_000, // 1:02:05 — over an hour, so the format has to fold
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
  // La plataforma decide el contenedor (y el respaldo) de la pantalla completa.
  platform: 'netflix' as const,
});

const byLabel = (label: string) => screen.getByRole('button', { name: label });

describe('PR #171 · the cinematic band', () => {
  it('is the prototype band: edge to edge, gradient, flush with the bottom', () => {
    const { container } = render(<PlayerBar {...barProps()} />);
    const bar = container.querySelector<HTMLElement>('[data-kvl-player-bar]')!;
    expect(bar.className).toContain('inset-x-0');
    expect(bar.className).toContain('bottom-0');
    // PR #173: backdrop-filter over a Widevine <video> forces GPU readbacks
    // that end in TDR on Windows — the tray is a clean translucent panel.
    expect(bar.className).not.toContain('backdrop-blur');
    // The prototype's surface: its own cinematic fade, in a layer of its own so
    // the box App measures stays the controls (PR #202's requirement).
    expect(bar.querySelector<HTMLElement>('[aria-hidden="true"]')?.getAttribute('style')).toContain('rgba(3,3,6');
    // The band sits flush with the frame's bottom edge, so the caption lift adds
    // nothing on top of the bar's own height. The constant is exported so App
    // and the tests share one number.
    expect(OWNED_BAR_BOTTOM_OFFSET_PX).toBe(0);
  });

  it('lays the controls out in the three balanced zones', () => {
    const { container } = render(<PlayerBar {...barProps()} />);
    const row = container.querySelector<HTMLElement>('[data-kvl-player-row]')!;
    expect(row.className, 'the three-zone grid').toContain('grid-cols-[1fr_auto_1fr]');
    const capsule = container.querySelector<HTMLElement>('[data-kvl-study-capsule]');
    expect(capsule, 'the study capsule is its own landmark').not.toBeNull();
    // The capsule holds the study controls: prev/replay/next, both chips and the
    // prototype's speed pill (the ladder itself lives in its popover).
    expect(capsule!.querySelector('[data-kvl-speed-pill]')).not.toBeNull();
    expect(capsule!.querySelector('[data-kvl-speed-popover]'), 'closed to begin with').toBeNull();
    expect(capsule!.textContent).toContain(t('rail.autoPauseShort'));
    expect(capsule!.textContent).toContain(t('rail.loop'));
  });
});

describe('PR #171 · ±10 s through the platform, never the element', () => {
  it('seeks back and forward ten seconds with the adapter seek', () => {
    const onSeek = vi.fn();
    const video = document.createElement('video');
    let wroteTime = 0;
    Object.defineProperty(video, 'currentTime', {
      get: () => 0,
      set: (value: number) => { wroteTime += 1; void value; },
      configurable: true,
    });
    render(<PlayerBar {...barProps()} video={video} onSeek={onSeek} />);

    fireEvent.click(byLabel(t('player.forward10')));
    expect(onSeek, 'forward ten seconds through the controller').toHaveBeenCalledWith(10_000);
    fireEvent.click(byLabel(t('player.back10')));
    expect(onSeek, 'and back, clamped at zero').toHaveBeenCalledWith(0);
    expect(wroteTime, 'the element is never written directly').toBe(0);
  });
});

describe('PR #171 · the seek bar', () => {
  it('shows a real buffer fill behind the head', () => {
    const { container } = render(<PlayerBar {...barProps()} />);
    const bar = container.querySelector<HTMLElement>('[data-kvl-player-bar]')!;
    const track = bar.querySelector<HTMLElement>('[role="slider"][aria-label="' + t('player.seek') + '"]')!;
    // The slider IS the prototype's `group/seek` row (20 px of hit area); the
    // rail inside it is the prototype's own: 3 px at rest, 5 px on hover.
    const rail = track.firstElementChild as HTMLElement;
    expect(rail.className).toContain('h-[3px]');
    expect(rail.className).toContain('group-hover/seek:h-[5px]');
    expect(track.className, 'the hit row is 20 px tall').toContain('h-5');
    expect(rail.querySelector('[data-kvl-seek-buffer]'), 'the buffered fill exists').not.toBeNull();
    expect(rail.querySelector('[data-kvl-seek-progress]'), 'and the progress fill').not.toBeNull();
  });

  it('reads hours in the total reading, with the elapsed one beside it', () => {
    render(<PlayerBar {...barProps()} />);
    const elapsed = document.querySelector('[data-kvl-time="elapsed"]')!;
    const total = document.querySelector('[data-kvl-time="total"]')!;
    expect(elapsed.textContent, 'the playhead starts at zero').toBe('0:00');
    expect(total.textContent, 'hours fold, minutes do not').toContain('1:02:05');
    // WCAG 2.5.3: each reading names what it shows, so dictation can address it.
    expect(elapsed.getAttribute('aria-label')).toBe(t('player.elapsed'));
    // The name carries what the reading SHOWS (plus the number, for voice control).
    expect(total.getAttribute('aria-label')).toContain(t('player.total'));
  });
});

describe('PR #171 · the volume control', () => {
  it('is the prototype’s real range input, with its own wheel step', () => {
    render(<PlayerBar {...barProps()} />);
    // The #167/#168 contracts drive this exact node with fireEvent.change.
    const range = screen.getByRole('slider', { name: t('player.volume') }) as HTMLInputElement;
    expect(range.tagName).toBe('INPUT');
    // The prototype paints the platform's own range (`accent-white`), it does
    // not hide it behind a hand-painted track.
    expect(range.className).toContain('accent-white');
    expect(range.className).toContain('bg-white/25');
    expect(range.getAttribute('max'), 'the prototype counts in percent').toBe('100');

    // …and the wheel over the CONTROL steps it 5 %, clamped at both ends.
    const group = range.closest('[data-wheel-control]')!;
    expect(group, 'the control is marked for the bar wheel guard').not.toBeNull();
    // Starts full: one notch DOWN is 95 %, one notch UP is still the ceiling.
    fireEvent.wheel(group, { deltaY: 100 });
    expect((range as HTMLInputElement).value).toBe('95');
    for (let i = 0; i < 30; i += 1) fireEvent.wheel(group, { deltaY: -100 });
    expect((range as HTMLInputElement).value, 'clamped at 100').toBe('100');
    for (let i = 0; i < 40; i += 1) fireEvent.wheel(group, { deltaY: 100 });
    expect((range as HTMLInputElement).value, 'and at 0').toBe('0');
  });
});

describe('PR #171 · the tray publishes the native-popup state', () => {
  it('reports an open native popup, and clears it when it closes', async () => {
    const onPopupChange = vi.fn();
    render(<PlayerBar {...barProps()} onPopupChange={onPopupChange} />);
    expect(onPopupChange, 'nothing open yet').toHaveBeenLastCalledWith(false);

    // A native CC menu appears in the page: the tray yields, and the rest of
    // our chrome has to know (the top bar must not cover it, the skip pill has
    // no business over it).
    const cc = document.createElement('div');
    cc.setAttribute('data-uia', 'selector-audio-subtitle');
    document.body.appendChild(cc);
    await act(async () => { await Promise.resolve(); });
    await expect.poll(() => onPopupChange.mock.calls.at(-1)?.[0], { timeout: 3_000 }).toBe(true);

    cc.remove();
    await act(async () => { await Promise.resolve(); });
    await expect.poll(() => onPopupChange.mock.calls.at(-1)?.[0], { timeout: 3_000 }).toBe(false);
  });
});

describe('PR #171 · fullscreen happens in the gesture', () => {
  it('calls requestFullscreen synchronously and exits when already in fullscreen', () => {
    // The element the code will pick: `resolvePlayerRoot('netflix', video)`
    // resolves `.watch-video` first, so the stub goes on THAT node.
    const container = document.createElement('div');
    container.className = 'watch-video';
    const video = document.createElement('video');
    container.appendChild(video);
    document.body.appendChild(container);
    const requestFullscreen = vi.fn(() => Promise.resolve());
    (container as unknown as { requestFullscreen: unknown }).requestFullscreen = requestFullscreen;
    // The native fallback, which the sync path must not reach.
    const nativeButton = document.createElement('button');
    nativeButton.setAttribute('data-uia', 'control-fullscreen-toggle');
    const nativeClicked = vi.fn();
    nativeButton.addEventListener('click', nativeClicked);
    document.body.appendChild(nativeButton);

    render(<PlayerBar {...barProps()} video={video} />);
    fireEvent.click(screen.getByRole('button', { name: t('player.fullscreen') }));
    // Synchronous: asserted in the same tick as the click, while the native
    // fallback sits behind an 80 ms timer that has not fired.
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    expect(nativeClicked, 'the native button is not the first path').not.toHaveBeenCalled();

    const exitFullscreen = vi.fn(() => Promise.resolve());
    Object.defineProperty(document, 'fullscreenElement', { value: container, configurable: true });
    (document as unknown as { exitFullscreen: unknown }).exitFullscreen = exitFullscreen;
    fireEvent.click(screen.getByRole('button', { name: t('player.fullscreen') }));
    expect(exitFullscreen, 'the exit path is the browser one').toHaveBeenCalled();
  });
});

/**
 * The clock's own typography, and the two ways it used to break.
 *
 * A reading of `1:00:00` splits into two IDENTICAL `00` groups, and keying them
 * by their text collided in React; and the prototype knocks back only its
 * `prefix` (the `−` of «time left»), never the leading digits — dimming those
 * faded the minutes of `12:34`.
 */
describe('PR #171 · the clock (TimeCode)', () => {
  const dimmed = (root: Element) => [...root.querySelectorAll('span')]
    .filter((span) => span.className.includes('opacity-75'));

  it('renders two identical groups without a key collision', () => {
    const errors: unknown[][] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); });
    try {
      render(<PlayerBar {...barProps()} duration={3_600_000} />);
      const total = document.querySelector('[data-kvl-time="total"]')!;
      expect(total.textContent).toBe('1:00:00');
      expect(errors.map(String).join(' '), 'React complained about keys').not.toMatch(/same key|unique "key"/);
    } finally {
      spy.mockRestore();
    }
  });

  it('dims the sign, never the digits', () => {
    render(<PlayerBar {...barProps()} />);
    const total = document.querySelector('[data-kvl-time="total"]')!;
    // At rest the reading is plain digits: nothing is knocked back except the
    // colon (0.45) — `1:02:05` keeps its `1` and its `02` at full strength.
    expect(dimmed(total), 'no dimmed digit group at rest').toHaveLength(0);
    expect(total.textContent).toContain(':');

    // Clicking it flips to «time left»: now the `−` is the only dimmed part.
    fireEvent.click(total);
    const left = document.querySelector('[data-kvl-time="total"]')!;
    expect(left.textContent).toBe('−1:02:05');
    const dim = dimmed(left);
    expect(dim, 'exactly the sign is dimmed').toHaveLength(1);
    expect(dim[0].textContent).toBe('−');
  });
});
