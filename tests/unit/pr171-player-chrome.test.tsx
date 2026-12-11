/**
 * PR #171 · 2 + 4 — the top bar and the skip prompt, plus the one-implementation
 * rule for the badges (they live in exactly ONE place per platform).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PlayerTopBar } from '../../src/content/ui/PlayerTopBar';
import { PlayerSkipPrompt } from '../../src/content/ui/PlayerSkipPrompt';
import { StudyBadges } from '../../src/content/ui/StudyBadges';
import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';
import { t } from '../../src/shared/i18n';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import type { StudyBinding } from '../../src/content/ui/study';

const CUE = { id: 'c1', text: 'the quick fox jumps', start: 0, end: 3000, language: 'en' };

const study: StudyBinding = {
  statusOf: () => 'new',
  detailOf: () => ({ status: 'new' }) as never,
  setStatus: () => {},
  inAnki: () => false,
  userStatusOf: () => undefined,
};

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.useRealTimers();
  useKivaraStore.setState({ mode: 'learning', study: { ...useKivaraStore.getState().study, listenFirst: false } });
});


describe('PR #171 · the top bar', () => {
  it('carries the way back and the title, and leaves the badges to the overlay', () => {
    const { container } = render(
      <PlayerTopBar visible title="Stranger Things" subtitle="T1 E8 · Chapter Eight" />,
    );
    const bar = container.querySelector<HTMLElement>('[data-kvl-player-top]')!;
    expect(bar).not.toBeNull();
    const back = screen.getByRole('button', { name: t('player.back') });
    expect(back.getAttribute('data-kvl-top-back')).not.toBeNull();
    expect(bar.textContent).toContain('Stranger Things');
    expect(bar.textContent).toContain('T1 E8');
    // ONE implementation: the study badges render in the overlay's corner
    // group and the bar only PLACES them, so the tray is NOT duplicated here
    // (the duplicate is what this test now pins out).
    expect(screen.queryByRole('button', { name: t('listen.title') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('subs.modeLearning') })).toBeNull();
  });

  it('prints the prototype’s own title line: no separator of its own', () => {
    const { container } = render(
      <PlayerTopBar visible title="After Hours" subtitle="T1 E3 · Late Train to Waterloo" />,
    );
    const bar = container.querySelector<HTMLElement>('[data-kvl-player-top]')!;
    const title = bar.querySelector<HTMLElement>('.kvl-display')!;
    const line = title.parentElement!;
    // The prototype joins series and its `epSubtitle` with SPACE alone (its
    // `gap-2.5`): the detail string already carries its own `T1 E3 · …`, so an
    // extra separator printed «After Hours · T1 E3 · Late Train to Waterloo».
    expect(bar.textContent).toContain('After Hours');
    expect(line.querySelectorAll('span'), 'title + detail, nothing between').toHaveLength(2);
    expect(line.className, 'the title line stretches').toContain('flex-1');
    const detail = line.lastElementChild as HTMLElement;
    expect(detail.className).toContain('text-[13px]');
    expect(detail.className).toContain('text-white/65');
  });

  it('fades out with the tray and comes back with it', () => {
    const { container, rerender } = render(<PlayerTopBar visible={false} title="X" />);
    const bar = () => container.querySelector<HTMLElement>('[data-kvl-player-top]')!;
    expect(bar().className).toContain('opacity-0');
    expect(bar().hasAttribute('data-kvl-top-hidden')).toBe(true);
    rerender(<PlayerTopBar visible title="X" />);
    expect(bar().className).toContain('opacity-100');
    expect(bar().hasAttribute('data-kvl-top-hidden')).toBe(false);
  });

  it('clicks the site\'s own back control, falling back to history only if it did not navigate', () => {
    vi.useFakeTimers();
    const native = document.createElement('button');
    native.setAttribute('data-uia', 'control-nav-back');
    const nativeClicked = vi.fn();
    native.addEventListener('click', nativeClicked);
    document.body.appendChild(native);
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});

    render(<PlayerTopBar visible title="X" />);
    fireEvent.click(screen.getByRole('button', { name: t('player.back') }));
    expect(nativeClicked, 'the site control is the first path').toHaveBeenCalledTimes(1);
    // The URL did not move: 180 ms later we take over.
    act(() => { vi.advanceTimersByTime(200); });
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('drops the detail line without leaving a stray separator', () => {
    const { container } = render(<PlayerTopBar visible title={null} />);
    const bar = container.querySelector<HTMLElement>('[data-kvl-player-top]')!;
    expect(bar.textContent).not.toContain('·');
    expect(screen.queryByRole('button', { name: t('subs.modeLearning') })).toBeNull();
  });
});

  it('leaves no invisible chip swallowing clicks while a popup owns the pointer', () => {
    // The join chip is a mode chip: it must live under the SAME `interactive`
    // gate as reading/condense, or a `pointer-events-auto` button stays in the
    // DOM while the bar is invisible or a native popup has the pointer.
    const { container } = render(
      <PlayerTopBar visible popupOpen expandedMWEs={new Set(['get down'])} onRejoinAll={vi.fn()} />,
    );
    const bar = container.querySelector<HTMLElement>('[data-kvl-player-top]')!;
    expect(
      bar.querySelectorAll('.pointer-events-auto').length,
      'nothing interactive while the popup owns the pointer',
    ).toBe(0);
  });

describe('PR #171 · the top bar never blocks the picture', () => {
  const autoTakers = (bar: HTMLElement) => bar.querySelectorAll('.pointer-events-auto').length;

  it('keeps the empty middle band click-through when the bar is hidden', () => {
    const { container } = render(<PlayerTopBar visible={false} title="X" />);
    const bar = container.querySelector<HTMLElement>('[data-kvl-player-top]')!;
    // The root spans the whole top band: it must never take the pointer, or a
    // click on the picture up there lands on our invisible chrome.
    expect(bar.className).toContain('pointer-events-none');
    expect(bar.className, 'no focus loophole that re-enables the whole band').not.toContain('focus-within:pointer-events-auto');
    expect(autoTakers(bar), 'and no capsule takes clicks either').toBe(0);
  });

  it('goes strictly pointer-events-none while a native popup is open', () => {
    const { container } = render(<PlayerTopBar visible popupOpen title="X" />);
    const bar = container.querySelector<HTMLElement>('[data-kvl-player-top]')!;
    expect(bar.className).toContain('pointer-events-none');
    expect(autoTakers(bar), 'the native menu keeps the pointer').toBe(0);
    expect(bar.innerHTML, 'not even a focus loophole').not.toContain('focus-within:pointer-events-auto');
  });

  it('gives the pointer back when it is on screen and nothing else owns it', () => {
    const { container } = render(<PlayerTopBar visible title="X" />);
    const bar = container.querySelector<HTMLElement>('[data-kvl-player-top]')!;
    expect(autoTakers(bar), 'the capsules are clickable again').toBeGreaterThan(0);
  });

  it('hides the separator when there is no detail line, and draws the prototype band', () => {
    const { container } = render(<PlayerTopBar visible title="Only a title" />);
    const bar = container.querySelector<HTMLElement>('[data-kvl-player-top]')!;
    expect(bar.textContent).not.toContain('·');
    // The prototype's top chrome is a full-bleed band with its own top fade —
    // not the floating glass capsule of #171 — and the title rides it bare.
    expect(bar.className, 'edge to edge').toContain('inset-x-0');
    expect(bar.getAttribute('style'), 'the prototype gradient').toContain('rgba(4,4,7');
    expect(bar.querySelector('[data-kvl-top-back]'), 'the same back affordance').not.toBeNull();
    expect(bar.querySelector('[class*="bg-zinc-950/92"]'), 'no glass capsule').toBeNull();
    // The prototype's own 54 px row: the band's padding alone left the arrow and
    // the title flush against y = 0.
    const row = [...bar.querySelectorAll('div')].find((el) => el.className.includes('h-[54px]'));
    expect(row, 'the row keeps its air').toBeTruthy();
    expect(row!.className, 'and holds both zones').toContain('justify-between');
    // Without a title the row keeps only the back affordance.
    const bare = render(<PlayerTopBar visible title={null} />);
    expect(bare.container.querySelector('[data-kvl-top-back]'), 'still dismissible').not.toBeNull();
  });
});

describe('PR #171 · the skip prompt', () => {
  it('wakes the native row before clicking it, the way the tray does', () => {
    // The button lives in the chrome our sheet hides and Netflix DETACHES after
    // a few idle seconds: clicking a detached node does nothing.
    const player = document.createElement('div');
    player.className = 'watch-video';
    const video = document.createElement('video');
    player.appendChild(video);
    document.body.appendChild(player);
    const woke = vi.fn();
    player.addEventListener('mousemove', woke);
    player.addEventListener('pointermove', woke);
    const native = document.createElement('button');
    native.setAttribute('data-uia', 'player-skip-intro');
    native.textContent = 'Saltar intro';
    document.body.appendChild(native);

    const { container } = render(<PlayerSkipPrompt visible />);
    fireEvent.click(container.querySelector<HTMLElement>('[data-kvl-skip-prompt]')!);
    expect(woke, 'the native row is woken first').toHaveBeenCalled();
  });

  it('appears for a native contextual button and forwards the click to it', () => {
    const native = document.createElement('button');
    native.setAttribute('data-uia', 'player-skip-intro');
    native.textContent = 'Saltar intro';
    const nativeClicked = vi.fn();
    native.addEventListener('click', nativeClicked);
    document.body.appendChild(native);

    const { container } = render(<PlayerSkipPrompt visible />);
    const pill = container.querySelector<HTMLElement>('[data-kvl-skip-prompt]');
    expect(pill, 'the pill replaces the hidden native button').not.toBeNull();
    expect(pill!.textContent).toContain('Saltar intro');
    fireEvent.click(pill!);
    expect(nativeClicked).toHaveBeenCalledTimes(1);
  });

  it('stays on screen with the tray at rest, low, and steps aside for a capture or a popup', async () => {
    const native = document.createElement('button');
    native.setAttribute('data-uia', 'player-skip-intro');
    native.textContent = 'Saltar intro';
    document.body.appendChild(native);
    const { container, rerender } = render(<PlayerSkipPrompt visible={false} />);
    const pill = () => container.querySelector<HTMLElement>('[data-kvl-skip-prompt]');
    const holder = () => container.querySelector<HTMLElement>('[data-kvl-skip-prompt]')?.parentElement ?? null;
    // The intro plays with the pointer RESTING: the tray is hidden and the pill
    // must still be there, sitting low.
    expect(pill(), 'visible with the tray at rest').not.toBeNull();
    // The prototype's own lift rule, as classes: low at rest, high while the
    // tray is up (it is the SAME pill, moving).
    expect(holder()!.className, 'low, right above the bottom edge').toContain('bottom-7');
    expect(holder()!.className).toContain('transition-[bottom]');

    rerender(<PlayerSkipPrompt visible barHeightPx={98} />);
    expect(holder()!.className, 'and it rides above the tray').toContain('bottom-28');

    rerender(<PlayerSkipPrompt visible barHeightPx={98} capturing />);
    expect(pill(), 'a capture takes a clean frame').toBeNull();
    rerender(<PlayerSkipPrompt visible barHeightPx={98} popupOpen />);
    expect(pill(), 'and a native popup owns the pointer').toBeNull();
  });

  it('disappears with the native button and while capturing', async () => {
    const native = document.createElement('button');
    native.setAttribute('data-uia', 'player-skip-recap');
    native.textContent = 'Saltar resumen';
    document.body.appendChild(native);
    const { container, rerender } = render(<PlayerSkipPrompt visible />);
    expect(container.querySelector('[data-kvl-skip-prompt]')).not.toBeNull();

    rerender(<PlayerSkipPrompt visible capturing />);
    expect(container.querySelector('[data-kvl-skip-prompt]'), 'a capture takes a clean frame').toBeNull();

    rerender(<PlayerSkipPrompt visible />);
    native.remove();
    // PR #174: the shared observer coalesces on a TIMER, so the sweep lands
    // on the next macrotask — poll instead of one act flush.
    await expect.poll(
      () => container.querySelector('[data-kvl-skip-prompt]'),
      { timeout: 2_000 },
    ).toBeNull();
  });
});

describe('PR #171 · one badge group per platform', () => {
  it('the overlay renders them, unless the owned bar hosts them', () => {
    const renderOverlay = (hideCornerBadges: boolean) => render(
      <div data-popover-boundary>
        <SubtitleOverlay
          subtitleStyles={{ keepNativeLineBreaks: false } as never}
          cue={CUE}
          altCue={null}
          mode="learning"
          saveRequestKey={null}
          onSaveCard={vi.fn(async () => ({ ok: true }))}
          onTokenHoverChange={() => {}}
          initialSavedWords={new Set()}
          playing={false}
          study={study}
          hideCornerBadges={hideCornerBadges}
        />
      </div>,
    );
    const first = renderOverlay(false);
    expect(screen.queryByRole('button', { name: t('subs.modeLearning') }), 'the overlay shows them').not.toBeNull();
    cleanup();
    renderOverlay(true);
    expect(screen.queryByRole('button', { name: t('subs.modeLearning') }), 'the top bar has them').toBeNull();
  });

  it('renders the rejoin badge only while expressions are joined and not reading', () => {
    const { rerender } = render(
      <StudyBadges expandedMWEs={new Set(['a'])} onRejoinAll={vi.fn()} listenFirst={false} onToggleListenFirst={vi.fn()} reading={false} onToggleMode={vi.fn()} />,
    );
    expect(screen.queryByRole('button', { name: t('ovl.joinMwe') }), 'joined expressions offer the undo').not.toBeNull();
    rerender(
      <StudyBadges expandedMWEs={new Set(['a'])} onRejoinAll={vi.fn()} listenFirst={false} onToggleListenFirst={vi.fn()} reading onToggleMode={vi.fn()} />,
    );
    expect(screen.queryByRole('button', { name: t('ovl.joinMwe') }), 'nothing to join in Reading').toBeNull();
  });
});
