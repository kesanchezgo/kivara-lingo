/**
 * «Words of the episode»: the four prototype features that live in the list —
 * search (label + gloss + forms, case/accent-insensitive), the comprehensibility
 * bar over the same `episodeCoverage` math as the Vocabulary tab, the «+»
 * capture action with its status-write fallback and its i+1 preference, and
 * the «×N» cursor that walks every cue of a word.
 *
 * The vocabulary builder is exercised with a throwaway language so the lemma
 * keys do not depend on the bundled dictionary: unknown words stay learnable
 * and keep their own key.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  EpisodeWords, buildEpisodeVocabulary, type EpisodeWord, type EpisodeSaveWord,
} from '../../src/content/ui/EpisodeWords';
import {
  episodeCoverage,
} from '../../src/app/components/tabs/episodeCoverage';
import { t } from '../../src/shared/i18n';
import type { StudyBinding } from '../../src/content/ui/study';
import type { WordStatus } from '../../src/shared/study/wordStatus';

vi.mock('sonner', () => ({ toast: vi.fn() }));

/** Study fake: statuses by lemma, everything else `fallback`. */
function binding(statuses: Record<string, WordStatus> = {}, fallback: WordStatus = 'new') {
  const setStatus = vi.fn((_key: string, _status: WordStatus | null) => {});
  const study: StudyBinding = {
    statusOf: (key) => statuses[key] ?? fallback,
    detailOf: () => ({ status: 'new' }) as never,
    setStatus,
    inAnki: () => false,
    userStatusOf: () => undefined,
  };
  return { study, setStatus };
}

/** A word with the builder's shape; only what a test needs is overridden. */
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

const labelOf = (el: Element | null) => el?.getAttribute('data-ep-row');
const rows = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-ep-row]')].map((el) => labelOf(el));

describe('EpisodeWords — search', () => {
  const words = [
    word({ key: 'run', label: 'run', gloss: 'correr', forms: ['ran'], count: 3 }),
    word({ key: 'song', label: 'song', gloss: 'canción', count: 2 }),
    word({ key: 'cat', label: 'cat', gloss: 'gato', count: 1 }),
  ];

  it('filters by gloss, by surface form and folds case and accents', () => {
    const { study } = binding();
    const { container } = render(<EpisodeWords words={words} study={study} />);
    fireEvent.click(container.querySelector('[data-ep-search-toggle]')!);
    const input = container.querySelector<HTMLInputElement>('[data-ep-search]');
    expect(input).toBeTruthy();
    expect(rows(container)).toEqual(['run', 'song', 'cat']);

    fireEvent.change(input!, { target: { value: 'correr' } });
    expect(rows(container)).toEqual(['run']);

    // Accent-insensitive: «cancion» finds the gloss «canción».
    fireEvent.change(input!, { target: { value: 'cancion' } });
    expect(rows(container)).toEqual(['song']);

    // Case-insensitive over a surface form that is not the label.
    fireEvent.change(input!, { target: { value: 'RAN' } });
    expect(rows(container)).toEqual(['run']);
  });

  it('shows the empty state with the query when nothing matches', () => {
    const { study } = binding();
    const { container } = render(<EpisodeWords words={words} study={study} />);
    fireEvent.click(container.querySelector('[data-ep-search-toggle]')!);
    fireEvent.change(container.querySelector('[data-ep-search]')!, { target: { value: 'zzz' } });

    expect(rows(container)).toEqual([]);
    expect(screen.getByText(t('ws.ep.searchEmpty', { q: 'zzz' }))).toBeTruthy();
  });
});

describe('EpisodeWords — comprehensibility', () => {
  it('paints the prototype bar: known/learning/new widths over a decorative track', () => {
    const words = [
      word({ key: 'k', label: 'known-word', count: 9 }),
      word({ key: 'l', label: 'learning-word', count: 1 }),
    ];
    const { study } = binding({ k: 'known', l: 'learning' });
    const { container } = render(<EpisodeWords words={words} study={study} />);

    const expected = episodeCoverage(words, study.statusOf);
    // The share, as the prototype's text line («90% comprensible»), carries the info…
    expect(container.querySelector('[data-coverage-pct]')?.textContent)
      .toBe(t('ws.ep.comprehensible', { pct: expected.knownPct }));
    expect(container.querySelector('[data-coverage-pct]')?.textContent).toBe('90% comprensible');

    // …so the bar is decorative, exactly like the prototype's compact bar.
    const bar = container.querySelector<HTMLElement>('[data-coverage-bar]')!;
    expect(bar.getAttribute('aria-hidden')).toBe('true');
    expect(bar.getAttribute('role')).toBeNull();

    // One segment per status, left to right: known, learning, new (the prototype's order).
    const segments = [...container.querySelectorAll<HTMLElement>('[data-coverage-segment]')]
      .map((el) => [el.getAttribute('data-coverage-segment'), el.style.width]);
    expect(segments).toEqual([
      ['known', '90%'],
      ['learning', '10%'],
      ['new', '0%'],
    ]);

    // 90% falls in the «followable» band (80–94); the label is the prototype's short Badge.
    expect(container.querySelector('[data-coverage-verdict]')?.textContent).toBe(t('ws.ep.compGood'));
  });

  it('draws the known share as its exact width (86% ⇒ 86% of the track)', () => {
    const words = [
      word({ key: 'k', label: 'known-word', count: 86 }),
      word({ key: 'n', label: 'fresh-word', count: 14 }),
    ];
    const { study } = binding({ k: 'known', n: 'new' });
    const { container } = render(<EpisodeWords words={words} study={study} />);

    const known = container.querySelector<HTMLElement>('[data-coverage-segment="known"]')!;
    expect(known.style.width).toBe('86%');
    expect(container.querySelector('[data-coverage-pct]')?.textContent).toBe('86% comprensible');
    expect(container.querySelector('[data-coverage-verdict]')?.textContent).toBe(t('ws.ep.compGood'));
  });

  it('shows the optimal verdict from 95% up', () => {
    const words = [
      word({ key: 'k', label: 'known-word', count: 19 }),
      word({ key: 'n', label: 'fresh-word', count: 1 }),
    ];
    const { study } = binding({ k: 'known', n: 'new' });
    const { container } = render(<EpisodeWords words={words} study={study} />);
    expect(container.querySelector('[data-coverage-verdict]')?.textContent).toBe(t('ws.ep.compOptimal'));
  });
});

describe('EpisodeWords — save action', () => {
  it('hands the i+1 occurrence to onSaveWord when one exists', () => {
    const words = [word({
      key: 'run', label: 'run', gloss: 'correr', count: 2,
      cues: [0, 1],
      cueStarts: [0, 5000],
      cueTexts: ['The dog and the cat run.', 'I run daily.'],
      forms: ['run'],
    })];
    // Cue 0 has three new lemmas (dog, cat, run); cue 1 only «run» → i+1.
    const { study } = binding({ run: 'new', dog: 'new', cat: 'new' }, 'known');
    const onSaveWord = vi.fn((_cueIndex: number, _word: EpisodeSaveWord) => {});
    const { container } = render(
      <EpisodeWords words={words} study={study} onSaveWord={onSaveWord} />,
    );

    fireEvent.click(container.querySelector('[data-ep-save]')!);

    expect(onSaveWord).toHaveBeenCalledTimes(1);
    const [cueIndex, payload] = onSaveWord.mock.calls[0];
    expect(cueIndex).toBe(1);
    expect(payload).toMatchObject({ text: 'run', kind: 'word', key: 'run' });
  });

  it('falls back to the existing status write without onSaveWord', () => {
    const words = [word({ key: 'run', label: 'run', count: 1 })];
    const { study, setStatus } = binding();
    const { container } = render(<EpisodeWords words={words} study={study} />);

    fireEvent.click(container.querySelector('[data-ep-save]')!);
    expect(setStatus).toHaveBeenCalledWith('run', 'known');
  });
});

describe('EpisodeWords — occurrence cycle', () => {
  it('keeps the ordered cues and seeks each one on «×N» clicks', () => {
    const words = [word({
      key: 'run', label: 'run', count: 2,
      cues: [0, 2],
      cueStarts: [0, 6000],
      cueTexts: ['A run.', 'Another run.'],
    })];
    const { study } = binding();
    const onSeek = vi.fn((_cueIndex: number) => {});
    const { container } = render(
      <EpisodeWords words={words} study={study} onSeek={onSeek} />,
    );

    const cycle = container.querySelector('[data-ep-occ]');
    expect(cycle).toBeTruthy();
    fireEvent.click(cycle!);
    fireEvent.click(cycle!);
    fireEvent.click(cycle!);

    // 0 → 2 → wrap to 0.
    expect(onSeek.mock.calls.map(([cue]) => cue)).toEqual([0, 2, 0]);
  });

  it('builds the full ordered cue list for repeated lemmas', () => {
    // Unknown language: no dictionary, so the lemma key is the surface word.
    const cues = [
      { text: 'zap fin zap', start: 0 },
      { text: 'fin zap', start: 7000 },
    ];
    const vocab = buildEpisodeVocabulary(cues, 'xx');
    const zap = vocab.find((entry) => entry.key === 'zap');
    const fin = vocab.find((entry) => entry.key === 'fin');

    expect(zap?.count).toBe(3);
    expect(zap?.firstCue).toBe(0);
    expect(zap?.cues).toEqual([0, 1]);
    expect(zap?.cueStarts).toEqual([0, 7000]);
    expect(fin?.cues).toEqual([0, 1]);
  });
});
