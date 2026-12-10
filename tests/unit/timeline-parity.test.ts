/**
 * The timeline model and the shared i+1 rule.
 *
 *  - dialogue bands merge cues closer than 2.5 s, so intros/credits read as
 *    gaps at a glance (see the header of `timeline-model` for why the
 *    prototype's 1.4 s constant does not survive a real SDH track);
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
  it('merges cues separated by <= 2.5 s and splits longer silences', () => {
    const bands = mergeDialogueBands([
      cue(0, 2_000),
      cue(3_000, 5_000),   // 1 s gap → same band
      cue(7_500, 9_000),   // exactly 2.5 s → same band
      cue(12_000, 13_000), // 3 s gap → new band
    ]);
    expect(bands).toEqual([
      { start: 0, end: 9_000 },
      { start: 12_000, end: 13_000 },
    ]);
  });

  it('ignores empty/backwards cues and sorts by start', () => {
    const bands = mergeDialogueBands([
      cue(5_000, 6_000),
      cue(0, 0),
      cue(1_000, 1_500),
    ]);
    expect(bands).toEqual([
      { start: 1_000, end: 1_500 },
      { start: 5_000, end: 6_000 },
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
