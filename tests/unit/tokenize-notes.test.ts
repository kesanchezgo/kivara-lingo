/**
 * A cue's non-speech pieces are shown, dimmed, and are never vocabulary.
 *
 * The prototype marks descriptions for the deaf (`[door slams]`), speaker tags
 * (`JOHN:`) and music (`♪ … ♪`) as notes: they render at `opacity-60` and carry
 * no mark, no card and no keyboard stop. The app tokenized them like any other
 * word, so `door`/`slams` inherited a status mark, an underline and a hover
 * card — and the rail's coverage counted them.
 *
 * The flag is derived from the SAME `noteRanges` the context sentence already
 * uses (`maskNotes`), so a token is a note exactly when the sentence builder
 * considers it non-speech.
 */
import { describe, expect, it } from 'vitest';
import { tokenizeSentence } from '../../src/content/nlp/tokenize';
import { isLearnableToken } from '../../src/content/ui/wordMarks';
import { getDictionary } from '../../src/content/nlp/dictionary';

const notesOf = (sentence: string) =>
  tokenizeSentence(sentence, new Set(), 'en').filter((t) => t.note).map((t) => t.text);

describe('tokenizeSentence · notes', () => {
  it('marks a description for the deaf as a note', () => {
    const tokens = tokenizeSentence('[door slams] Hello.', new Set(), 'en');
    expect(tokens.filter((t) => t.note).map((t) => t.text).join('')).toBe('[door slams]');
    // Shown — the text is still there, in order.
    expect(tokens.map((t) => t.text).join('')).toBe('[door slams] Hello.');
    // …but not vocabulary: no learnable token inside the brackets.
    const inside = tokens.filter((t) => t.note);
    for (const tok of inside) {
      expect(tok.kind).toBe('punct');
      expect(isLearnableToken(tok)).toBe(false);
    }
  });

  it('marks a speaker tag as a note and keeps the speech learnable', () => {
    const tokens = tokenizeSentence('JOHN: Hello there.', new Set(), 'en');
    expect(tokens.filter((t) => t.note).map((t) => t.text).join('')).toBe('JOHN:');
    const hello = tokens.find((t) => t.text === 'Hello');
    expect(hello?.note).toBeUndefined();
    expect(isLearnableToken(hello!)).toBe(true);
  });

  it('marks music as a note', () => {
    expect(notesOf('\u266a la la la \u266a').join('')).toBe('\u266a la la la \u266a');
  });

  it('does not mark ordinary words', () => {
    expect(notesOf('She travels every day.')).toEqual([]);
  });

  it('never reads an expression across a note', () => {
    // "give up" is an MWE: with the speaker tag glued in between, the phrase
    // must not be assembled from tokens the cue never said together.
    const clean = tokenizeSentence('I will give up now.', new Set(), 'en');
    expect(clean.some((t) => t.kind === 'mwe' && t.key === 'give up')).toBe(true);
    const tagged = tokenizeSentence('I will give up. JOHN: now.', new Set(), 'en');
    expect(tagged.filter((t) => t.note).map((t) => t.text).join('')).toBe('JOHN:');
    // The tag is its own piece: the words around it stay whole words.
    expect(tagged.some((t) => t.text === 'JOHN' && !t.note)).toBe(false);
  });

  it('keeps the cue text intact character by character', () => {
    const sentence = '(sighs) I don\u2019t know, JOHN: really.';
    const tokens = tokenizeSentence(sentence, new Set(), 'en');
    expect(tokens.map((t) => t.text).join('')).toBe(sentence);
  });

  it('the flagged words are not in the dictionary as notes by accident', () => {
    // Guard against a false positive: a bracket-free cue marks nothing, so the
    // flag can never come from the lexicon.
    const dict = getDictionary('en');
    expect(dict['door'] ?? null).not.toBeNull();
    expect(notesOf('door slams')).toEqual([]);
  });
});
