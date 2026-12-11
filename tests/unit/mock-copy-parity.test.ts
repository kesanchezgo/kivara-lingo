/**
 * Copy parity with the prototype for the keys this pass corrected.
 *
 * The prototype (`.mock/`, gitignored — absent in CI) is the design authority
 * for visible copy. `player.fontSize` labels the subtitle-size control in the
 * Tracks popover and `popover.pronounceKeyHint` is the speaker's tooltip in the
 * word card; both had drifted from the prototype's wording. The values are
 * pinned here directly (so CI guards them without the prototype) and, when the
 * prototype is present, cross-checked against its files.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ALL_MESSAGES } from '../../src/shared/i18n';

const ROOT = process.cwd();
const MOCK_DIR = path.join(ROOT, '.mock/src/app/i18n');

/** key → [es, en] exactly as the prototype writes it. */
const PINNED: ReadonlyArray<readonly [key: string, es: string, en: string]> = [
  ['player.fontSize', 'Tamaño del subtítulo', 'Subtitle size'],
  ['popover.pronounceKeyHint', 'Reproducir pronunciación · tecla P', 'Play pronunciation · key P'],
  ['player.pausedEndHint', 'Fin de frase · clic para continuar · Alt+R repite', 'End of cue · click to continue · Alt+R repeats'],
];

describe('copy parity with the prototype', () => {
  it('keeps the corrected keys on the prototype copy in both locales', () => {
    for (const [key, es, en] of PINNED) {
      expect(ALL_MESSAGES.es[key], `es ${key}`).toBe(es);
      expect(ALL_MESSAGES.en[key], `en ${key}`).toBe(en);
    }
  });

  it('matches the prototype files when the prototype is present', () => {
    if (!existsSync(MOCK_DIR)) return;
    const blob = ['shortcuts', 'popover']
      .map((area) => readFileSync(path.join(MOCK_DIR, `${area}.ts`), 'utf8'))
      .join('\n');
    for (const [key, es, en] of PINNED) {
      expect(blob, `mock es ${key}`).toContain(`'${key}': '${es}'`);
      expect(blob, `mock en ${key}`).toContain(`'${key}': '${en}'`);
    }
  });
});

/**
 * The two surfaces that only ever ran inside a video — the shadowing capsule
 * and the session-harvest card — pull every visible string from `shadow.*` /
 * `harvest.*`. Parse the prototype's `popover.ts` (es object first, en second)
 * and compare value by value, so a drift in either locale fails here even
 * without the prototype pinned key by key.
 */
const SURFACE_PREFIXES = ['shadow.', 'harvest.'] as const;

describe('shadowing / harvest copy parity with the prototype', () => {
  it('matches every shadow./harvest. value in both locales', () => {
    const mockPopover = path.join(MOCK_DIR, 'popover.ts');
    if (!existsSync(mockPopover)) return; // prototype absent in CI.
    const pairs = new Map<string, string[]>();
    for (const line of readFileSync(mockPopover, 'utf8').split('\n')) {
      const match = line.match(/^\s*'([A-Za-z][\w.]*)':\s*'(.*)',?\s*$/);
      if (!match) continue;
      const values = pairs.get(match[1]) ?? [];
      values.push(match[2]);
      pairs.set(match[1], values);
    }
    let checked = 0;
    for (const [key, values] of pairs) {
      if (!SURFACE_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
      expect(values.length, `${key} must appear once per locale in the prototype`).toBeGreaterThanOrEqual(2);
      expect(ALL_MESSAGES.es[key], `es ${key}`).toBe(values[0]);
      expect(ALL_MESSAGES.en[key], `en ${key}`).toBe(values[1]);
      checked += 1;
    }
    expect(checked, 'the prototype parse found no shadow./harvest. keys').toBeGreaterThan(20);
  });
});
