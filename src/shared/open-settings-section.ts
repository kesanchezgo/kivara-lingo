/**
 * Deep link into Ajustes.
 *
 * The popover's "held back" strip is the one place the user can fix a word that
 * resolved without its dictionary sources, and a grant can only be raised from
 * a user gesture on the options page. The round trip is two halves that must
 * agree on the same key:
 *
 *  1. the content card sends OPEN_SETTINGS {section} through webext-bridge;
 *     the service worker writes the section here and opens the options page,
 *     because a content script cannot open it (options/ is not
 *     web-accessible, so window.open is blocked);
 *  2. SidePanel consumes the section — hash first (it survives a reload), then
 *     the session slot — to pick its initial tab AND the accordion SettingsTab
 *     opens. The panel defaulted to Cards, so without this the deep link landed
 *     on a tab that never even mounts SettingsTab.
 *
 * `chrome.storage.session` rather than `local`: it must survive the navigation
 * between the SW writing it and the options page reading it, and must not
 * outlive the profile.
 */
export const OPEN_SETTINGS_SECTION_KEY = 'kivara:open-settings-section';

/**
 * The accordion ids SettingsTab actually renders. A URL hash on a streaming
 * site (`#t=30s`) or any other string MUST NOT count as a deep link into
 * Ajustes — only these sections, on an extension page, belong here.
 */
export const VALID_SETTINGS_SECTIONS: ReadonlySet<string> = new Set([
  'q-reading', 'q-translation', 'q-pause', 'q-autopause', 'q-autotrack',
  'q-listen', 'q-sounds', 'capture', 'perm', 'cleanup', 'unlock', 'keys',
  'translate', 'translation', 'dict', 'tts', 'ai', 'ia', 'vip', 'about',
]);

/** The URL hash is a deep link ONLY on our own extension pages. */
export function settingsSectionFromHash(hash: string | undefined): string | undefined {
  if (!hash) return undefined;
  if (typeof window === 'undefined') return undefined;
  const protocol = window.location.protocol;
  if (protocol !== 'chrome-extension:' && protocol !== 'moz-extension:') return undefined;
  const section = hash.replace(/^#/, '').trim();
  return VALID_SETTINGS_SECTIONS.has(section) ? section : undefined;
}

/**
 * Read the deep-link section AND consume the session slot in one step, whether
 * or not a hash was present. One-sided consumption is what leaked: with a hash
 * on the URL the slot was never taken, so the NEXT plain open of Options
 * consumed it and jumped to a section the user never asked for on that visit.
 * The hash itself is left on the URL — reload must be able to re-open it.
 */
export async function consumeOpenSettingsSection(): Promise<string | undefined> {
  // De-duplicated only WHILE IN FLIGHT: React StrictMode runs effects twice and
  // two overlapping reads race their own remove() — the second one landing
  // before either read sees the slot loses the deep-linked section. Resetting on
  // settle is what keeps a genuine SECOND deep link working in the same page
  // (new hash, new slot): a permanent latch answers every later call with the
  // first section and abandons the new slot.
  consumePromise ??= readAndClearSlot().finally(() => {
    consumePromise = undefined;
  });
  return consumePromise;
}

/** Per-page in-flight dedup for `consumeOpenSettingsSection`. */
let consumePromise: Promise<string | undefined> | undefined;

async function readAndClearSlot(): Promise<string | undefined> {
  const fromHash = settingsSectionFromHash(window.location.hash) ?? '';
  try {
    const raw = await chrome.storage.session.get(OPEN_SETTINGS_SECTION_KEY);
    const value = raw[OPEN_SETTINGS_SECTION_KEY];
    const slot = typeof value === 'string' && value ? value : undefined;
    if (slot) await chrome.storage.session.remove(OPEN_SETTINGS_SECTION_KEY);
    // Hash wins: it is explicit on the URL, and the slot is cleared above
    // either way so no stale section is left behind.
    return fromHash || slot;
  } catch {
    // storage.session is only missing outside an extension context.
    return fromHash || undefined;
  }
}
