/**
 * Source-level halves of the prototype-parity audit (points 5, 6 and 7).
 *
 * These are the items no rendered assertion can decide: a CSS rule that simply
 * was not there (the i+1 emphasis), the `'Kivara Inter'` family that has to be
 * first in a font stack for the closed shadow root, the slider's fill variables
 * and the search index entry that makes a setting findable.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { searchOtherTabs } from '../../src/app/components/tabs/settingsSearch';

const THEME = readFileSync(path.join(process.cwd(), 'src/styles/theme.css'), 'utf8');

/** The declaration block of one flat selector. */
function blockOf(selector: string): string {
  const at = THEME.indexOf(`${selector} {`);
  expect(at, `${selector} must exist in theme.css`).toBeGreaterThan(-1);
  return THEME.slice(at, THEME.indexOf('}', at));
}

describe('«Palabras nuevas: Foco i+1» has its drawing rule', () => {
  it('dims the new-word mark on lines that are NOT single-new', () => {
    // Without this rule the i1 mode painted exactly like «Dotted», which is the
    // defect: the mode existed in the picker and changed nothing.
    const at = THEME.indexOf('[data-new-marks="i1"]:not([data-i1-line]) .kvl-tok[data-ws="new"]::after');
    expect(at).toBeGreaterThan(-1);
    expect(THEME.slice(at, THEME.indexOf('}', at))).toContain('opacity: 0.24');
  });

  it('is reachable from the settings search', () => {
    expect(searchOtherTabs('i+1')).toEqual(['subtitles']);
    // The visible label works too (the row is not a hidden alias).
    expect(searchOtherTabs('foco i+1')).toEqual(['subtitles']);
  });
});

describe("the type classes carry 'Kivara Inter'", () => {
  it.each(['.kvl-display', '.kvl-control-text', '.kvl-num'])('%s', (selector) => {
    // `ui/fonts.ts` registers only 'Kivara Inter' with the FontFace API, which is
    // the one route into a closed shadow root; a stack without it falls back to
    // system-ui on a machine with no OS-wide Inter.
    const family = /font-family:\s*([^;]+);/.exec(blockOf(selector))?.[1] ?? '';
    expect(family, `${selector} font stack`).toContain("'Kivara Inter'");
  });
});

describe('the range slider paints its fill in Chromium too', () => {
  it('reads --sl-fill from the track gradient', () => {
    expect(THEME).toContain('var(--sl-fill, 0%)');
    expect(THEME).toContain('::-webkit-slider-runnable-track');
  });

  it('has a dark override for both the light DOM and the closed root', () => {
    expect(THEME).toContain(':host(.dark) input[type="range"].sl-range');
    expect(THEME).toContain('.dark input[type="range"].sl-range');
    const dark = THEME.slice(THEME.indexOf(':host(.dark) input[type="range"].sl-range'));
    expect(dark.slice(0, 400)).toContain('--sl-range-fill-start: #6366f1');
  });

  it('keeps a 16px thumb in both engines', () => {
    const webkit = THEME.slice(THEME.indexOf('::-webkit-slider-thumb'));
    expect(webkit.slice(0, 600)).toContain('width: 16px');
    const moz = THEME.slice(THEME.indexOf('::-moz-range-thumb'));
    expect(moz.slice(0, 600)).toContain('width: 16px');
  });
});

describe('the scrollbar theme survives the shadow boundary', () => {
  it('covers .dark, :host(.dark) and re-asserts .light', () => {
    expect(THEME).toContain(':host(.dark) .kvl-scroll');
    expect(THEME).toContain('.dark .kvl-scroll');
    expect(THEME).toContain('.light .kvl-scroll');
  });
});
