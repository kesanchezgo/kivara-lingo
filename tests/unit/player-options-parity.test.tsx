/**
 * The rest of the tray's options, pinned against the prototype's own
 * behaviour (`.mock/src/app/components/player/PlayerControls.tsx`):
 *
 *   • the speed pill's WHEEL steps the ladder one notch per event (wheel up =
 *     faster, as the prototype documents) and never scrolls the page under it;
 *   • a single click on the video toggles play, a DOUBLE click asks fullscreen
 *     and does not also toggle play;
 *   • a press on the rail seeks (jumps/drags) without pausing;
 *   • the auto-pause and loop chips mirror their state and label themselves.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PlayerBar } from '../../src/content/ui/PlayerBar';
import { PLAYBACK_SPEEDS } from '../../src/content/platform-adapters/playback';
import { t } from '../../src/shared/i18n';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const barProps = (overrides: Partial<Parameters<typeof PlayerBar>[0]> = {}) => ({
  playing: true,
  duration: 60_000,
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
  ...overrides,
});

describe('the speed pill wheel', () => {
  const pill = () => document.querySelector<HTMLButtonElement>('[data-kvl-speed-pill]')!;

  it('steps ONE notch per event and wheel-up goes faster', () => {
    const onSpeed = vi.fn();
    render(<PlayerBar {...barProps({ speed: 1, onSpeed })} />);
    // Wheel UP once: 1× → the next rung (1.1×), a single step.
    fireEvent.wheel(pill(), { deltaY: -100 });
    expect(onSpeed).toHaveBeenLastCalledWith(1.1);
    // Wheel DOWN once: back one rung (0.9×), still one step.
    fireEvent.wheel(pill(), { deltaY: 100 });
    expect(onSpeed).toHaveBeenLastCalledWith(0.9);
    expect(onSpeed).toHaveBeenCalledTimes(2);
  });

  it('clamps at both ends of the ladder instead of wrapping', () => {
    const onSpeed = vi.fn();
    render(<PlayerBar {...barProps({ speed: 1.5, onSpeed })} />);
    fireEvent.wheel(pill(), { deltaY: -100 });
    expect(onSpeed, 'already at the top: no move').not.toHaveBeenCalled();
    expect(PLAYBACK_SPEEDS[PLAYBACK_SPEEDS.length - 1]).toBe(1.5);
  });

  it('cancels the page scroll under the wheel', () => {
    render(<PlayerBar {...barProps()} />);
    const event = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
    pill().dispatchEvent(event);
    expect(event.defaultPrevented, 'the page must not scroll while stepping the rate').toBe(true);
  });
});

describe('the stage: click toggles play, double click is fullscreen', () => {
  const stage = () => {
    const container = document.createElement('div');
    container.className = 'watch-video';
    const video = document.createElement('video');
    container.appendChild(video);
    document.body.appendChild(container);
    const requestFullscreen = vi.fn(() => Promise.resolve());
    (container as unknown as { requestFullscreen: () => Promise<void> }).requestFullscreen = requestFullscreen;
    return { container, video, requestFullscreen };
  };

  it('a single click toggles play after the double-click guard', () => {
    vi.useFakeTimers();
    const onTogglePlay = vi.fn();
    const { video } = stage();
    render(<PlayerBar {...barProps({ video, onTogglePlay })} />);
    fireEvent.click(video);
    expect(onTogglePlay, 'not yet — the guard holds one beat').not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(230); });
    expect(onTogglePlay).toHaveBeenCalledTimes(1);
  });

  it('a double click asks fullscreen without also toggling play', () => {
    vi.useFakeTimers();
    const onTogglePlay = vi.fn();
    const { video, requestFullscreen } = stage();
    render(<PlayerBar {...barProps({ video, onTogglePlay })} />);
    fireEvent.click(video);
    fireEvent.click(video);
    fireEvent.dblClick(video);
    act(() => { vi.advanceTimersByTime(230); });
    expect(requestFullscreen, 'fullscreen happens in the gesture').toHaveBeenCalledTimes(1);
    expect(onTogglePlay, 'the two clicks of the gesture do not flip playback').not.toHaveBeenCalled();
  });
});

describe('the rail seeks without pausing', () => {
  it('a press on the rail commits a seek and never toggles play', () => {
    const onSeek = vi.fn();
    const onTogglePlay = vi.fn();
    const video = document.createElement('video');
    document.body.appendChild(video);
    const { container } = render(<PlayerBar {...barProps({ video, onSeek, onTogglePlay })} />);
    const hit = container.querySelector<HTMLElement>('[data-kvl-seek-hit]')!;
    fireEvent.mouseDown(hit, { clientX: 10 });
    fireEvent.mouseUp(window, { clientX: 10 });
    expect(onSeek, 'the press sought through the adapter').toHaveBeenCalled();
    // A click on the rail must not reach the stage: the rail owns its clicks.
    fireEvent.click(hit);
    expect(onTogglePlay, 'seeking is not play/pause').not.toHaveBeenCalled();
  });
});

describe('the auto-pause and loop chips mirror their state', () => {
  it('marks both chips pressed and shows their label', () => {
    render(<PlayerBar {...barProps({ autoPauseCue: true, loopCue: true })} />);
    const auto = screen.getByRole('button', { name: t('rail.autoPause') });
    expect(auto.getAttribute('aria-pressed')).toBe('true');
    expect(auto.textContent).toContain(t('rail.autoPauseShort'));

    const loop = screen.getByRole('button', { name: t('shortcut.loop') });
    expect(loop.getAttribute('aria-pressed')).toBe('true');
    expect(loop.textContent).toContain(t('rail.loop'));
  });

  it('a loop RANGE names its cues and clears instead of toggling', () => {
    const onClearLoopRange = vi.fn();
    const onToggleLoop = vi.fn();
    const timelineCues = [
      { start: 0, end: 1_000, text: 'a' },
      { start: 2_000, end: 3_000, text: 'b' },
      { start: 4_000, end: 5_000, text: 'c' },
    ];
    render(
      <PlayerBar
        {...barProps({ loopRangeMs: { start: 2_000, end: 4_500 }, timelineCues, onClearLoopRange, onToggleLoop })}
      />,
    );
    const loop = screen.getByRole('button', { name: t('rail.loopRange', { a: 2, b: 3 }) });
    expect(loop.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(loop);
    expect(onClearLoopRange, 'pressing a range clears it').toHaveBeenCalledTimes(1);
    expect(onToggleLoop, 'and does not toggle the single-line loop').not.toHaveBeenCalled();
  });
});
