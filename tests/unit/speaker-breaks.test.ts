/**
 * Two speakers inside ONE cue are two sentences.
 *
 * Measured on Netflix: a cue holding both turns came out on the plate as
 *
 *   -Hands behind your back. You're okay. -Get down. Get down.
 *
 * — the track's own layout break was collapsed like any other wrapping, so the
 * second person's line was glued onto the first, and the card saved that glued
 * phrase. A break that OPENS a turn (a dialogue dash, or a `NAME:` tag) is not
 * wrapping: it says who is talking now, and it survives.
 *
 * The second half is the offset map: the overlay computes the line spans over
 * the SAME string the plate renders (`sourceText`). Spans over the raw cue text
 * disagree the moment a break is collapsed, and `lineForToken` then names the
 * wrong member line — which is what the save path carries into the card.
 */
import { describe, expect, it } from 'vitest';
import { normalizeCaptionText } from '../../src/content/ui/SubtitleOverlay';
import { cueLineSpans, lineIndexOfOffset } from '../../src/content/ui/save-request';

const TWO_TURNS = "-Hands behind your back. You're okay.\n-Get down. Get down.";

describe('normalizeCaptionText', () => {
  it('keeps the break that starts a second speaker', () => {
    expect(normalizeCaptionText(TWO_TURNS, false)).toBe(TWO_TURNS);
  });

  it('collapses a layout break that changes no speaker', () => {
    expect(normalizeCaptionText('I would have\nstayed longer.', false)).toBe('I would have stayed longer.');
  });

  it('keeps the break before a NAME: tag', () => {
    expect(normalizeCaptionText('Where are you?\nMARY: At home.', false)).toBe('Where are you?\nMARY: At home.');
  });

  it('leaves every break alone with keepNativeLineBreaks on', () => {
    const wrapped = 'I would have\nstayed longer.';
    expect(normalizeCaptionText(wrapped, true)).toBe(wrapped);
  });
});

describe('the line map stays valid on the rendered text', () => {
  const rendered = normalizeCaptionText(TWO_TURNS, false);

  it('puts a token of the second turn on the second line', () => {
    const spans = cueLineSpans(TWO_TURNS);
    expect(spans.map((span) => span.text)).toEqual([
      "-Hands behind your back. You're okay.",
      '-Get down. Get down.',
    ]);
    expect(lineIndexOfOffset(spans, rendered.indexOf('Get down'))).toBe(1);
    expect(lineIndexOfOffset(spans, rendered.indexOf('Hands'))).toBe(0);
  });

  it('every span slices the RENDERED text: the offsets survive the collapse', () => {
    // Each break becomes exactly one character in the plate (a space, or the
    // `\n` a speaker turn keeps) and each line is trimmed/collapsed the same
    // way on both sides — so a span measured over the cue's own lines indexes
    // the rendered string. That invariant is what lets a click save the right
    // member line; the plate's own string has no boundaries left to measure.
    for (const span of cueLineSpans(TWO_TURNS)) {
      expect(rendered.slice(span.start, span.end).trim()).toBe(span.text);
    }
    const layout = 'I would have\nstayed longer, and the night\nwas long.';
    const collapsed = normalizeCaptionText(layout, false);
    const spans = cueLineSpans(layout);
    expect(spans).toHaveLength(3);
    for (const span of spans) {
      expect(collapsed.slice(span.start, span.end).trim()).toBe(span.text);
    }
  });

  it('maps a three-line cue: start, bare continuation, and a dashed reply', () => {
    const mixed = ['Hello there.', 'I was saying something', '-Get down. Get down.'].join(String.fromCharCode(10));
    // La línea 2 no abre turno: su salto se colapsa, así que el texto que
    // dibuja la placa NO es el crudo.
    const rendered = normalizeCaptionText(mixed, false);
    expect(rendered).toBe(['Hello there. I was saying something', '-Get down. Get down.'].join(String.fromCharCode(10)));
    const spans = cueLineSpans(mixed);
    expect(spans).toHaveLength(3);
    expect(spans.map((span) => span.text)).toEqual(['Hello there.', 'I was saying something', '-Get down. Get down.']);
    for (const span of spans) {
      expect(rendered.slice(span.start, span.end).trim()).toBe(span.text);
    }
    // The LAST word of the dashed reply resolves to the LAST line: this is what
    // the per-line save carries into the card.
    expect(lineIndexOfOffset(spans, rendered.lastIndexOf('down'))).toBe(2);
  });
});
