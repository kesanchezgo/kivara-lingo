/**
 * The providers a fresh install needs before anything works.
 *
 * One list, two consumers: the settings rows group their switches by it and the
 * popup offers a single click that grants it. They live here — a module with no
 * React and no transport — because the popup must never import the settings
 * component (that one sends commands through the content-script bridge, whose
 * port has no tab to belong to in a popup: PRs #179/#180, guarded by
 * `tests/unit/popup-import-graph.test.ts`).
 *
 * "Essentials" means the two things the product does on every cue: define the
 * word the user hovered and translate the sentence around it. Everything else
 * (images, human audio, your own API keys, the offline packs) is opt-in and stays
 * where it is.
 */
import { hostsForProviders } from './provider-hosts';
import { hasOrigin } from './host-permissions-store';

/** Provider ids of the definitions group, verbatim from the settings rows. */
export const CORE_DICT_PROVIDERS: readonly string[] = [
  'dict:wiktionary', 'dict:datamuse', 'dict:dictionaryapi', 'dict:moby',
  'dict:thesauruscom', 'dict:dictionarycom', 'dict:wordhippo', 'dict:theidioms',
  'dict:cambridge', 'dict:oxford', 'dict:merriam', 'dict:britannica', 'dict:ozdic',
  'dict:reverso', 'dict:pons', 'dict:babla', 'dict:dictcc', 'dict:linguee',
  'dict:promt', 'dict:wordreference', 'dict:spanishdict', 'dict:tatoeba', 'dict:etymonline',
];

/** Provider ids of the translation group, verbatim from the settings rows. */
export const CORE_TRANSLATE_PROVIDERS: readonly string[] = [
  'translate:deepl', 'translate:google', 'translate:mymemory',
  'translate:lingva', 'translate:libretranslate',
];

/** Every essential provider id, in the order the settings rows show them. */
export const CORE_HOST_PROVIDERS: readonly string[] = [
  ...CORE_DICT_PROVIDERS,
  ...CORE_TRANSLATE_PROVIDERS,
];

/**
 * Which essential origins are still missing. Never prompts — a prompt needs a
 * user gesture, so this answers "is there anything to ask for?" for a render,
 * and the caller does the asking inside its own click.
 */
export function missingCoreOrigins(granted: readonly string[]): string[] {
  return hostsForProviders(CORE_HOST_PROVIDERS).filter(
    (origin) => !granted.includes(origin) && !hasOrigin(origin),
  );
}
