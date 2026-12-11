/**
 * The timeline model and the shared i+1 rule.
 *
 *  - dialogue bands merge cues up to 8 s apart (scene-level), so a spoken
 *    scene reads as one block and intros/credits read as gaps at a glance
 *    (see the header of `timeline-model` for why the prototype's 1.4 s
 *    constant does not survive a real SDH track);
 *  - `cueIndexAt` answers the cue under the pointer (nearest in a gap);
 *  - i+1 is per LEMMA and excludes words already queued for retry, so a
 *    conjugated line marks identically in the rail and on the timeline.
 */
import { describe, expect, it } from 'vitest';
import { cueIndexAt, mergeDialogueBands } from '../../src/content/ui/timeline-model';
import { oneNewLineIndices } from '../../src/content/ui/line-marks';
import type { Token } from '../../src/content/nlp/tokenize';

const cue = (start: number, end: number, text = 'line') => ({ start, end, text });

describe('dialogue density bands', () => {
  it('merges cues up to 8 s apart and splits longer silences', () => {
    const bands = mergeDialogueBands([
      cue(0, 2_000),
      cue(3_000, 5_000),    // 1 s gap → same band
      cue(7_500, 9_000),    // 2.5 s gap (a real sentence gap) → same band
      cue(17_000, 18_000),  // exactly 8 s → still the same band
      cue(26_500, 28_000),  // 8.5 s gap → new band
    ]);
    expect(bands).toEqual([
      { start: 0, end: 18_000 },
      { start: 26_500, end: 28_000 },
    ]);
  });

  it('keeps a real SDH scene as ONE block, not one band per cue', () => {
    // Measured shape of a real Netflix SDH track: ~2 s cues with ~2.6 s of
    // silence between sentences. Under the prototype's 1.4 s this was 213
    // slivers; the scene-level 8 s turns a whole scene into one block.
    const LEN = 2_000;
    const PITCH = LEN + 2_600; // 4.6 s start-to-start: every gap merges.
    const scene = (count: number, from: number) =>
      Array.from({ length: count }, (_, i) => cue(from + i * PITCH, from + i * PITCH + LEN));
    const firstEnd = LEN + (25 - 1) * PITCH; // end of the 25-cue first scene
    // A 12 s break — longer than the merge, so the next scene is its own band.
    const secondStart = firstEnd + 12_000;
    const bands = mergeDialogueBands([...scene(25, 0), ...scene(10, secondStart)]);
    // 35 cues, only TWO spoken scenes: exactly the change this test guards.
    expect(bands.length).toBe(2);
    expect(bands[0]).toEqual({ start: 0, end: firstEnd });
    expect(bands[1].start).toBe(secondStart);
  });

  it('ignores empty/backwards cues and sorts by start', () => {
    const bands = mergeDialogueBands([
      cue(25_000, 26_000),
      cue(0, 0),
      cue(1_000, 1_500),
    ]);
    // 23.5 s apart → beyond the 8 s merge, so the sort still shows two bands.
    expect(bands).toEqual([
      { start: 1_000, end: 1_500 },
      { start: 25_000, end: 26_000 },
    ]);
  });
});

describe('cueIndexAt', () => {
  const cues = [cue(0, 1_000), cue(5_000, 6_000)];

  it('returns the cue containing the instant', () => {
    expect(cueIndexAt(cues, 500)).toBe(0);
    expect(cueIndexAt(cues, 5_500)).toBe(1);
  });

  it('returns the nearest cue inside a gap, and -1 with no cues', () => {
    expect(cueIndexAt(cues, 4_600)).toBe(1);
    expect(cueIndexAt(cues, 1_200)).toBe(0);
    expect(cueIndexAt([], 1_200)).toBe(-1);
  });
});

describe('i+1 by lemma', () => {
  const token = (text: string, lemma: string): Token => ({
    text, key: text.toLowerCase(), kind: 'unknown', lemma,
  });
  const allNew = () => 'new' as const;

  it('counts distinct lemmas, not surface forms', () => {
    // run / running share the lemma "run": still ONE new word.
    const tokens = [[token('run', 'run'), token('running', 'run')]];
    expect(oneNewLineIndices(tokens, allNew)).toEqual(new Set([0]));
  });

  it('rejects lines with two distinct new lemmas', () => {
    const tokens = [[token('run', 'run'), token('walk', 'walk')]];
    expect(oneNewLineIndices(tokens, allNew)).toEqual(new Set());
  });

  it('excludes lemmas already waiting in the retry queue', () => {
    const tokens = [[token('run', 'run'), token('walk', 'walk')]];
    // "walk" is pending → only one eligible new lemma remains.
    expect(oneNewLineIndices(tokens, allNew, new Set(['walk']))).toEqual(new Set([0]));
    // Both pending → no opportunity.
    expect(oneNewLineIndices(tokens, allNew, new Set(['walk', 'run']))).toEqual(new Set());
  });

  it('ignores known/learning words entirely', () => {
    const tokens = [[token('run', 'run'), token('walk', 'walk')]];
    const resolver = (key: string) => (key === 'run' ? 'known' : 'new');
    expect(oneNewLineIndices(tokens, resolver)).toEqual(new Set([0]));
  });
});
