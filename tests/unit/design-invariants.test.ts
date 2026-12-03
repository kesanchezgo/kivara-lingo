/**
 * The mission's permanent design invariants, enforced over the production
 * sources rather than left to review.
 *
 * Why each one exists:
 *  • `backdrop-filter` / infinite ping over the DRM <video>: Windows
 *    DirectComposition readback storms, TDRs and green frames (PR #173/#174).
 *  • `transition-all`: animates properties nobody asked for, including filter
 *    and layout, and is the usual way a blur sneaks into a hover.
 *  • `slate-*` / `blue-*`: the palette is zinc + indigo with semantic accents;
 *    a stray slate/blue class is an off-design surface. The exception is the
 *    word "slate" in prose, so only class tokens are matched.
 *  • `focus-visible:ring-zinc`: the canonical focus ring is indigo.
 *  • `scrollIntoView` in injected UI or panels: it scrolls the HOST page
 *    (YouTube/Netflix), not just our panel. Panel scrolling must be bounded to
 *    its own container.
 *
 * These are file-level scans on purpose: component tests cannot see a class
 * string that only matters when the surface is mounted over DRM video.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();

function walk(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, acc);
    else if (/\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name)) acc.push(full);
  }
  return acc;
}

/** Comments explain the bans and must not trip them. */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/[^\n]*/g, ' ');
}

const SOURCES = walk(path.join(ROOT, 'src')).map((f) => ({
  file: f.replace(/\\/g, '/').replace(`${ROOT.replace(/\\/g, '/')}/`, ''),
  text: stripComments(readFileSync(f, 'utf8')),
}));

function offenders(pattern: RegExp, dirs: string[] = ['src']): string[] {
  return SOURCES.filter(
    ({ file, text }) => dirs.some((d) => file.startsWith(d)) && pattern.test(text),
  ).map(({ file }) => file);
}

describe('permanent design invariants', () => {
  it('never sends backdrop-filter or an infinite ping to the DRM surface', () => {
    expect(
      offenders(/backdrop-blur|backdropFilter|WebkitBackdropFilter|animate-ping/),
      'GPU compositing hazards over protected video',
    ).toEqual([]);
  });

  it('never animates every property with transition-all', () => {
    expect(
      offenders(/transition-all/),
      'name the exact transitioned properties',
    ).toEqual([]);
  });

  it('keeps the palette on zinc + indigo (no slate/blue utility classes)', () => {
    expect(
      offenders(
        /(?:^|[\s"'`])(?:bg|text|ring|border|from|to|via|fill|stroke|shadow|divide|outline|decoration|placeholder|accent|caret)-(?:slate|blue)-\d{2,3}/,
      ),
      'slate-*/blue-* classes are off-design',
    ).toEqual([]);
  });

  it('never uses the zinc focus ring', () => {
    expect(offenders(/focus-visible:ring-zinc/)).toEqual([]);
  });

  it('never scrolls the host page from injected UI or panels', () => {
    expect(
      offenders(/scrollIntoView/, ['src/content', 'src/app', 'src/onboarding']),
      'scroll the panel container, never the streaming page',
    ).toEqual([]);
  });

  it('never transitions filter, brightness or blur dynamically', () => {
    expect(
      offenders(
        /transition-(?:\[[^\]]*(?:filter|brightness|blur)[^\]]*\]|filter\b|brightness\b|blur\b)/,
        ['src/content', 'src/app'],
      ),
    ).toEqual([]);
  });
});
