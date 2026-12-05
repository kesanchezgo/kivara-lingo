/**
 * Arrow-key navigation for ARIA radiogroups inside a CLOSED shadow root.
 *
 * Both navigators resolve the FOCUSED option from `document.activeElement`:
 * inside the panel's closed root that is the shadow HOST, so `indexOf` was
 * always -1 and the arrows never left the first option (`(i + 1) % n` from -1
 * is 0). The same -1 pinned the segmented control's unchecked case, where the
 * focused option IS the starting point (WAI-ARIA).
 *
 * The focused node now comes from the owner root — `root.activeElement` — which
 * the browser maintains per tree.
 */
import { describe, expect, it } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { __registerShadowRootForTests } from '../../src/content/shadow-host';
import { SegmentedControl } from '../../src/ui/primitives/settings-primitives';
import { VocabCheck } from '../../src/content/ui/VocabCheck';
import { COMMITTED_BANK, withGlosses, VC_FAKES_SHOWN, VC_PER_BAND, VC_BANDS } from '../../src/shared/study/vocabCheck';
import { buildEstimator, type StudyWords } from '../../src/shared/study/wordStatus';

const words: StudyWords = { features: (key) => ({ key }) };
const estimate = buildEstimator({
  marks: {},
  profile: { selfLevel: null, vocabTest: null },
  anki: {},
  l1: 'es',
  words,
  now: 1_700_000_000_000,
});
/** The meaning step needs glosses in the learner's language (Spanish). */
const GLOSSED = withGlosses(COMMITTED_BANK, (word) => `gloss of ${word}`);

function mountClosedRoot(): { host: HTMLElement; root: ShadowRoot; mount: HTMLElement } {
  const host = document.createElement('div');
  host.id = 'kivara-lingo-host';
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: 'closed' });
  __registerShadowRootForTests(host, root);
  const mount = document.createElement('div');
  root.appendChild(mount);
  return { host, root, mount };
}

const radiosOf = (root: ShadowRoot) => [...root.querySelectorAll<HTMLElement>('[role="radio"]')];

describe('a segmented control with nothing picked, inside a closed shadow root', () => {
  it('advances option by option instead of restarting at the first one', () => {
    const { root, mount } = mountClosedRoot();
    const picked: string[] = [];
    render(
      <SegmentedControl
        ariaLabel="nivel"
        value={null}
        onChange={(v) => picked.push(v)}
        options={[
          { v: 'a', l: 'A' }, { v: 'b', l: 'B' }, { v: 'c', l: 'C' }, { v: 'd', l: 'D' },
        ]}
      />,
      { container: mount },
    );

    const radios = radiosOf(root);
    expect(radios).toHaveLength(4);
    const group = root.querySelector<HTMLElement>('[role="radiogroup"]')!;
    expect(root.activeElement).toBeNull();

    // One Tab stop, on the first option (nothing checked).
    radios[0].focus();
    expect(root.activeElement).toBe(radios[0]);

    const visited = [0];
    for (const _ of [1, 2, 3]) {
      fireEvent.keyDown(group, { key: 'ArrowRight' });
      visited.push(radios.indexOf(root.activeElement as HTMLElement));
    }
    expect(visited, 'the focus walks forward one option at a time').toEqual([0, 1, 2, 3]);
    expect(picked).toEqual(['b', 'c', 'd']);
  });
});

describe('the vocabulary check inside a closed shadow root', () => {
  it('moves the focus through the answers with the arrows', () => {
    const { root, mount } = mountClosedRoot();
    render(
      <VocabCheck
        bank={GLOSSED}
        l1="es"
        langName="español"
        before={estimate}
        preview={() => estimate}
        onSave={() => {}}
        seed={99}
      />,
      { container: mount },
    );

    // Mark every real word so the meaning step has words to ask about.
    const fakes = new Set(GLOSSED.fakes);
    const tiles = [...mount.querySelectorAll<HTMLButtonElement>('[data-vocab-grid] button')];
    expect(tiles).toHaveLength(VC_PER_BAND * VC_BANDS + VC_FAKES_SHOWN);
    for (const tile of tiles) {
      if (!fakes.has((tile.textContent ?? '').trim())) fireEvent.click(tile);
    }
    fireEvent.click(mount.querySelector<HTMLButtonElement>('[data-vocab-next]')!);

    const question = root.querySelector<HTMLElement>('[data-check-word]');
    expect(question, 'the meaning step is open').not.toBeNull();
    const options = radiosOf(root);
    expect(options.length).toBeGreaterThan(1);

    // The question takes focus on mount; the first arrow enters the answers.
    options[0].focus();
    expect(root.activeElement).toBe(options[0]);
    const visited = [0];
    for (const _ of [1, 2, 3]) {
      fireEvent.keyDown(question!, { key: 'ArrowRight' });
      visited.push(options.indexOf(root.activeElement as HTMLElement));
    }
    expect(visited, 'each arrow moves one option forward').toEqual([0, 1, 2, 3]);

    // Backwards too: the walk is not one-way.
    fireEvent.keyDown(question!, { key: 'ArrowLeft' });
    expect(options.indexOf(root.activeElement as HTMLElement)).toBe(2);
  });
});
