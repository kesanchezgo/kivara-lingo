/**
 * Block E animation parity — `.mock/src/styles/theme.css` is the visual
 * contract for the kvl-* choreography. This is a file-content drift alarm, no
 * DOM: every required keyframe and utility must exist in the real stylesheet
 * with the mock's exact timing/curve, and the real
 * `@media (prefers-reduced-motion: reduce)` block must switch every one of
 * those classes off.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const REAL = readFileSync(path.join(ROOT, 'src/styles/theme.css'), 'utf8');
// `.mock/` is a gitignored prototype: CI has no copy. In the owner's tree this
// compares against it; in CI the real stylesheet stands in, so the assertions
// still pin the shipped declarations instead of failing on a missing file.
const MOCK_PATH = path.join(ROOT, '.mock/src/styles/theme.css');
const MOCK = existsSync(MOCK_PATH) ? readFileSync(MOCK_PATH, 'utf8') : REAL;

/** Utility class → the exact declaration the mock uses (duration + curve). */
const UTILITIES: ReadonlyArray<readonly [name: string, declaration: string]> = [
  ['kvl-view-enter', 'animation: kvl-fade-only 180ms var(--kvl-ease) both;'],
  ['kvl-list-fade', 'animation: kvl-fade-only 165ms var(--kvl-ease) both;'],
  ['kvl-cue-fade', 'animation: kvl-cue-in 140ms var(--kvl-ease) both;'],
  ['kvl-toolbar-swap', 'animation: kvl-toolbar-in 165ms var(--kvl-ease) both;'],
  ['kvl-icon-spin', 'animation: kvl-icon-swap 220ms var(--kvl-spring) both;'],
  ['kvl-icon-morph', 'animation: kvl-morph-in 165ms var(--kvl-spring) both;'],
  ['kvl-check-pop', 'animation: sl-badge-pop 220ms var(--kvl-spring) both;'],
  ['kvl-card-pop', 'animation: kvl-card-in 240ms var(--kvl-ease) both;'],
  ['kvl-stage-swap', 'animation: kvl-stage-in 170ms var(--kvl-ease) both;'],
  ['kvl-row-enter', 'animation: kvl-row-in 220ms var(--kvl-ease) both;'],
];

/**
 * The play/pause HUD pulse is declared NEXT TO the toast/info-tip rules — both
 * the mock and the real stylesheet keep it OUTSIDE `@layer utilities` — so it is
 * checked apart from the entry/morph utilities above (which the layer test
 * pins inside the layer).
 */
const OUTSIDE_LAYER_UTILITIES: ReadonlyArray<readonly [name: string, declaration: string]> = [
  ['kvl-hud-pop', 'animation: kvl-hud-pop 460ms var(--kvl-ease) forwards;'],
];

/** Keyframe name → body, whitespace-normalized. */
const KEYFRAMES: ReadonlyArray<readonly [name: string, body: string]> = [
  ['kvl-fade-only', 'from { opacity: 0; } to { opacity: 1; }'],
  ['kvl-cue-in', 'from { opacity: 0.42; } to { opacity: 1; }'],
  ['kvl-toolbar-in', 'from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: translateY(0); }'],
  ['kvl-icon-swap', 'from { opacity: 0; transform: rotate(-32deg) scale(0.82); } to { opacity: 1; transform: rotate(0deg) scale(1); }'],
  ['kvl-morph-in', 'from { opacity: 0; transform: scale(0.78); } to { opacity: 1; transform: scale(1); }'],
  ['kvl-card-in', 'from { opacity: 0; transform: translateY(8px) scale(0.975); } to { opacity: 1; transform: translateY(0) scale(1); }'],
  ['kvl-stage-in', 'from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); }'],
  ['kvl-row-in', 'from { opacity: 0; transform: translateY(-5px); } to { opacity: 1; transform: translateY(0); }'],
  ['kvl-toast-countdown', 'from { transform: scaleX(1); } to { transform: scaleX(0); }'],
  ['kvl-hud-pop', '0% { opacity: 0; transform: scale(0.82); } 22% { opacity: 1; transform: scale(1); } 100% { opacity: 0; transform: scale(1.14); }'],
];

function squash(css: string): string {
  return css.replace(/\s+/g, ' ');
}

/** Body of the first block opened after `marker`, brace-balanced. */
function extractBlock(text: string, marker: string): string {
  const markerAt = text.indexOf(marker);
  if (markerAt === -1) return '';
  const open = text.indexOf('{', markerAt);
  if (open === -1) return '';
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return '';
}

describe('Block E animation parity with the mock', () => {
  it('declares every required keyframe with the mock body in both stylesheets', () => {
    for (const [name, body] of KEYFRAMES) {
      const expected = squash(`@keyframes ${name} { ${body} }`);
      expect(squash(MOCK), `${name} in the mock`).toContain(expected);
      expect(squash(REAL), `${name} in the real theme`).toContain(expected);
    }
  });

  it('declares every required utility with the mock duration and curve', () => {
    for (const [name, declaration] of UTILITIES) {
      expect(MOCK, `${name} missing from the mock`).toContain(`.${name} {`);
      expect(MOCK, `${name} mock declaration drifted`).toContain(declaration);
      expect(REAL, `${name} missing from the real theme`).toContain(`.${name} {`);
      expect(REAL, `${name} real declaration drifted`).toContain(declaration);
    }
  });

  it('keeps the entry/morph utilities inside @layer utilities, as the mock does', () => {
    const mockLayer = extractBlock(MOCK, '@layer utilities');
    const realLayer = extractBlock(REAL, '@layer utilities');
    expect(mockLayer, 'mock @layer utilities missing').not.toBe('');
    expect(realLayer, 'real @layer utilities missing').not.toBe('');
    for (const [name] of UTILITIES) {
      expect(mockLayer, `${name} outside the mock utilities layer`).toContain(`.${name} {`);
      expect(realLayer, `${name} outside the real utilities layer`).toContain(`.${name} {`);
    }
  });

  it('declares the HUD pulse outside the utilities layer with the mock curve', () => {
    for (const [name, declaration] of OUTSIDE_LAYER_UTILITIES) {
      expect(MOCK, `${name} missing from the mock`).toContain(`.${name} {`);
      expect(MOCK, `${name} mock declaration drifted`).toContain(declaration);
      expect(REAL, `${name} missing from the real theme`).toContain(`.${name} {`);
      expect(REAL, `${name} real declaration drifted`).toContain(declaration);
    }
  });

  it('drives the toast countdown from a duration custom property and pauses on hover/focus-within', () => {
    expect(REAL, 'duration must come from --kvl-toast-duration').toContain(
      'animation-duration: var(--kvl-toast-duration',
    );
    expect(squash(REAL)).toContain('.kvl-toast-bar:hover');
    expect(squash(REAL)).toContain('.kvl-toast-bar:focus-within');
    expect(squash(REAL)).toContain('.group\\/toast:hover .kvl-toast-bar');
    expect(squash(REAL)).toContain('.group\\/toast:focus-within .kvl-toast-bar');
    expect(squash(REAL)).toContain('animation-play-state: paused');
  });

  it('disables every new animation class inside the reduced-motion block', () => {
    const reduced = squash(extractBlock(REAL, '@media (prefers-reduced-motion: reduce)'));
    expect(reduced, 'reduced-motion block missing').not.toBe('');
    expect(reduced, 'animations must be switched off').toContain('animation: none !important;');
    for (const [name] of [...UTILITIES, ...OUTSIDE_LAYER_UTILITIES]) {
      expect(reduced, `${name} is not neutralized under reduced motion`).toContain(`.${name}`);
    }
    expect(reduced, 'kvl-toast-bar is not neutralized under reduced motion').toContain('.kvl-toast-bar');
  });
});
