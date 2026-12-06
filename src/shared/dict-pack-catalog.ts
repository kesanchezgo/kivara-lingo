import { t } from './i18n/core';
/**
 * Curated catalogue of high-quality Wiktionary-derived packs published weekly
 * by the kaikki-to-yomitan project.
 *
 * Reference: https://github.com/themoeway/kaikki-to-yomitan
 *
 * Centralised here so DictPacksSection (full gallery) and the Onboarding
 * wizard (subset) can share metadata + URLs and stay in lock-step.
 */

const PACKS_BASE_URL =
  'https://pub-c3d38cca4dc2403b88934c56748f5144.r2.dev/releases/latest';

export interface RecommendedPack {
  /** Display title shown in the gallery card. */
  title: string;
  /** One-line description of what's inside. */
  description: string;
  /** ZIP download URL (Yomitan-format). */
  url: string;
  /** Approximate compressed size — surfaced so users know the cost. */
  size: string;
  /**
   * Coverage / impact tier — colours the card border for quick scanning.
   *  - `core`        → imprescindible (amber ribbon, Sparkles icon).
   *  - `recommended` → daily-driver (indigo ribbon).
   *  - `premium`    → opt-in advanced (zinc ribbon).
   */
  tier: 'recommended' | 'core' | 'premium';
  /** Group label used to bucket cards into UI sections. */
  group: 'bilingual' | 'monolingual' | 'phonetic' | 'frequency' | 'examples';
  /** ISO-ish language pair label ("EN → ES", "EN IPA", …). */
  langs: string;
  /** License / source attribution, surfaced as small caption text. */
  license: string;
}

/** One recommended pack with LIVE copy (`t()` on every read, so a locale
 * change after import is honoured). */
function pack(
  title: string,
  descriptionKey: string,
  file: string,
  size: string,
  tier: RecommendedPack['tier'],
  group: RecommendedPack['group'],
  langs: string,
): RecommendedPack {
  return {
    title,
    get description() { return t(descriptionKey); },
    url: `${PACKS_BASE_URL}/${file}`,
    size,
    tier,
    group,
    langs,
    license: 'CC-BY-SA · Wiktionary',
  };
}

export const RECOMMENDED_PACKS: RecommendedPack[] = [
  // Only packs whose ZIP we've verified exists at the CDN (HEAD 200).
  // Variants without a published artifact (US/UK/AusE IPA, Tatoeba, freq)
  // are tracked in the README backlog and will be added when published.
  // Sizes are real HTTP `Content-Length` rounded — not estimates.
  // ── Bilingüe (traducción) ──────────────────────────────────────────────
  pack('Wiktionary EN→ES', 'dictpack.enEsDesc', 'kty-en-es.zip', '≈1.5 MB', 'core', 'bilingual', 'EN → ES'),
  pack('Wiktionary ES→EN', 'dictpack.esEnDesc', 'kty-es-en.zip', '≈22 MB', 'recommended', 'bilingual', 'ES → EN'),
  // ── Monolingüe (inmersión) ─────────────────────────────────────────────
  pack('Wiktionary EN→EN', 'dictpack.enEnDesc', 'kty-en-en.zip', '≈127 MB', 'premium', 'monolingual', 'EN → EN'),
  pack('Wiktionary ES→ES', 'dictpack.esEsDesc', 'kty-es-es.zip', '≈38 MB', 'recommended', 'monolingual', 'ES → ES'),
  // ── IPA (pronunciación) ────────────────────────────────────────────────
  pack('Wiktionary EN IPA', 'dictpack.enIpaDesc', 'kty-en-ipa.zip', '≈5 MB', 'recommended', 'phonetic', 'EN IPA'),
];
/**
 * Group label keys, resolved at RENDER time with `t(labelKey)` by the
 * consumer (DictPacksSection): the catalogue module is imported before the
 * locale can matter, and resolving here froze one locale for every surface.
 * `phonetic` carries its own key — it no longer borrows another group's copy.
 */
export const GROUP_LABELS: Record<RecommendedPack['group'], string> = {
  bilingual:   'dictpack.groupBilingual',
  monolingual: 'dictpack.groupMonolingual',
  phonetic:    'dictpack.groupPhonetic',
  frequency:   'dictpack.groupFrequency',
  examples:    'dictpack.groupExamples',
};
