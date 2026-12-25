import { describe, expect, it } from 'vitest';
import {
  findSubtitleAiHint,
  validateSubtitleAiBlock,
  type SubtitleAiBlock,
} from '../../src/shared/subtitle-ai';
import {
  alignAiBlockForSave,
  buildAiView,
  stripBlockSpans,
} from '../../src/content/ui/ai-view';
import { makeLexicalTarget } from '../../src/shared/lexical-target';

function blockFor(cueText: string, rawWords: unknown[], rawMwes: unknown[] = []): SubtitleAiBlock {
  const res = validateSubtitleAiBlock(
    { translations: {}, mwes: rawMwes, words: rawWords },
    [{ index: 0, text: cueText }],
  );
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error('validation failed');
  return res.block;
}

describe('R4B.3 word spans and exact text alignment', () => {
  it('does not attach synthetic spans to a unique unambiguous word', () => {
    const cue = 'Hello \nworld';
    const block = blockFor(cue, [
      { cueIndex: 0, surface: 'world', lemma: 'world', pos: 'noun', gloss: 'mundo' },
    ]);
    expect(block.words[0]!.spans).toBeUndefined();
    expect(findSubtitleAiHint(block, 0, {
      token: 'world', lookupToken: 'world', lemma: 'world', offset: { start: 7, end: 12 },
    })).toMatchObject({ gloss: 'mundo' });
  });

  it('keeps repeated-homograph disambiguation on a CRLF cue', () => {
    const cue = 'I saw a\r\nsaw in the workshop.';
    const block = blockFor(cue, [
      { cueIndex: 0, surface: 'saw', lemma: 'see', pos: 'verb', gloss: 'ver' },
      { cueIndex: 0, surface: 'saw', lemma: 'saw', pos: 'noun', gloss: 'sierra' },
    ]);
    const secondSaw = cue.lastIndexOf('saw');
    expect(block.words[0]!.spans).toEqual([[2, 5]]);
    expect(block.words[1]!.spans).toEqual([[secondSaw, secondSaw + 3]]);
    expect(findSubtitleAiHint(block, 0, {
      token: 'saw', lookupToken: 'saw', lemma: 'see', offset: { start: 2, end: 5 },
    })).toMatchObject({ gloss: 'ver' });
    expect(findSubtitleAiHint(block, 0, {
      token: 'saw', lookupToken: 'saw', lemma: 'saw', offset: { start: secondSaw, end: secondSaw + 3 },
    })).toMatchObject({ gloss: 'sierra' });
  });

  it('keeps repeated discontinuous MWE disambiguation on a CRLF cue', () => {
    const cue = 'He turned off the TV\r\nbecause the show turned him off.';
    const block = blockFor(cue, [], [
      { cueIndex: 0, surface: 'turned off', lemma: 'turn off', category: 'phrasal_verb', gloss: 'apagar' },
      { cueIndex: 0, surface: 'turned off', lemma: 'turn off', category: 'phrasal_verb', gloss: 'aburrir' },
    ]);
    const second = cue.lastIndexOf('turned');
    expect(findSubtitleAiHint(block, 0, {
      token: 'turned off', lookupToken: 'turn off', lemma: 'turn off', offset: { start: 3, end: 13 },
    })).toMatchObject({ gloss: 'apagar' });
    expect(findSubtitleAiHint(block, 0, {
      token: 'turned off', lookupToken: 'turn off', lemma: 'turn off',
      offset: { start: second, end: second + 6 },
    })).toMatchObject({ gloss: 'aburrir' });
  });

  it('buildAiView strips BOTH mwe and word spans whenever rendered text is not exact', () => {
    const cue = 'I saw a \n saw in the workshop.';
    const block = blockFor(cue, [
      { cueIndex: 0, surface: 'saw', lemma: 'see', gloss: 'ver' },
      { cueIndex: 0, surface: 'saw', lemma: 'saw', gloss: 'sierra' },
    ], [
      { cueIndex: 0, surface: 'in the workshop', lemma: 'in the workshop', category: 'collocation', gloss: 'en el taller' },
    ]);
    expect(block.words.every((w) => w.spans?.length)).toBe(true);
    expect(block.mwes[0]!.spans?.length).toBeGreaterThan(0);
    const collapsed = cue.replace(/\s+/g, ' ').trim();
    const view = buildAiView(block, collapsed, cue);
    expect(view.hintBlock).not.toBeNull();
    expect(view.hintBlock!.words.every((w) => w.spans === undefined)).toBe(true);
    expect(view.mwes[0]!.spans).toBeUndefined();
    // Hints remain resolvable without spans (lemma disambiguates the homograph).
    expect(findSubtitleAiHint(view.hintBlock, 0, {
      token: 'saw', lookupToken: 'saw', lemma: 'saw',
    })).toMatchObject({ gloss: 'sierra' });
    expect(findSubtitleAiHint(view.hintBlock, 0, {
      token: 'saw', lookupToken: 'saw', lemma: 'see',
    })).toMatchObject({ gloss: 'ver' });
    expect(findSubtitleAiHint(view.hintBlock, 0, {
      token: 'in the workshop', lookupToken: 'in the workshop', lemma: 'in the workshop',
    })).toMatchObject({ gloss: 'en el taller' });

    expect(buildAiView(block, cue, cue).hintBlock).toBe(block);
  });

  it('buildAiView handles an overlapped cue with a different analyzed cue text', () => {
    const analyzed = 'I saw the bear.';
    const block = blockFor(analyzed, [
      { cueIndex: 0, surface: 'bear', lemma: 'bear', pos: 'noun', gloss: 'oso' },
    ], [
      { cueIndex: 0, surface: 'saw the bear', lemma: 'see the bear', category: 'collocation', gloss: 'vio al oso' },
    ]);
    const composed = 'Look out!\nI saw the bear.';
    const view = buildAiView(block, composed, analyzed);
    expect(view.hintBlock!.words[0]!.spans).toBeUndefined();
    expect(view.hintBlock!.mwes[0]!.spans).toBeUndefined();
    expect(findSubtitleAiHint(view.hintBlock, 0, { token: 'bear', lookupToken: 'bear', lemma: 'bear' }))
      .toMatchObject({ gloss: 'oso' });
  });

  it('alignAiBlockForSave remaps the target to CRLF/space-different cue text', () => {
    const cue = 'First line\r\nSecond line';
    const save = 'First line Second line';
    const target = makeLexicalTarget({
      sentence: save,
      surface: 'Second',
      lookupKey: 'second',
      lemma: 'second',
      lexicalUnit: 'second',
      start: save.indexOf('Second'),
      end: save.indexOf('Second') + 'Second'.length,
    })!;
    const block = blockFor(cue, [
      { cueIndex: 0, surface: 'Second', lemma: 'second', gloss: 'segundo' },
    ]);
    const aligned = alignAiBlockForSave(block, cue, save, target);
    expect(aligned.block).not.toBeNull();
    expect(aligned.offset).toBeDefined();
    expect(cue.slice(aligned.offset!.start, aligned.offset!.end)).toBe('Second');
    expect(findSubtitleAiHint(aligned.block, 0, {
      token: 'Second', lookupToken: 'Second', lemma: 'second', offset: aligned.offset,
    })).toMatchObject({ gloss: 'segundo' });

    const spaced = 'Hello \nworld';
    const spacedSave = 'Hello world';
    const worldTarget = makeLexicalTarget({
      sentence: spacedSave,
      surface: 'world',
      lookupKey: 'world',
      lemma: 'world',
      lexicalUnit: 'world',
      start: spacedSave.indexOf('world'),
      end: spacedSave.indexOf('world') + 5,
    })!;
    const alignedSpaced = alignAiBlockForSave(
      blockFor(spaced, [{ cueIndex: 0, surface: 'world', lemma: 'world', gloss: 'mundo' }]),
      spaced,
      spacedSave,
      worldTarget,
    );
    expect(spaced.slice(alignedSpaced.offset!.start, alignedSpaced.offset!.end)).toBe('world');
  });

  it('alignAiBlockForSave remaps when cue equals save but target.sentence still points to a combined plate', () => {
    const cue = 'I saw a saw in the workshop.';
    const combined = `Look out!\n${cue}`;
    const secondSaw = cue.lastIndexOf('saw');
    const block = blockFor(cue, [
      { cueIndex: 0, surface: 'saw', lemma: 'see', gloss: 'ver' },
      { cueIndex: 0, surface: 'saw', lemma: 'saw', gloss: 'sierra' },
    ]);
    expect(block.words.every((w) => w.spans?.length)).toBe(true);

    const combinedSaw = combined.lastIndexOf('saw');
    const remappableTarget = makeLexicalTarget({
      sentence: combined,
      surface: 'saw',
      lookupKey: 'saw',
      lemma: 'saw',
      lexicalUnit: 'saw',
      start: combinedSaw,
      end: combinedSaw + 3,
    })!;
    const aligned = alignAiBlockForSave(block, cue, cue, remappableTarget);
    expect(aligned.block).not.toBeNull();
    expect(aligned.offset).toEqual({ start: secondSaw, end: secondSaw + 3 });
    expect(cue.slice(aligned.offset!.start, aligned.offset!.end)).toBe('saw');
    expect(findSubtitleAiHint(aligned.block, 0, {
      token: 'saw', lookupToken: 'saw', lemma: 'see',
      offset: { start: 2, end: 5 },
    })).toMatchObject({ gloss: 'ver' });
    expect(findSubtitleAiHint(aligned.block, 0, {
      token: 'saw', lookupToken: 'saw', lemma: 'saw', offset: aligned.offset,
    })).toMatchObject({ gloss: 'sierra' });

    const failingCombined = 'Look out!\nI saw a bear.';
    const bearAt = failingCombined.indexOf('bear');
    const failingTarget = makeLexicalTarget({
      sentence: failingCombined,
      surface: 'bear',
      lookupKey: 'bear',
      lemma: 'bear',
      lexicalUnit: 'bear',
      start: bearAt,
      end: bearAt + 4,
    })!;
    const fallback = alignAiBlockForSave(block, cue, cue, failingTarget);
    expect(fallback.block).not.toBeNull();
    expect(fallback.offset).toBeUndefined();
    expect(fallback.block!.words.every((w) => w.spans === undefined)).toBe(true);
    expect(fallback.block!.words).toHaveLength(2);
    expect(stripBlockSpans(block)).toEqual(fallback.block);
  });

  it('alignAiBlockForSave strips spans and omits offset when remapping fails', () => {
    const cue = 'No match here.';
    const save = 'I saw the bear.';
    const target = makeLexicalTarget({
      sentence: save,
      surface: 'bear',
      lookupKey: 'bear',
      lemma: 'bear',
      lexicalUnit: 'bear',
      start: save.indexOf('bear'),
      end: save.indexOf('bear') + 4,
    })!;
    const raw: SubtitleAiBlock = {
      translations: {},
      mwes: [{ cueIndex: 0, surface: 'saw the bear', spans: [[2, 14]], lemma: 'see the bear', category: 'collocation', gloss: 'vio al oso' }],
      words: [{ cueIndex: 0, surface: 'bear', spans: [[11, 15]], lemma: 'bear', gloss: 'oso' }],
    };
    const aligned = alignAiBlockForSave(raw, cue, save, target);
    expect(aligned.offset).toBeUndefined();
    expect(aligned.block!.words[0]!.spans).toBeUndefined();
    expect(aligned.block!.mwes[0]!.spans).toBeUndefined();
    expect(findSubtitleAiHint(aligned.block, 0, { token: 'bear', lookupToken: 'bear', lemma: 'bear' }))
      .toMatchObject({ gloss: 'oso' });
    expect(stripBlockSpans(raw)).toEqual(aligned.block);
  });
});
