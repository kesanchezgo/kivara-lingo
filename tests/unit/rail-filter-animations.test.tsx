/**
 * Filter-change motion parity — the owner's bug («en Frases … no está la
 * animación que tiene el mock; igual en la pestaña de Palabras»).
 *
 * The prototype (`.mock/src/app/components/…`) is the contract, measured live:
 *  · «Palabras» re-mounts the list on a filter/search change (a keyed `<ul>` /
 *    empty `<p>`) and fades it in with `kvl-list-fade` — `kvl-fade-only`
 *    165ms `var(--kvl-ease)` — plus the in-Anki check re-pops (`kvl-check-pop`).
 *  · «Frases» does NOT animate the line list (measured: no remount, no class);
 *    its only motion is the «one new word» caption, which rides the shared
 *    `Collapse` grid transition (grid-template-rows/opacity/margin, 280ms
 *    `var(--kvl-ease)`) — exactly the mock's component.
 *
 * These tests pin the class ON THE RIGHT ELEMENT in the right state. The exact
 * duration/curve declarations stay pinned in `mock-animation-parity.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { EpisodeWords, type EpisodeWord } from '../../src/content/ui/EpisodeWords';
import { TranscriptRail, type TranscriptRailProps } from '../../src/content/ui/TranscriptRail';
import { t } from '../../src/shared/i18n';
import type { StudyBinding } from '../../src/content/ui/study';
import type { SubtitleCue } from '../../src/content/platform-adapters/types';
import type { WordStatus } from '../../src/shared/study/wordStatus';

vi.mock('sonner', () => ({ toast: vi.fn() }));
vi.mock('webext-bridge/content-script', () => ({ sendMessage: vi.fn().mockResolvedValue({}) }));

/* ───────────────────────── EpisodeWords («Palabras») ───────────────────────── */

function word(overrides: Partial<EpisodeWord>): EpisodeWord {
  return {
    key: 'run',
    label: 'run',
    gloss: 'correr',
    count: 1,
    firstCue: 0,
    cues: [0],
    cueStarts: [0],
    cueTexts: [''],
    start: 0,
    expr: false,
    forms: [],
    ...overrides,
  };
}

function binding(statuses: Record<string, WordStatus> = {}, inAnki = false): StudyBinding {
  return {
    statusOf: (key) => statuses[key] ?? 'new',
    detailOf: () => ({ status: 'new' }) as never,
    setStatus: vi.fn(),
    inAnki: () => inAnki,
    userStatusOf: () => undefined,
  };
}

const filterChip = (name: RegExp) =>
  screen.getAllByRole('radio').find((el) => name.test(el.textContent ?? ''))!;

/** The scroller's direct child list (the `<ul>` that fades) or the empty `<p>`. */
const listHost = (container: HTMLElement) => container.querySelector('[data-kvl-words-scroll] > *');

describe('EpisodeWords — the list fades on a filter change (mock)', () => {
  const words = [
    word({ key: 'run', label: 'run', gloss: 'correr' }),
    word({ key: 'song', label: 'song', gloss: 'canción' }),
  ];

  it('paints kvl-list-fade on the keyed <ul> and re-mounts it when the filter changes', () => {
    const study = binding({ song: 'known' as WordStatus });
    const { container } = render(<EpisodeWords words={words} study={study} />);

    const before = listHost(container)!;
    expect(before.tagName).toBe('UL');
    expect(before.className).toContain('kvl-list-fade');
    expect(before.textContent).toContain('run');

    fireEvent.click(filterChip(/conocidas|known/i));

    const after = listHost(container)!;
    expect(after.tagName).toBe('UL');
    expect(after.className).toContain('kvl-list-fade');
    // A keyed re-mount is what replays the CSS animation in the mock.
    expect(after).not.toBe(before);
    expect(after.textContent).toContain('song');
  });

  it('fades the keyed empty state too', () => {
    // Only a «new» word exists, so switching to «known» lands on the empty state.
    const study = binding();
    const { container } = render(<EpisodeWords words={[word({ key: 'run', label: 'run' })]} study={study} />);

    fireEvent.click(filterChip(/conocidas|known/i));
    const empty = listHost(container)!;
    expect(empty.tagName).toBe('P');
    expect(empty.className).toContain('kvl-list-fade');
    expect(empty.textContent).toBe(t('ws.ep.emptyKnown'));
  });

  it('pops the in-Anki check with the mock class', () => {
    const study = binding({ run: 'new' as WordStatus }, true);
    const { container } = render(<EpisodeWords words={[word({})]} study={study} />);

    const check = container.querySelector('[data-in-anki] svg');
    expect(check).toBeTruthy();
    expect(check!.getAttribute('class') ?? '').toContain('kvl-check-pop');
  });
});

/* ───────────────────────── TranscriptRail («Frases») ───────────────────────── */

const cues: SubtitleCue[] = [
  { id: 'a', start: 0, end: 3000, text: 'Hello there.', language: 'en' },
  { id: 'b', start: 3000, end: 6000, text: 'The rat ships frames.', language: 'en' },
];

/** Only «rat» is new: exactly one i+1 line, so the filter has a caption. */
const oneNewStudy: StudyBinding = {
  statusOf: (key) => (key.toLowerCase() === 'rat' ? 'new' : 'known'),
  detailOf: () => ({ status: 'known' }) as never,
  setStatus: vi.fn(),
  inAnki: () => false,
  userStatusOf: () => undefined,
};

function railProps(overrides: Partial<TranscriptRailProps> = {}): TranscriptRailProps {
  return {
    cues,
    activeIndex: 0,
    lang: 'en',
    study: oneNewStudy,
    newMarks: 'dotted',
    savedWords: new Set<string>(),
    nativeCues: null,
    translation: 'visible',
    onTranslationChange: vi.fn(),
    listenFirst: false,
    media: null,
    view: 'lines',
    onViewChange: vi.fn(),
    onSeek: vi.fn(),
    onReplay: vi.fn(),
    onReplaySlow: vi.fn(),
    autoPause: false,
    onToggleAutoPause: vi.fn(),
    loop: false,
    onToggleLoop: vi.fn(),
    speed: 1,
    onSpeed: vi.fn(),
    playing: true,
    pauseOnExplain: true,
    onStudyPause: vi.fn(),
    onStudyResume: vi.fn(),
    ai: null,
    uiLang: 'es',
    nativeLang: 'es',
    panelOpen: false,
    onTogglePanel: vi.fn(),
    isDarkMode: true,
    onToggleDarkMode: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

describe('TranscriptRail — «one new word» caption rides the mock Collapse', () => {
  it('folds and unfolds the caption with the shared grid transition (280ms)', () => {
    const { container } = render(<TranscriptRail {...railProps()} />);
    const caption = screen.getByText(t('rail.oneNewCaption'));
    // Collapse wraps its children in an `overflow-hidden` grid track.
    const grid = caption.closest('.overflow-hidden')!.parentElement as HTMLElement;
    expect(grid.className).toContain('duration-[280ms]');
    expect(grid.className).toContain('transition-[grid-template-rows,opacity,margin]');
    // Not selecting the filter: the caption is folded (0 reflow of the list).
    expect(grid.className).toContain('grid-rows-[0fr]');

    fireEvent.click(filterChip(/una palabra nueva|one new word|new word/i));
    expect(grid.className).toContain('grid-rows-[1fr]');
    // Closing it back folds it, never unmounts it.
    fireEvent.click(filterChip(/^todas|^all/i));
    expect(grid.className).toContain('grid-rows-[0fr]');
    expect(container.contains(caption)).toBe(true);
  });
});

describe('TranscriptRail — header chrome carries the mock swap classes', () => {
  it('swaps the filter row and the search field with kvl-toolbar-swap', () => {
    const { container } = render(<TranscriptRail {...railProps()} />);
    const swaps = () => [...container.querySelectorAll('[class*="kvl-toolbar-swap"]')];
    expect(swaps()).toHaveLength(1);
    const filters = swaps()[0];
    expect(filters.querySelector('[role="radio"]')).toBeTruthy();

    fireEvent.click(screen.getByTitle(t('rail.search')));
    const search = swaps()[0];
    expect(search).not.toBe(filters);
    expect(search.querySelector('input[type="search"]')).toBeTruthy();
    expect(search.className).toContain('kvl-toolbar-swap');
  });

  it('spins the translation eye on every mode change (kvl-icon-spin)', () => {
    const { container, rerender } = render(<TranscriptRail {...railProps()} />);
    const eye = (title: string) => screen.getByTitle(title).querySelector('.kvl-icon-spin');
    const first = eye(t('rail.blur'));
    expect(first).toBeTruthy();

    // The title follows the mode, so the second lookup uses the next one.
    rerender(<TranscriptRail {...railProps({ translation: 'blur' })} />);
    const second = eye(t('rail.unblur'));
    expect(second).toBeTruthy();
    // The keyed span re-mounts so the rotation replays, like the theme icon.
    expect(second).not.toBe(first);
    expect(container.querySelectorAll('.kvl-icon-spin').length).toBeGreaterThanOrEqual(2);
  });
});
