import { t } from '../shared/i18n';
/**
 * Curated dictionary catalogue surfaced in the onboarding wizard.
 *
 * The full catalogue (with all variants) lives in `DictPacksSection.tsx`.
 * Onboarding intentionally narrows it down to the three highest-leverage
 * packs for an ES-native learner of EN, so a fresh install ends with a
 * solid offline coverage without overwhelming the user with choice.
 *
 *  1. Wiktionary EN→ES   — default ON. Bilingual translations + examples.
 *                          Without this, every hover falls through to the
 *                          remote translator chain. ~61k terms (~51k unique
 *                          headwords), verified 2026-10-07 from the shipped ZIP.
 *  2. Wiktionary EN IPA  — default ON. Fills the `phonetic` field on
 *                          ~95% of cards (the bundled dictionary only
 *                          covers ~10%). ~140k meta rows (~138k unique
 *                          expressions), verified 2026-10-07.
 *  3. Wiktionary EN→EN   — default OFF. Monolingual definitions for B2+
 *                          immersion. 127 MB so we never opt people in
 *                          automatically.
 *
 * URLs match the canonical entries in `DictPacksSection.RECOMMENDED_PACKS`
 * so the auto-check / installed-detection logic stays consistent.
 */

const PACKS_BASE_URL = 'https://pub-c3d38cca4dc2403b88934c56748f5144.r2.dev/releases/latest';

export interface OnboardingDictPack {
  /** Stable handle used by the UI selection set + by the install loop. */
  url: string;
  /** Matches `DictPackRow.title` exactly so already-installed detection works. */
  title: string;
  /** Short pitch shown under the title in the onboarding card. */
  description: string;
  /** Pretty label like "≈1.5 MB" — matches the gallery copy. */
  size: string;
  /** Download size in MB, formatted at render so 1,5 / 1.5 follows the locale. */
  sizeMb?: number;
  /** Whether the wizard should pre-tick this pack on first render. */
  defaultSelected: boolean;
  /** Tier badge — `core` is the imprescindible row, `premium` is opt-in. */
  tier: 'core' | 'recommended' | 'premium';
  /** One-line benefit copy, surfaced as a small badge under the title. */
  benefit: string;
  /**
   * When true, the pack is shown in onboarding for informational purposes
   * but cannot be installed from there (too large, requires streaming, etc.).
   * The user is directed to Settings → Diccionarios offline instead.
   */
  disabledInOnboarding?: boolean;
  /** Reason shown when the pack is disabled in onboarding. */
  disabledReason?: string;
}

/** One curated pack with LIVE copy (`t()` on read, not at import). */
function pack(
  file: string,
  title: string,
  descriptionKey: string,
  size: string,
  sizeMb: number,
  defaultSelected: boolean,
  tier: OnboardingDictPack['tier'],
  benefitKey: string,
  disabledKey?: string,
): OnboardingDictPack {
  const out: OnboardingDictPack = {
    url: `${PACKS_BASE_URL}/${file}`,
    title,
    get description() { return t(descriptionKey); },
    size,
    sizeMb,
    defaultSelected,
    tier,
    get benefit() { return t(benefitKey); },
    disabledInOnboarding: Boolean(disabledKey),
  };
  // `defineProperty`, not a spread: spreading an object literal COPIES the
  // getter's VALUE, which would freeze this string in the import-time language.
  if (disabledKey) {
    Object.defineProperty(out, 'disabledReason', {
      enumerable: true,
      configurable: true,
      get: () => t(disabledKey),
    });
  }
  return out;
}

export const CURATED_DICT_PACKS: OnboardingDictPack[] = [
  pack('kty-en-es.zip', 'Wiktionary EN→ES', 'dictob.enEsDesc', '≈1.5 MB', 1.5, true, 'core', 'onb.essential'),
  pack('kty-en-ipa.zip', 'Wiktionary EN IPA', 'dictob.enIpaDesc', '≈5 MB', 5, true, 'recommended', 'dictob.enIpaBenefit'),
  pack('kty-en-en.zip', 'Wiktionary EN→EN', 'dictob.enEnDesc', '≈127 MB', 127, false, 'premium', 'dictob.enEnBenefit', 'dictob.enEnDisabled'),
];

/**
 * Pick which curated packs to actually install.
 *
 * Filters by:
 *   - membership in the user's selection set (keyed by url)
 *   - exclusion of packs whose title is already installed (re-imports are
 *     idempotent at the data layer but we skip them so the user doesn't
 *     waste 30s redownloading a pack they already have)
 *
 * Pure — easy to test without IndexedDB or React.
 */
export function pickPacksToInstall(
  curated: OnboardingDictPack[],
  installedTitles: ReadonlySet<string>,
  selection: ReadonlySet<string>,
): OnboardingDictPack[] {
  return curated.filter(
    (p) =>
      selection.has(p.url) &&
      !installedTitles.has(p.title) &&
      !p.disabledInOnboarding,
  );
}

/**
 * Build the initial selection set the wizard renders with.
 *
 * Rules:
 *   - Start from each pack's `defaultSelected` flag.
 *   - Drop packs already installed — there's nothing to do for them and
 *     un-checking the box visually is the right signal.
 */
export function defaultSelection(
  curated: OnboardingDictPack[],
  installedTitles: ReadonlySet<string>,
): Set<string> {
  const sel = new Set<string>();
  for (const p of curated) {
    if (p.defaultSelected && !installedTitles.has(p.title)) sel.add(p.url);
  }
  return sel;
}
