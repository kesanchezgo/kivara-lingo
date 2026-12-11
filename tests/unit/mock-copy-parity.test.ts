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
