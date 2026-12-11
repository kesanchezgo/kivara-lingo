/**
 * Whether the panel's Vocabulary tab is offered.
 *
 * This lives in its own module because the value is read EAGERLY by two
 * surfaces — `SidePanel` (to build the tab list) and `SettingsTab` (to filter
 * its "in other tabs" search group) — while the tab body itself only loads when
 * the user opens it. Keeping the flag next to `VocabTab` would drag the whole
 * tab (and the dictionary it imports) back into those modules' eager closure.
 */
export const VOCAB_TAB_ENABLED = true;
