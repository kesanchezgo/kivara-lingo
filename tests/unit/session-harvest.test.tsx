/**
 * Session harvest: the card offered when playback reaches the end of the last
 * cue.
 *
 * These tests drive the real component with a synthetic vocabulary and a
 * StudyBinding fake — the same shape App hands it in production. They pin the
 * coverage math (episodeCoverage shares, the projected indigo band and the
 * 80/95 marks), the two-write confirm plus its one-click Undo, and the
 * done/replay callbacks. No DOM API outside React Testing Library is used, so
 * the file runs on happy-dom.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import { SessionHarvestCard } from '../../src/content/ui/SessionHarvestCard';
import { episodeCoverage } from '../../src/app/components/tabs/episodeCoverage';
import { t } from '../../src/shared/i18n';
import type { EpisodeWord } from '../../src/content/ui/EpisodeWords';
import type { StudyBinding } from '../../src/content/ui/study';
import type { WordStatus } from '../../src/shared/study/wordStatus';

vi.mock('sonner', () => ({ toast: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.mocked(toast).mockReset();
});

/** A word with the vocabulary builder's shape; only what a test needs is overridden. */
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

/** Study fake: statuses by lemma; a write mutates the map so Undo can read it. */
function binding(statuses: Record<string, WordStatus>) {
  const setStatus = vi.fn((key: string, status: WordStatus | null) => {
    if (status === null) delete statuses[key];
    else statuses[key] = status;
  });
  const study: StudyBinding = {
    statusOf: (key) => statuses[key] ?? 'new',
    detailOf: (key) => ({ status: statuses[key] ?? 'new' }) as never,
    setStatus,
    inAnki: () => false,
    userStatusOf: (key) => statuses[key],
  };
  return { study, setStatus, statuses };
}

const VOCABULARY = [
  word({ key: 'known', label: 'known', gloss: 'conocida', level: 'A2', count: 6 }),
  word({ key: 'learning', label: 'learning', gloss: 'aprendiendo', level: 'B1', count: 2 }),
  word({ key: 'fresh', label: 'fresh', gloss: 'fresca', level: 'B2', count: 1 }),
  word({ key: 'novel', label: 'novel', gloss: 'novedosa', level: 'C1', count: 1 }),
];

function renderCard(options: {
  words?: EpisodeWord[];
  study: StudyBinding;
  onClose?: () => void;
  onReplayEpisode?: () => void;
  onNextEpisode?: () => void;
  cardTheme?: 'dark' | 'light' | 'auto';
  isDarkMode?: boolean;
} = { study: binding({}).study }) {
  const onClose = options.onClose ?? vi.fn();
  const onReplayEpisode = options.onReplayEpisode ?? vi.fn();
  return render(
    <SessionHarvestCard
      open
      words={options.words ?? VOCABULARY}
      study={options.study}
      cardTheme={options.cardTheme}
      isDarkMode={options.isDarkMode}
      onClose={onClose}
      onReplayEpisode={onReplayEpisode}
      onNextEpisode={options.onNextEpisode}
    />,
  );
}

const segment = (container: HTMLElement, name: string) =>
  container.querySelector<HTMLElement>(`[data-harvest-segment="${name}"]`);

describe('SessionHarvestCard — coverage', () => {
  it('paints the episodeCoverage shares, the projected band and the 80/95 marks', () => {
    const { study } = binding({ known: 'known', learning: 'learning' });
    const { container } = renderCard({ study });

    const expected = episodeCoverage(VOCABULARY, study.statusOf);
    expect(expected.knownPct).toBe(60);
    expect(expected.pct('learning')).toBe(20);
    expect(expected.pct('new')).toBe(20);

    // Both fresh words are selected by default: their two running words move
    // from «new» to the projected indigo band (60% → 80%).
    const pct = container.querySelector<HTMLElement>('[data-harvest-pct]');
    expect(pct?.dataset.known).toBe('60');
    expect(pct?.dataset.projected).toBe('80');
    expect(pct?.dataset.learning).toBe('20');
    expect(pct?.dataset.new).toBe('0');
    expect(pct?.textContent).toContain('60%');
    expect(pct?.textContent).toContain('80%');

    expect(segment(container, 'known')?.style.width).toBe('60%');
    expect(segment(container, 'projected')?.style.width).toBe('20%');
    // The gain is the only indigo band in the bar — the legend and the card
    // already reserve indigo for «what this harvest adds».
    expect(segment(container, 'projected')?.className).toContain('bg-indigo-500');
    expect(segment(container, 'learning')?.style.width).toBe('20%');
    expect(segment(container, 'new')?.style.width).toBe('0%');

    // The two comprehension marks sit at their documented shares.
    const marks = [...container.querySelectorAll<HTMLElement>('[data-harvest-mark]')]
      .map((mark) => mark.style.left);
    expect(marks).toEqual(['80%', '95%']);

    expect(container.querySelector('[data-harvest-legend="gain"]')?.textContent)
      .toContain(t('harvest.gainLegend', { n: 2 }));
    // Why the CEFR badge is on the row: the learner picks by level.
    expect(screen.getByText('B2')).toBeTruthy();
    expect(screen.getByText('C1')).toBeTruthy();
  });

  it('moves the band when nothing is selected, and the new share returns', () => {
    const { study } = binding({ known: 'known', learning: 'learning' });
    const { container } = renderCard({ study });

    fireEvent.click(screen.getByRole('button', { name: t('harvest.selectNone') }));

    const pct = container.querySelector<HTMLElement>('[data-harvest-pct]');
    expect(pct?.dataset.projected).toBe('60');
    expect(pct?.dataset.new).toBe('20');
    expect(segment(container, 'projected')).toBeNull();
    expect(segment(container, 'new')?.style.width).toBe('20%');
  });
});

describe('SessionHarvestCard — confirm and Undo', () => {
  it('writes the two selected words as known and Undo reverts them', () => {
    const { study, setStatus, statuses } = binding({ known: 'known', learning: 'learning' });
    const onClose = vi.fn();
    const { container } = renderCard({ study, onClose });

    // Start from none, then pick exactly two rows.
    fireEvent.click(screen.getByRole('button', { name: t('harvest.selectNone') }));
    fireEvent.click(container.querySelector('[data-harvest-word="fresh"]')!);
    fireEvent.click(container.querySelector('[data-harvest-word="novel"]')!);

    fireEvent.click(screen.getByRole('button', { name: t('harvest.confirm', { n: 2 }) }));

    expect(setStatus).toHaveBeenCalledTimes(2);
    for (const [key, status] of setStatus.mock.calls) {
      expect(status).toBe('known');
      expect(['fresh', 'novel']).toContain(key);
    }
    expect(statuses).toMatchObject({ fresh: 'known', novel: 'known' });
    expect(onClose).toHaveBeenCalledTimes(1);

    const options = vi.mocked(toast).mock.calls[0][1] as unknown as {
      action: { label: string; onClick: () => void };
    };
    expect(options.action.label).toBe(t('recent.undo'));

    options.action.onClick();

    // Undo wrote the previous marks back (both were automatic «new» → null).
    expect(setStatus).toHaveBeenCalledTimes(4);
    for (const [, status] of setStatus.mock.calls.slice(2)) expect(status).toBeNull();
    expect(statuses.fresh).toBeUndefined();
    expect(statuses.novel).toBeUndefined();
  });
});

describe('SessionHarvestCard — footer callbacks', () => {
  it('fires done when there is nothing left to harvest', () => {
    const { study } = binding({ known: 'known', learning: 'learning', fresh: 'known' });
    const onClose = vi.fn();
    const { container } = renderCard({
      words: [VOCABULARY[0], VOCABULARY[2]],
      study,
      onClose,
    });

    const done = container.querySelector<HTMLButtonElement>('[data-harvest-done]');
    expect(done?.textContent).toContain(t('harvest.done'));
    fireEvent.click(done!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('fires replay and next with their callbacks', () => {
    const { study } = binding({ known: 'known', learning: 'learning' });
    const onClose = vi.fn();
    const onReplayEpisode = vi.fn();
    const onNextEpisode = vi.fn();
    const { container } = renderCard({ study, onClose, onReplayEpisode, onNextEpisode });

    fireEvent.click(container.querySelector('[data-harvest-replay]')!);
    expect(onReplayEpisode).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(container.querySelector('[data-harvest-next]')!);
    expect(onNextEpisode).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('cardTheme', () => {
  it('resolves auto to the PAGE theme instead of staying dark', () => {
    const { unmount } = renderCard({ study: binding({}).study, cardTheme: 'auto', isDarkMode: false });
    const light = screen.getByRole('dialog', { name: t('harvest.title') }).className.split(/\s+/);
    expect(light).toContain('light');
    expect(light).not.toContain('dark');
    unmount();

    renderCard({ study: binding({}).study, cardTheme: 'auto', isDarkMode: true });
    const dark = screen.getByRole('dialog', { name: t('harvest.title') }).className.split(/\s+/);
    expect(dark).toContain('dark');
  });

  it('honours an explicit light choice even on a dark page', () => {
    renderCard({ study: binding({}).study, cardTheme: 'light', isDarkMode: true });
    const classes = screen.getByRole('dialog', { name: t('harvest.title') }).className.split(/\s+/);
    expect(classes).toContain('light');
    expect(classes).not.toContain('dark');
  });
});
