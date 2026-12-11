/**
 * Surface copy parity with the prototype for the surfaces the owner always
 * sees: the player bar, its trays (speed / audio+subtitles / episodes), the
 * caption plate and its translation row, and the transcript rail.
 *
 * `.mock/` is the design authority for visible copy. The prototype spells many
 * of these strings INLINE in its `.tsx` (a literal on a button) rather than in
 * `i18n/*.ts`, so a key-by-key diff misses them — an app key like
 * `player.forward10` has no prototype key of the same name yet the copy is the
 * prototype's. This test therefore compares by VALUE: every Spanish/English
 * string the app renders on these surfaces must be a string the prototype
 * renders too, in the same locale. A deviation that is deliberate is listed in
 * `DEVIATIONS` with its reason, so the list cannot rot silently.
 *
 * CI has no `.mock/` (gitignored): there the suite pins the app's own values so
 * a change is still deliberate, and the value-by-value cross-check is skipped.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { ALL_MESSAGES } from '../../src/shared/i18n';

const ROOT = process.cwd();
const MOCK_I18N = path.join(ROOT, '.mock/src/app/i18n');

/** Visible strings per surface, keyed by the app's own i18n key. */
const SURFACES: Record<string, string[]> = {
  // Player bar: play/pause, the ±10 s skips, mute, the speed pill, the tray
  // buttons and the auto-pause / loop chips.
  bar: [
    'player.play', 'player.pause', 'player.back10', 'player.forward10',
    'player.mute', 'player.unmute', 'player.volume',
    'rail.speed', 'player.speedNormal', 'player.audioAndSubtitles',
    'player.episodes', 'player.fullscreen', 'player.exitFullscreen', 'player.nextEpisode',
    'rail.autoPause', 'rail.autoPauseShort', 'rail.loop', 'shortcut.loop',
    'shortcut.prev', 'shortcut.next', 'shortcut.replay', 'player.slowBtnTitle',
  ],
  // Top bar: rail toggle + search, panel toggle, theme.
  topbar: [
    'rail.title', 'rail.toggle', 'rail.viewsAria', 'rail.search', 'rail.searchClose',
    'panel.title', 'panel.closeTitle', 'app.panelToggle',
  ],
  // Speed / audio+subtitles / episodes trays.
  menus: [
    'player.audio', 'player.subtitles', 'player.subtitlesOff', 'player.fontSize',
    'shortcut.listenFirst', 'shortcut.condense', 'player.seasonN', 'player.nextEpisode',
  ],
  // Caption plate + translation row.
  plate: [
    'overlay.copySentenceTitle', 'overlay.playSentenceTitle', 'overlay.clearSelection',
    'ovl.joinMwe', 'player.pausedEndHint', 'subs.modeLearning', 'subs.modeReading',
  ],
  // Transcript rail: search, views, rows.
  rail: [
    'rail.search', 'rail.searchClose', 'rail.viewsAria', 'rail.title',
    'shortcut.prev', 'shortcut.next', 'shortcut.replay',
  ],
};

/**
 * Keys the app words differently ON PURPOSE. Each needs a reason; a copy drift
 * that is NOT listed here fails the value-by-value check below.
 *
 * Copy-parity pass 2 (the 17 drifted keys the audit measured) aligned every
 * purely-copy drift to the prototype; only the keys below stay different, each
 * because copying the prototype verbatim would either break the behaviour the
 * key describes or drop prototype-only language into the product.
 */
const DEVIATIONS: Record<string, string> = {
  'player.seek':
    'The prototype labels the timeline slider "Posición" / "Posición en el episodio"; the app spreads it across react-hook-form aria labels ("Buscar en el vídeo"), a clearer verb for a seek.',
  'player.tracksUnavailable':
    'No prototype equivalent: the prototype tray always has tracks; this is our fallback line for a player that exposes none.',
  'player.seasons':
    'The prototype names each season pill ("Temporada 1") but has no radiogroup label; ours names the group "Temporadas" for screen readers.',
  'player.currentEpisode':
    'The prototype marks the playing episode with a visible "Reproduciendo" badge; we keep the prototype roundel + a screen-reader-only "Actual".',
  'player.returnDialogue':
    'Same wording, dynamic time: the prototype hardcodes the cue time into the label ("Volver al diálogo · 13:56"); the app takes it as a {time} placeholder.',
  'set.cleanupDesc':
    'The prototype describes a screenshot cleanup ("para que la captura salga limpia"); the product setting hides the chrome while the pointer is idle and restores it on activity — tests/unit/cleanup-behavior.test.ts pins that copy and forbids the prototype phrase.',
  'aicompat.formatHint':
    'The prototype lists the providers it ships (Qwen, Kimi, GLM) and a "Responses" wire format the app does not implement; the app enumerates its own closed curated set (host-permission bound) and only the two formats it ships.',
  'ws.evTestOnlyEn':
    'Prototype-only language: the prototype says "En el prototipo, solo en inglés"; the product says "La prueba mide vocabulario en inglés" — English-only by design, not by prototype limitation.',
  'ws.otherLangBody':
    'Prototype-only aside: the prototype appends "(la demo no tiene)"; the product has no demo, so the sentence ends at "…contenido en {lang}".',
  'ws.newMarksI1Hint':
    'Prototype-only parenthetical: the prototype adds "(comprensión óptima por contexto)" explaining its highlight rule; the product states the rule without the aside.',
  'vipx.err401Fix':
    'Prototype names one source (Unsplash); the product reuses the family key for EVERY source and carries the prototype\'s named line verbatim as vipx.fixUnsplash401.',
  'vipx.err403Fix':
    'Prototype names one source (reverso.net); the product reuses the family key for every source and carries the named line as vipx.fixReverso403.',
  'vipx.err429Fix':
    'Prototype names one source (Pixabay); the product reuses the family key for every source and carries the named line as vipx.fixPixabay429.',
};

/** Collect the string literals of one locale from every prototype i18n file. */
function mockLocaleValues(locale: 'es' | 'en'): Set<string> {
  const values = new Set<string>();
  if (!existsSync(MOCK_I18N)) return values;
  for (const name of readdirSync(MOCK_I18N)) {
    if (!name.endsWith('.ts') && !name.endsWith('.tsx')) continue;
    const text = readFileSync(path.join(MOCK_I18N, name), 'utf8');
    // The dictionaries are `{ es: { … }, en: { … } }`; split at the `en:` block.
    const cut = text.search(/\ben:\s*\{/);
    const block = cut < 0 ? text : locale === 'es' ? text.slice(0, cut) : text.slice(cut);
    for (const match of block.matchAll(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g)) {
      values.add(match[0].slice(1, -1));
    }
  }
  return values;
}

/** Keys whose rendered form carries a placeholder — compared as-is, not by value. */
const isTemplate = (value: string) => /\{[a-zA-Z]/.test(value);

describe('surface copy parity with the prototype (bar, trays, plate, rail)', () => {
  it('lists every surface key in the dictionary in both locales', () => {
    for (const [surface, keys] of Object.entries(SURFACES)) {
      for (const key of keys) {
        expect(ALL_MESSAGES.es[key], `${surface}: es ${key}`).toBeTypeOf('string');
        expect(ALL_MESSAGES.en[key], `${surface}: en ${key}`).toBeTypeOf('string');
      }
    }
  });

  it('every deviation carries a reason and names a real key', () => {
    for (const [key, reason] of Object.entries(DEVIATIONS)) {
      expect(reason.length, `reason for ${key}`).toBeGreaterThan(10);
      expect(
        ALL_MESSAGES.es[key] ?? ALL_MESSAGES.en[key],
        `deviation key ${key} must exist in the dictionary`,
      ).toBeTypeOf('string');
    }
  });

  it('renders only the prototype’s copy on these surfaces (mock present)', () => {
    if (!existsSync(MOCK_I18N)) return; // prototype absent in CI.
    const mockEs = mockLocaleValues('es');
    const mockEn = mockLocaleValues('en');
    const drift: string[] = [];
    let checked = 0;
    for (const [surface, keys] of Object.entries(SURFACES)) {
      for (const key of keys) {
        if (key in DEVIATIONS) continue;
        const es = ALL_MESSAGES.es[key];
        const en = ALL_MESSAGES.en[key];
        if (isTemplate(es) || isTemplate(en)) continue;
        if (!mockEs.has(es) || !mockEn.has(en)) {
          drift.push(`${surface}: ${key} → ${JSON.stringify(es)} / ${JSON.stringify(en)}`);
        }
        checked += 1;
      }
    }
    expect(drift, `copy not found in the prototype:\n${drift.join('\n')}`).toEqual([]);
    expect(checked, 'the surface scan checked no key').toBeGreaterThan(30);
  });
});

/**
 * The exact app copy, pinned. Runs with or without the prototype so a reworded
 * label fails in CI. When the prototype is present the check above also proves
 * each of these strings is one the prototype renders.
 */
const PINNED: ReadonlyArray<readonly [key: string, es: string, en: string]> = [
  ['player.back10', 'Retroceder 10 s', 'Back 10 s'],
  ['player.forward10', 'Avanzar 10 s', 'Forward 10 s'],
  ['rail.speed', 'Velocidad', 'Speed'],
  ['player.speedNormal', 'Normal', 'Normal'],
  ['player.audioAndSubtitles', 'Audio y subtítulos', 'Audio & subtitles'],
  ['player.fontSize', 'Tamaño del subtítulo', 'Subtitle size'],
  ['shortcut.listenFirst', 'Escucha primero', 'Listen first'],
  ['shortcut.condense', 'Condensar silencios', 'Condense silences'],
  ['rail.autoPauseShort', 'Autopausa', 'Autopause'],
  ['shortcut.loop', 'Repetir frase en bucle', 'Loop cue'],
  ['player.pausedEndHint', 'Fin de frase · clic para continuar · Alt+R repite', 'End of cue · click to continue · Alt+R repeats'],
  ['overlay.playSentenceTitle', 'Reproducir audio de la frase', 'Play sentence audio'],
  ['rail.viewsAria', 'Vistas de la transcripción', 'Transcript views'],
];

describe('surface copy pinned without the prototype', () => {
  it('keeps the always-seen surface strings', () => {
    for (const [key, es, en] of PINNED) {
      expect(ALL_MESSAGES.es[key], `es ${key}`).toBe(es);
      expect(ALL_MESSAGES.en[key], `en ${key}`).toBe(en);
    }
  });
});
