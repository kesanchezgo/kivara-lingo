/**
 * The listen-first witness chip.
 *
 * Listen-first blurs the caption and the current/upcoming transcript lines
 * while the video plays. With the pointer at rest the whole player chrome
 * auto-hides, and a hidden caption with no visible chrome reads as a broken
 * player. The witness is a TEXT chip on the top line that survives the
 * auto-hide, says which mode is hiding the line, and turns it off in one
 * click. It must stand down in Reading, in a clean capture, under a native
 * popup and when the panel is the only surface.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PlayerTopBar } from '../../src/content/ui/PlayerTopBar';
import { t } from '../../src/shared/i18n';
import { useKivaraStore } from '../../src/shared/use-kivara-store';

const barProps = () => ({ title: 'Stranger Things', expandedMWEs: new Set<string>(), onRejoinAll: vi.fn() });

const turnOffTitle = () => t('player.modeTurnOffTitle', { mode: t('player.modeListenChip') });

function setStudy(patch: { listenFirst: boolean }) {
  const current = useKivaraStore.getState().study;
  act(() => { useKivaraStore.setState({ study: { ...current, ...patch } }); });
}

afterEach(() => {
  cleanup();
  act(() => {
    useKivaraStore.setState({
      mode: 'learning',
      panelOpen: false,
      study: { ...useKivaraStore.getState().study, listenFirst: false },
    });
  });
});

describe('listen-first witness chip', () => {
  it('appears only while listen-first is on', () => {
    const first = render(<PlayerTopBar visible={false} {...barProps()} />);
    expect(screen.queryByRole('button', { name: turnOffTitle() }), 'off: no witness').toBeNull();
    first.unmount();

    setStudy({ listenFirst: true });
    render(<PlayerTopBar visible={false} {...barProps()} />);
    expect(screen.getByRole('button', { name: turnOffTitle() }), 'on: the witness is there').not.toBeNull();
  });

  it('stays on the top line with the rest of the chrome auto-hidden', () => {
    setStudy({ listenFirst: true });
    const { container } = render(<PlayerTopBar visible={false} {...barProps()} />);
    const bar = container.querySelector<HTMLElement>('[data-kvl-player-top]')!;
    const chip = container.querySelector<HTMLElement>('[data-kvl-listen-witness]')!;
    expect(chip, 'the chip is rendered').not.toBeNull();
    expect(chip.textContent).toContain(t('player.modeListenChip'));
    expect(chip.className, 'clickable while the chrome rests').toContain('pointer-events-auto');
    expect(bar.className, 'the bar itself stays opaque for the witness').toContain('opacity-100');
    expect(bar.hasAttribute('data-kvl-top-hidden'), 'while the rest of the chrome reports hidden').toBe(true);
    // The row is the prototype's 54 px track; inside it, the back/title block is
    // the part that fades out — the chip is the exception.
    const row = bar.firstElementChild!;
    expect(row.className, 'the prototype row').toContain('h-[54px]');
    expect(row.firstElementChild?.className, 'the title block fades').toContain('opacity-0');
  });

  it('has button semantics and carries the turn-off title on title and aria', () => {
    setStudy({ listenFirst: true });
    render(<PlayerTopBar visible {...barProps()} />);
    const chip = screen.getByRole('button', { name: turnOffTitle() });
    expect(chip.getAttribute('type'), 'a real button').toBe('button');
    expect(chip.getAttribute('aria-pressed'), 'the mode it witnesses').toBe('true');
    expect(chip.getAttribute('title')).toBe(turnOffTitle());
    expect(chip.getAttribute('aria-label')).toBe(turnOffTitle());
  });

  it('turns the mode off with one click', () => {
    setStudy({ listenFirst: true });
    render(<PlayerTopBar visible {...barProps()} />);
    const chip = screen.getByRole('button', { name: turnOffTitle() });
    fireEvent.click(chip);
    expect(useKivaraStore.getState().study.listenFirst, 'the store flag is off').toBe(false);
    expect(screen.queryByRole('button', { name: turnOffTitle() }), 'and the witness is gone').toBeNull();
  });

  it('stands down in Reading and when the panel is the only surface', () => {
    setStudy({ listenFirst: true });
    act(() => { useKivaraStore.setState({ mode: 'reading' }); });
    const reading = render(<PlayerTopBar visible {...barProps()} />);
    expect(screen.queryByRole('button', { name: turnOffTitle() }), 'Reading: nothing to listen for').toBeNull();
    reading.unmount();

    act(() => { useKivaraStore.setState({ mode: 'learning' }); });
    const panelOnly = render(<PlayerTopBar visible panelOnly {...barProps()} />);
    expect(screen.queryByRole('button', { name: turnOffTitle() }), 'panel-only: no player chrome to witness').toBeNull();
    panelOnly.unmount();

    const capture = render(<PlayerTopBar visible={false} capturing {...barProps()} />);
    expect(screen.queryByRole('button', { name: turnOffTitle() }), 'a clean capture takes no chip').toBeNull();
    capture.unmount();

    const popup = render(<PlayerTopBar visible popupOpen {...barProps()} />);
    expect(screen.queryByRole('button', { name: turnOffTitle() }), 'a native popup owns the pointer').toBeNull();
  });
});
