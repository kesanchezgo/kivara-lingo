/**
 * Prototype parity for two HOME-player details that had drifted from `.mock/`:
 *
 *  1. The end-of-cue band (`CueEndBanner`) is the prototype's indigo-edged
 *     `kvl-cinema-pill` at `text-[12px] font-semibold px-3.5 h-8` with a `w-2`
 *     dot and the `player.pausedEndHint` copy — not the older
 *     `bg-zinc-900/92 … text-[11px] h-7` pill with `rail.pausedEnd`.
 *
 *  2. The play/pause HUD pulse (`kvl-hud-pop`, 460 ms) on a stage click. It must
 *     ride the existing click-to-toggle gesture (the prototype's
 *     `handleStageClick`), re-fire on every alternation through `key={seq}`, and
 *     never dirty a clean capture.
 *
 * The prototype is the design authority; its exact copy is pinned here so CI
 * guards it without the (gitignored) `.mock/` tree.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StudyPausedPill } from '../../src/content/ui/App';
import { PlayerBar } from '../../src/content/ui/PlayerBar';
import { ALL_MESSAGES, t } from '../../src/shared/i18n';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const barProps = () => ({
  playing: false,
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
});

describe('end-of-cue band paints the prototype pill', () => {
  it('carries the mock tokens, the indigo edge and the w-2 dot', () => {
    render(<StudyPausedPill atCueEnd lookupPaused={false} peekActive={false} onResume={vi.fn()} />);
    const band = screen.getByRole('button', { name: t('player.pausedEndHint') });
    const cls = band.className;
    for (const token of [
      'kvl-cinema-pill', 'kvl-pop-down-center', 'kvl-press',
      '!border-indigo-400/40', 'text-[12px]', 'font-semibold', 'px-3.5', 'h-8',
      'rounded-full', 'hover:bg-white/[0.08]',
    ]) {
      expect(cls, `mock token missing: ${token}`).toContain(token);
    }
    // The old drifted surface must be gone.
    for (const stale of ['bg-zinc-900/92', 'text-[11px]', 'h-7', 'ring-white/10', 'transition-colors']) {
      expect(cls, `stale token still present: ${stale}`).not.toContain(stale);
    }
    expect(band.querySelector('span')?.className).toBe('w-2 h-2 rounded-full bg-indigo-400');
    expect(band.hasAttribute('data-chrome')).toBe(true);
  });

  it('uses the prototype copy, with no dead rail.pausedEnd key left behind', () => {
    expect(t('player.pausedEndHint')).toBe('Fin de frase · clic para continuar · Alt+R repite');
    expect(ALL_MESSAGES.en['player.pausedEndHint']).toBe('End of cue · click to continue · Alt+R repeats');
    expect('rail.pausedEnd' in ALL_MESSAGES.es, 'rail.pausedEnd must not survive in ES').toBe(false);
    expect('rail.pausedEnd' in ALL_MESSAGES.en, 'rail.pausedEnd must not survive in EN').toBe(false);
  });

  it('still resumes on click', () => {
    const onResume = vi.fn();
    render(<StudyPausedPill atCueEnd lookupPaused={false} peekActive={false} onResume={onResume} />);
    fireEvent.click(screen.getByRole('button', { name: t('player.pausedEndHint') }));
    expect(onResume).toHaveBeenCalledTimes(1);
  });
});

/** The prototype's HUD container + pulse, as one selector. */
const hud = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-kvl-hud]');

describe('play/pause HUD pulse rides the stage-click gesture', () => {
  it('appears on the stage click with the mock container and re-fires via key', () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    const props = barProps();
    const { container, rerender } = render(<PlayerBar {...props} video={video} />);
    expect(hud(container), 'no pulse before the gesture').toBeNull();

    // First click: `playing=false` → next is playing → kind 'play'.
    act(() => { fireEvent.click(video); });
    act(() => { vi.advanceTimersByTime(220); });
    const first = hud(container);
    expect(first, 'the pulse appears after the single-click guard').not.toBeNull();
    expect(first!.getAttribute('data-kvl-hud')).toBe('play');
    expect(first!.className, 'centred full-stage layer').toContain('absolute inset-0 z-30 flex items-center justify-center');
    expect(first!.className).toContain('pointer-events-none');
    expect(first!.getAttribute('aria-hidden')).toBe('true');
    const pulse = first!.querySelector<HTMLElement>('.kvl-hud-pop')!;
    expect(pulse.className).toContain('w-16 h-16');
    expect(pulse.className).toContain('rounded-full');
    expect(pulse.className).toContain('ring-1 ring-white/[0.14]');
    expect(pulse.className).not.toContain('backdrop-blur');
    expect(pulse.className).not.toContain('transition-all');

    // App flips playback, then a second click: kind flips to 'pause' AND the
    // keyed node is re-mounted.
    rerender(<PlayerBar {...props} playing video={video} />);
    act(() => { fireEvent.click(video); });
    act(() => { vi.advanceTimersByTime(220); });
    const second = hud(container);
    expect(second!.getAttribute('data-kvl-hud')).toBe('pause');
    expect(second, 'key={seq} re-mounts the node so the animation re-fires').not.toBe(first);
  });

  it('no vuelve a alternar si el reproductor del SITIO ya lo hizo con ese clic', () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    // Estaba reproduciendo cuando el usuario pulsó…
    Object.defineProperty(video, 'paused', { value: false, configurable: true });
    const props = barProps();
    const { container } = render(<PlayerBar {...props} video={video} />);

    act(() => { fireEvent.pointerDown(video); });
    // …y el sitio lo pausa con ESE MISMO clic (medido en mapple: su `pause()`
    // llega en el clic, y nuestro volcado llega 220 ms después).
    Object.defineProperty(video, 'paused', { value: true, configurable: true });
    act(() => { fireEvent.click(video); });
    act(() => { vi.advanceTimersByTime(300); });

    expect(props.onTogglePlay, 'el clic ya lo atendió el sitio: pausa sin reanudar').not.toHaveBeenCalled();
    expect(hud(container), 'y sin pulso del HUD').toBeNull();
  });

  it('does not appear during a clean capture', () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    const { container } = render(<PlayerBar {...barProps()} capturing video={video} />);
    act(() => { fireEvent.click(video); });
    act(() => { vi.advanceTimersByTime(220); });
    expect(hud(container), 'a capture owns the frame').toBeNull();
  });

  it('a stage double click (fullscreen) never pulses and never toggles play', () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    const props = barProps();
    const { container } = render(<PlayerBar {...props} video={video} />);

    // The mock's two clicks coalesce: the second drops the pending toggle and
    // `dblclick` asks for fullscreen instead.
    act(() => { fireEvent.click(video); });
    act(() => { fireEvent.click(video); });
    act(() => { fireEvent.doubleClick(video); });
    act(() => { vi.advanceTimersByTime(400); });

    expect(hud(container), 'a fullscreen double click must not pulse').toBeNull();
    expect(props.onTogglePlay, 'the double click must not also flip playback').not.toHaveBeenCalled();
  });
});
